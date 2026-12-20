export type PostgreSQLSslMode = 'disable' | 'require' | 'verify-full';

export interface PostgreSQLSslConfig {
  readonly mode: PostgreSQLSslMode;
  readonly ca?: string;
}

export interface PostgreSQLAdapterConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl?: boolean | PostgreSQLSslConfig;
  readonly connectionTimeoutMillis?: number;
  readonly statementTimeoutMillis?: number;
  readonly queryTimeoutMillis?: number;
  readonly idleTimeoutMillis?: number;
  readonly maxPoolSize?: number;
  readonly applicationName?: string;
  readonly readOnly?: boolean;
  readonly excludeSystemSchemas?: boolean;
}

export interface ValidatedPostgreSQLConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl: false | { readonly rejectUnauthorized: boolean; readonly ca?: string };
  readonly connectionTimeoutMillis: number;
  readonly statementTimeoutMillis: number;
  readonly queryTimeoutMillis: number;
  readonly idleTimeoutMillis: number;
  readonly maxPoolSize: number;
  readonly applicationName: string;
  readonly readOnly: boolean;
  readonly excludeSystemSchemas: boolean;
}

export interface SanitizedPostgreSQLConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly sslEnabled: boolean;
  readonly sslMode: PostgreSQLSslMode;
  readonly connectionTimeoutMillis: number;
  readonly statementTimeoutMillis: number;
  readonly queryTimeoutMillis: number;
  readonly maxPoolSize: number;
  readonly readOnly: boolean;
  readonly excludeSystemSchemas: boolean;
}

export const DEFAULT_POSTGRES_PORT = 5432;
export const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
export const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_POOL_SIZE = 5;
export const DEFAULT_APPLICATION_NAME = 'databridge-agent';

const VALID_SSL_MODES = new Set<PostgreSQLSslMode>(['disable', 'require', 'verify-full']);

function validatePositiveInteger(
  value: number | undefined,
  defaultValue: number,
  fieldName: string,
  min: number,
  max: number,
): number {
  if (value === undefined) {
    return defaultValue;
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new PostgreSQLConfigValidationError(
      `Invalid ${fieldName}: expected an integer between ${min} and ${max}.`,
    );
  }
  return value;
}

function normalizeSsl(ssl: boolean | PostgreSQLSslConfig | undefined): {
  resolved: false | { readonly rejectUnauthorized: boolean; readonly ca?: string };
  mode: PostgreSQLSslMode;
} {
  if (ssl === undefined || ssl === false) {
    return { resolved: false, mode: 'disable' };
  }
  if (ssl === true) {
    // Do not silently disable TLS certificate verification.
    return { resolved: { rejectUnauthorized: true }, mode: 'verify-full' };
  }
  if (!VALID_SSL_MODES.has(ssl.mode)) {
    throw new PostgreSQLConfigValidationError(
      `Invalid ssl.mode: expected one of 'disable', 'require', 'verify-full'.`,
    );
  }
  if (ssl.mode === 'disable') {
    return { resolved: false, mode: 'disable' };
  }
  if (ssl.ca !== undefined && ssl.ca.trim().length === 0) {
    throw new PostgreSQLConfigValidationError('Invalid ssl.ca: CA certificate cannot be empty.');
  }
  if (ssl.mode === 'require') {
    return {
      resolved: ssl.ca ? { rejectUnauthorized: true, ca: ssl.ca } : { rejectUnauthorized: false },
      mode: 'require',
    };
  }
  return {
    resolved: ssl.ca ? { rejectUnauthorized: true, ca: ssl.ca } : { rejectUnauthorized: true },
    mode: 'verify-full',
  };
}

export class PostgreSQLConfigValidationError extends Error {
  readonly code = 'CONFIGURATION' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PostgreSQLConfigValidationError';
  }
}

