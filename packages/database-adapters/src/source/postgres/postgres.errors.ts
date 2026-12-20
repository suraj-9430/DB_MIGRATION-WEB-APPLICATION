export type PostgreSQLErrorCode =
  | 'CONFIGURATION'
  | 'AUTHENTICATION'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'PERMISSION'
  | 'DISCOVERY'
  | 'CANCELLED';

export interface PostgreSQLErrorContext {
  readonly operation: string;
  readonly correlationId?: string;
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly secretValues?: readonly string[];
}

export class PostgreSQLAdapterError extends Error {
  readonly code: PostgreSQLErrorCode;
  readonly operation: string;
  readonly retryable: boolean;
  readonly pgCode?: string;
  readonly correlationId?: string;

  constructor(options: {
    code: PostgreSQLErrorCode;
    message: string;
    operation: string;
    retryable: boolean;
    pgCode?: string;
    correlationId?: string;
  }) {
    super(options.message);
    this.name = 'PostgreSQLAdapterError';
    this.code = options.code;
    this.operation = options.operation;
    this.retryable = options.retryable;
    if (options.pgCode !== undefined) {
      this.pgCode = options.pgCode;
    }
    if (options.correlationId !== undefined) {
      this.correlationId = options.correlationId;
    }
  }
}

const URI_CREDENTIALS_PATTERN = /postgres(?:ql)?:\/\/[^\s'"`]+/gi;
const PASSWORD_ASSIGNMENT_PATTERN = /(password\s*[=:]\s*)([^\s;,]+)/gi;

export function sanitizeErrorMessage(
  rawMessage: string,
  secretValues: readonly string[] = [],
): string {
  let sanitized = rawMessage
    .replace(URI_CREDENTIALS_PATTERN, 'postgresql://[REDACTED]')
    .replace(PASSWORD_ASSIGNMENT_PATTERN, '$1[REDACTED]');

  for (const secret of secretValues) {
    if (secret.length > 0) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }

  return sanitized;
}

interface DriverErrorLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly name?: unknown;
}

function asDriverError(err: unknown): DriverErrorLike {
  if (typeof err === 'object' && err !== null) {
    return err as DriverErrorLike;
  }
  return { message: String(err) };
}

export function classifyPostgreSQLError(
  err: unknown,
  context: PostgreSQLErrorContext,
): PostgreSQLAdapterError {
  if (err instanceof PostgreSQLAdapterError) {
    return err;
  }

  const driverErr = asDriverError(err);
  const rawCode = typeof driverErr.code === 'string' ? driverErr.code : undefined;
  const rawMessage = typeof driverErr.message === 'string' ? driverErr.message : String(err);
  const safeMessage = sanitizeErrorMessage(rawMessage, context.secretValues);
  const lowerMessage = safeMessage.toLowerCase();

  // Caller abort / query cancellation
  if (
    rawCode === '57014' ||
    driverErr.name === 'AbortError' ||
    lowerMessage.includes('aborted') ||
    lowerMessage.includes('statement timeout')
  ) {
    const isTimeout = lowerMessage.includes('timeout');
    return new PostgreSQLAdapterError({
      code: isTimeout ? 'TIMEOUT' : 'CANCELLED',
      message: isTimeout
        ? `PostgreSQL ${context.operation} timed out.`
        : `PostgreSQL ${context.operation} was cancelled.`,
      operation: context.operation,
      retryable: isTimeout,
      ...(rawCode ? { pgCode: rawCode } : {}),
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  // Configuration errors (e.g., invalid database/catalog name)
  if (rawCode === '3D000') {
    return new PostgreSQLAdapterError({
      code: 'CONFIGURATION',
      message: `PostgreSQL database "${context.database ?? 'unknown'}" does not exist.`,
      operation: context.operation,
      retryable: false,
      pgCode: rawCode,
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  // Authentication errors
  if (
    rawCode === '28P01' ||
    rawCode === '28000' ||
    lowerMessage.includes('password authentication')
  ) {
    return new PostgreSQLAdapterError({
      code: 'AUTHENTICATION',
      message: `PostgreSQL authentication failed during ${context.operation}. Verify username and credentials.`,
      operation: context.operation,
      retryable: false,
      ...(rawCode ? { pgCode: rawCode } : {}),
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  // Permission errors
  if (rawCode === '42501') {
    return new PostgreSQLAdapterError({
      code: 'PERMISSION',
      message: `Insufficient PostgreSQL privileges during ${context.operation}. Grant CONNECT and metadata read access on target schemas.`,
      operation: context.operation,
      retryable: false,
      pgCode: rawCode,
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  // Timeout errors
  if (
    rawCode === 'ETIMEDOUT' ||
    rawCode === 'ECONNABORTED' ||
    lowerMessage.includes('connection terminated due to connection timeout') ||
    lowerMessage.includes('timeout exceeded when trying to connect') ||
    lowerMessage.includes('query read timeout')
  ) {
    return new PostgreSQLAdapterError({
      code: 'TIMEOUT',
      message: `PostgreSQL ${context.operation} timed out connecting to ${context.host ?? 'database'}:${context.port ?? 5432}.`,
      operation: context.operation,
      retryable: true,
      ...(rawCode ? { pgCode: rawCode } : {}),
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  // Network / DNS / unreachable errors
  if (
    rawCode === 'ECONNREFUSED' ||
    rawCode === 'ENOTFOUND' ||
    rawCode === 'EAI_AGAIN' ||
    rawCode === 'EHOSTUNREACH' ||
    rawCode === 'ENETUNREACH' ||
    rawCode === 'ECONNRESET' ||
    rawCode === '57P01' ||
    rawCode === '57P03' ||
    rawCode === '08006' ||
    rawCode === '08001' ||
    lowerMessage.includes('connection terminated unexpectedly')
  ) {
    return new PostgreSQLAdapterError({
      code: 'NETWORK',
      message: `Unable to reach PostgreSQL host ${context.host ?? 'database'}:${context.port ?? 5432} during ${context.operation}.`,
      operation: context.operation,
      retryable: true,
      ...(rawCode ? { pgCode: rawCode } : {}),
      ...(context.correlationId ? { correlationId: context.correlationId } : {}),
    });
  }

  return new PostgreSQLAdapterError({
    code: 'DISCOVERY',
    message: `PostgreSQL ${context.operation} failed: ${safeMessage}`,
    operation: context.operation,
    retryable: false,
    ...(rawCode ? { pgCode: rawCode } : {}),
    ...(context.correlationId ? { correlationId: context.correlationId } : {}),
  });
}
