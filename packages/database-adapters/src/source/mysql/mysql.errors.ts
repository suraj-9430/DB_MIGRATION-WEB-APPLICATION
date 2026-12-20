export type MySQLErrorCode =
  | 'CONFIGURATION'
  | 'AUTHENTICATION'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'PERMISSION'
  | 'DATABASE_NOT_FOUND'
  | 'DISCOVERY';

export class MySQLAdapterError extends Error {
  readonly code: MySQLErrorCode;
  readonly operation: string;
  readonly retryable: boolean;
  readonly mysqlCode?: string;

  constructor(options: {
    code: MySQLErrorCode;
    message: string;
    operation: string;
    retryable: boolean;
    mysqlCode?: string;
  }) {
    super(options.message);
    this.name = 'MySQLAdapterError';
    this.code = options.code;
    this.operation = options.operation;
    this.retryable = options.retryable;
    if (options.mysqlCode !== undefined) {
      this.mysqlCode = options.mysqlCode;
    }
  }
}

const URI_PATTERN = /mysql(?:x)?:\/\/[^\s'"`]+/gi;
const PASSWORD_PATTERN = /(password\s*[=:]\s*)([^\s;,]+)/gi;

export function sanitizeMySQLErrorMessage(
  rawMessage: string,
  secretValues: readonly string[] = [],
): string {
  let safe = rawMessage
    .replace(URI_PATTERN, 'mysql://[REDACTED]')
    .replace(PASSWORD_PATTERN, '$1[REDACTED]');
  for (const secret of secretValues) {
    if (secret.length > 0) {
      safe = safe.split(secret).join('[REDACTED]');
    }
  }
  return safe;
}

export function classifyMySQLError(
  err: unknown,
  context: {
    operation: string;
    host?: string;
    port?: number;
    database?: string;
    secretValues?: readonly string[];
  },
): MySQLAdapterError {
  if (err instanceof MySQLAdapterError) {
    return err;
  }

  const raw =
    typeof err === 'object' && err !== null ? (err as { code?: unknown; message?: unknown }) : {};
  const mysqlCode = typeof raw.code === 'string' ? raw.code : undefined;
  const rawMessage = typeof raw.message === 'string' ? raw.message : String(err);
  const safeMessage = sanitizeMySQLErrorMessage(rawMessage, context.secretValues);

  if (
    mysqlCode === 'ER_ACCESS_DENIED_ERROR' ||
    mysqlCode === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR'
  ) {
    return new MySQLAdapterError({
      code: 'AUTHENTICATION',
      message: 'MySQL authentication failed. Verify the username and password.',
      operation: context.operation,
      retryable: false,
      mysqlCode,
    });
  }

  if (mysqlCode === 'ER_BAD_DB_ERROR') {
    return new MySQLAdapterError({
      code: 'DATABASE_NOT_FOUND',
      message: `MySQL database "${context.database ?? 'unknown'}" does not exist or is not accessible.`,
      operation: context.operation,
      retryable: false,
      mysqlCode,
    });
  }

  if (mysqlCode === 'ER_DBACCESS_DENIED_ERROR' || mysqlCode === 'ER_SPECIFIC_ACCESS_DENIED_ERROR') {
    return new MySQLAdapterError({
      code: 'PERMISSION',
      message: 'Insufficient MySQL privileges to access the specified database.',
      operation: context.operation,
      retryable: false,
      mysqlCode,
    });
  }

  if (
    mysqlCode === 'ETIMEDOUT' ||
    mysqlCode === 'PROTOCOL_SEQUENCE_TIMEOUT' ||
    safeMessage.toLowerCase().includes('timeout')
  ) {
    return new MySQLAdapterError({
      code: 'TIMEOUT',
      message: `MySQL ${context.operation} timed out connecting to ${context.host ?? 'database'}:${context.port ?? 3306}.`,
      operation: context.operation,
      retryable: true,
      ...(mysqlCode ? { mysqlCode } : {}),
    });
  }

  if (
    mysqlCode === 'ECONNREFUSED' ||
    mysqlCode === 'ENOTFOUND' ||
    mysqlCode === 'EAI_AGAIN' ||
    mysqlCode === 'EHOSTUNREACH' ||
    mysqlCode === 'ENETUNREACH' ||
    mysqlCode === 'ECONNRESET' ||
    mysqlCode === 'PROTOCOL_CONNECTION_LOST'
  ) {
    return new MySQLAdapterError({
      code: 'NETWORK',
      message: `Unable to reach MySQL host ${context.host ?? 'database'}:${context.port ?? 3306}.`,
      operation: context.operation,
      retryable: true,
      mysqlCode,
    });
  }

  return new MySQLAdapterError({
    code: 'DISCOVERY',
    message: `MySQL ${context.operation} failed: ${safeMessage}`,
    operation: context.operation,
    retryable: false,
    ...(mysqlCode ? { mysqlCode } : {}),
  });
}
