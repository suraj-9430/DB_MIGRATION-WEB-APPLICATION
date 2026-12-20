import type { ConnectionSslMode } from '@databridge/shared';

export interface MySQLAdapterConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly sslMode?: ConnectionSslMode;
  readonly sslCa?: string;
  readonly connectTimeoutMillis?: number;
  readonly queryTimeoutMillis?: number;
}

export interface ValidatedMySQLConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl: false | { readonly rejectUnauthorized: boolean; readonly ca?: string };
  readonly connectTimeoutMillis: number;
  readonly queryTimeoutMillis: number;
}

export const DEFAULT_MYSQL_PORT = 3306;
export const DEFAULT_MYSQL_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_MYSQL_QUERY_TIMEOUT_MS = 10_000;

export class MySQLConfigValidationError extends Error {
  readonly code = 'CONFIGURATION' as const;

  constructor(message: string) {
    super(message);
    this.name = 'MySQLConfigValidationError';
  }
}

function validateInt(
  value: number | undefined,
  fallback: number,
  field: string,
  min: number,
  max: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new MySQLConfigValidationError(
      `Invalid ${field}: expected an integer between ${min} and ${max}.`,
    );
  }
  return value;
}

export function validateMySQLConfig(config: MySQLAdapterConfig): ValidatedMySQLConfig {
  const host = config.host?.trim();
  if (!host || /\s/.test(host) || host.includes('://')) {
    throw new MySQLConfigValidationError(
      'Invalid host: provide a hostname or IP address without protocol or whitespace.',
    );
  }

  const port = validateInt(config.port, DEFAULT_MYSQL_PORT, 'port', 1, 65535);

  const database = config.database?.trim();
  if (!database) {
    throw new MySQLConfigValidationError('Invalid database: database name is required.');
  }

  const user = config.user?.trim();
  if (!user) {
    throw new MySQLConfigValidationError('Invalid user: username is required.');
  }

  if (typeof config.password !== 'string') {
    throw new MySQLConfigValidationError('Invalid password: password must be a string.');
  }

  const sslMode = config.sslMode ?? 'disable';
  let ssl: false | { readonly rejectUnauthorized: boolean; readonly ca?: string } = false;
  if (sslMode === 'require') {
    ssl = config.sslCa
      ? { rejectUnauthorized: true, ca: config.sslCa }
      : { rejectUnauthorized: false };
  } else if (sslMode === 'verify-full') {
    ssl = config.sslCa
      ? { rejectUnauthorized: true, ca: config.sslCa }
      : { rejectUnauthorized: true };
  }

  return {
    host,
    port,
    database,
    user,
    password: config.password,
    ssl,
    connectTimeoutMillis: validateInt(
      config.connectTimeoutMillis,
      DEFAULT_MYSQL_CONNECT_TIMEOUT_MS,
      'connectTimeoutMillis',
      100,
      120_000,
    ),
    queryTimeoutMillis: validateInt(
      config.queryTimeoutMillis,
      DEFAULT_MYSQL_QUERY_TIMEOUT_MS,
      'queryTimeoutMillis',
      100,
      120_000,
    ),
  };
}

export function loadMySQLConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): MySQLAdapterConfig | null {
  const host = env['MYSQL_HOST']?.trim();
  const database = env['MYSQL_DATABASE']?.trim();
  const user = env['MYSQL_USER']?.trim();
  const password = env['MYSQL_PASSWORD'];
  if (!host || !database || !user || password === undefined) {
    return null;
  }

  const rawPort = env['MYSQL_PORT']?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_MYSQL_PORT;
  const sslMode = env['MYSQL_SSL_MODE']?.trim() as ConnectionSslMode | undefined;

  return {
    host,
    port,
    database,
    user,
    password,
    ...(sslMode ? { sslMode } : {}),
  };
}
