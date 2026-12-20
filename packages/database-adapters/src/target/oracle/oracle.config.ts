import type { ConnectionSslMode, OracleConnectBy } from '@databridge/shared';

export interface OracleAdapterConfig {
  readonly host: string;
  readonly port: number;
  readonly connectBy: OracleConnectBy;
  readonly identifier: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode?: ConnectionSslMode;
  readonly connectTimeoutSeconds?: number;
}

export interface ValidatedOracleConfig {
  readonly host: string;
  readonly port: number;
  readonly connectBy: OracleConnectBy;
  readonly identifier: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode: ConnectionSslMode;
  readonly connectTimeoutSeconds: number;
  readonly connectString: string;
}

export const DEFAULT_ORACLE_PORT = 1521;

export class OracleAdapterError extends Error {
  readonly code:
    'CONFIGURATION' | 'AUTHENTICATION' | 'INVALID_IDENTIFIER' | 'NETWORK' | 'TIMEOUT' | 'DISCOVERY';
  readonly operation: string;
  readonly retryable: boolean;

  constructor(options: {
    code: OracleAdapterError['code'];
    message: string;
    operation: string;
    retryable: boolean;
  }) {
    super(options.message);
    this.name = 'OracleAdapterError';
    this.code = options.code;
    this.operation = options.operation;
    this.retryable = options.retryable;
  }
}

export function buildOracleConnectString(
  host: string,
  port: number,
  connectBy: OracleConnectBy,
  identifier: string,
  sslMode: ConnectionSslMode,
): string {
  const protocol = sslMode === 'disable' ? 'TCP' : 'TCPS';
  const idClause = connectBy === 'SID' ? `(SID=${identifier})` : `(SERVICE_NAME=${identifier})`;
  return `(DESCRIPTION=(ADDRESS=(PROTOCOL=${protocol})(HOST=${host})(PORT=${port}))(CONNECT_DATA=${idClause}))`;
}

export function validateOracleConfig(config: OracleAdapterConfig): ValidatedOracleConfig {
  const host = config.host?.trim();
  if (!host || /\s/.test(host) || host.includes('://')) {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message: 'Invalid Oracle host: provide a hostname or IP without protocol or whitespace.',
      operation: 'connect',
      retryable: false,
    });
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message: 'Invalid Oracle port: expected an integer between 1 and 65535.',
      operation: 'connect',
      retryable: false,
    });
  }
  const identifier = config.identifier?.trim();
  if (!identifier || /[\s()=]/.test(identifier)) {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message: 'Invalid Oracle Service Name or SID.',
      operation: 'connect',
      retryable: false,
    });
  }
  const user = config.user?.trim();
  if (!user) {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message: 'Invalid Oracle username: username is required.',
      operation: 'connect',
      retryable: false,
    });
  }
  if (typeof config.password !== 'string' || config.password.length === 0) {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message: 'Invalid Oracle password: password is required.',
      operation: 'connect',
      retryable: false,
    });
  }

  const sslMode = config.sslMode ?? 'verify-full';
  const connectTimeoutSeconds = config.connectTimeoutSeconds ?? 10;

  return {
    host,
    port: config.port,
    connectBy: config.connectBy,
    identifier,
    user,
    password: config.password,
    sslMode,
    connectTimeoutSeconds,
    connectString: buildOracleConnectString(
      host,
      config.port,
      config.connectBy,
      identifier,
      sslMode,
    ),
  };
}

export function classifyOracleError(
  err: unknown,
  context: { operation: string; host?: string; port?: number; secretValues?: readonly string[] },
): OracleAdapterError {
  if (err instanceof OracleAdapterError) {
    return err;
  }
  const raw = typeof err === 'object' && err !== null ? (err as { message?: unknown }) : {};
  let message = typeof raw.message === 'string' ? raw.message : String(err);
  for (const secret of context.secretValues ?? []) {
    if (secret.length > 0) {
      message = message.split(secret).join('[REDACTED]');
    }
  }

  if (message.includes('ORA-01017')) {
    return new OracleAdapterError({
      code: 'AUTHENTICATION',
      message: 'Oracle authentication failed. Verify the username and password.',
      operation: context.operation,
      retryable: false,
    });
  }
  if (
    message.includes('ORA-12514') ||
    message.includes('ORA-12505') ||
    message.includes('NJS-518')
  ) {
    return new OracleAdapterError({
      code: 'INVALID_IDENTIFIER',
      message: 'Oracle listener does not recognize the specified Service Name or SID.',
      operation: context.operation,
      retryable: false,
    });
  }
  if (
    message.includes('ORA-12541') ||
    message.includes('NJS-510') ||
    message.includes('ECONNREFUSED') ||
    message.includes('ENOTFOUND')
  ) {
    return new OracleAdapterError({
      code: 'NETWORK',
      message: `Unable to reach Oracle listener at ${context.host ?? 'host'}:${context.port ?? 1521}.`,
      operation: context.operation,
      retryable: true,
    });
  }
  if (message.toLowerCase().includes('timeout') || message.includes('NJS-511')) {
    return new OracleAdapterError({
      code: 'TIMEOUT',
      message: `Oracle ${context.operation} timed out.`,
      operation: context.operation,
      retryable: true,
    });
  }
  return new OracleAdapterError({
    code: 'DISCOVERY',
    message: `Oracle ${context.operation} failed: ${message}`,
    operation: context.operation,
    retryable: false,
  });
}