export function validatePostgreSQLConfig(
  config: PostgreSQLAdapterConfig,
): ValidatedPostgreSQLConfig {
  const host = config.host?.trim();
  if (!host) {
    throw new PostgreSQLConfigValidationError('Invalid host: host must be a non-empty string.');
  }
  if (/\s/.test(host) || host.includes('://')) {
    throw new PostgreSQLConfigValidationError(
      'Invalid host: provide a hostname or IP address without protocol or whitespace.',
    );
  }

  const port = validatePositiveInteger(config.port, DEFAULT_POSTGRES_PORT, 'port', 1, 65535);

  const database = config.database?.trim();
  if (!database) {
    throw new PostgreSQLConfigValidationError(
      'Invalid database: database name must be a non-empty string.',
    );
  }

  const user = config.user?.trim();
  if (!user) {
    throw new PostgreSQLConfigValidationError('Invalid user: username must be a non-empty string.');
  }

  if (typeof config.password !== 'string') {
    throw new PostgreSQLConfigValidationError('Invalid password: password must be provided.');
  }

  const connectionTimeoutMillis = validatePositiveInteger(
    config.connectionTimeoutMillis,
    DEFAULT_CONNECTION_TIMEOUT_MS,
    'connectionTimeoutMillis',
    100,
    120_000,
  );
  const statementTimeoutMillis = validatePositiveInteger(
    config.statementTimeoutMillis,
    DEFAULT_STATEMENT_TIMEOUT_MS,
    'statementTimeoutMillis',
    100,
    300_000,
  );
  const queryTimeoutMillis = validatePositiveInteger(
    config.queryTimeoutMillis,
    DEFAULT_QUERY_TIMEOUT_MS,
    'queryTimeoutMillis',
    100,
    300_000,
  );
  const idleTimeoutMillis = validatePositiveInteger(
    config.idleTimeoutMillis,
    DEFAULT_IDLE_TIMEOUT_MS,
    'idleTimeoutMillis',
    100,
    300_000,
  );
  const maxPoolSize = validatePositiveInteger(
    config.maxPoolSize,
    DEFAULT_MAX_POOL_SIZE,
    'maxPoolSize',
    1,
    50,
  );

  const { resolved: ssl } = normalizeSsl(config.ssl);

  const applicationName = config.applicationName?.trim() || DEFAULT_APPLICATION_NAME;

  return {
    host,
    port,
    database,
    user,
    password: config.password,
    ssl,
    connectionTimeoutMillis,
    statementTimeoutMillis,
    queryTimeoutMillis,
    idleTimeoutMillis,
    maxPoolSize,
    applicationName,
    readOnly: config.readOnly ?? true,
    excludeSystemSchemas: config.excludeSystemSchemas ?? true,
  };
}

export function sanitizePostgreSQLConfig(
  config: ValidatedPostgreSQLConfig,
): SanitizedPostgreSQLConfig {
  const sslEnabled = config.ssl !== false;
  const sslMode: PostgreSQLSslMode = !sslEnabled
    ? 'disable'
    : config.ssl.rejectUnauthorized
      ? 'verify-full'
      : 'require';

  return {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    sslEnabled,
    sslMode,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    statementTimeoutMillis: config.statementTimeoutMillis,
    queryTimeoutMillis: config.queryTimeoutMillis,
    maxPoolSize: config.maxPoolSize,
    readOnly: config.readOnly,
    excludeSystemSchemas: config.excludeSystemSchemas,
  };
}

export function loadPostgreSQLConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): PostgreSQLAdapterConfig | null {
  const host = env['POSTGRES_HOST']?.trim();
  const database = env['POSTGRES_DATABASE']?.trim();
  const user = env['POSTGRES_USER']?.trim();
  const password = env['POSTGRES_PASSWORD'];

  if (!host || !database || !user || password === undefined) {
    return null;
  }

  const rawPort = env['POSTGRES_PORT']?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_POSTGRES_PORT;
  const sslMode = env['POSTGRES_SSL_MODE']?.trim() as PostgreSQLSslMode | undefined;
  const rawTimeout = env['POSTGRES_CONNECTION_TIMEOUT_MS']?.trim();
  const connectionTimeoutMillis = rawTimeout ? Number(rawTimeout) : undefined;

  return {
    host,
    port,
    database,
    user,
    password,
    ...(sslMode ? { ssl: { mode: sslMode } } : {}),
    ...(connectionTimeoutMillis !== undefined ? { connectionTimeoutMillis } : {}),
  };
}
