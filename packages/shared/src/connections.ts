import type { DatabaseType, SecretReference } from './types.js';

export type ConnectionRole = 'SOURCE' | 'TARGET';

export type ConnectionSslMode = 'disable' | 'require' | 'verify-full';

export type ConnectionStatus = 'NOT_TESTED' | 'TESTING' | 'CONNECTED' | 'FAILED' | 'DISABLED';

export type AgentCommandType = 'TEST_CONNECTION' | 'DISCOVER_SCHEMA';

export const CONNECTION_ROLES = ['SOURCE', 'TARGET'] as const;
export const CONNECTION_SSL_MODES = ['disable', 'require', 'verify-full'] as const;
export const CONNECTION_STATUSES = [
  'NOT_TESTED',
  'TESTING',
  'CONNECTED',
  'FAILED',
  'DISABLED',
] as const;
export const ALLOWED_AGENT_COMMAND_TYPES = ['TEST_CONNECTION', 'DISCOVER_SCHEMA'] as const;

export const DEFAULT_DATABASE_PORTS: Readonly<Record<DatabaseType, number>> = {
  postgresql: 5432,
  mysql: 3306,
  oracle: 1521,
};

export const CONNECTION_LIMITS = {
  nameMinLength: 2,
  nameMaxLength: 100,
  hostMaxLength: 253,
  databaseNameMaxLength: 128,
  usernameMaxLength: 128,
  passwordMaxLength: 1024,
  portMin: 1,
  portMax: 65535,
} as const;

export type OracleConnectBy = 'SERVICE_NAME' | 'SID';

export interface OracleConnectionOptions {
  readonly connectBy: OracleConnectBy;
  readonly identifier: string;
}

export interface ConnectionEndpointInput {
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly oracle?: OracleConnectionOptions;
}

/**
 * Transient secret input accepted ONLY on connection creation or explicit rotation.
 * Must NEVER be stored in plaintext in the metadata DB, logged, or returned in any response.
 */
export interface TransientConnectionSecretInput {
  readonly password: string;
}

export interface CreateConnectionRequest {
  readonly name: string;
  readonly projectId: string;
  readonly databaseType: DatabaseType;
  readonly role: ConnectionRole;
  readonly agentId: string;
  readonly config: ConnectionEndpointInput;
  readonly secret: TransientConnectionSecretInput;
}

export interface UpdateConnectionRequest {
  readonly name?: string;
  readonly agentId?: string;
  readonly config?: Partial<ConnectionEndpointInput>;
  readonly secret?: TransientConnectionSecretInput;
}

export interface ListConnectionsQuery {
  readonly projectId?: string;
  readonly databaseType?: DatabaseType;
  readonly role?: ConnectionRole;
  readonly status?: ConnectionStatus;
  readonly search?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

/**
 * Non-secret connection record shape stored in the platform metadata database.
 * Contains an opaque `secretRef` — never a plaintext password.
 */
export interface StoredConnectionRecord {
  readonly id: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly role: ConnectionRole;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly secretProvider: SecretReference['provider'];
  readonly secretRef: string;
  readonly status: ConnectionStatus;
  readonly lastTestedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Safe API response DTO returned to the Angular frontend.
 * Exposes `secretConfigured` boolean only — never passwords or raw secret references.
 */
export interface ConnectionResponseDto {
  readonly id: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly role: ConnectionRole;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly status: ConnectionStatus;
  readonly secretConfigured: boolean;
  readonly lastTestedAt: string | null;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ConnectionTestResponseDto {
  readonly connectionId: string;
  readonly requestId: string;
  readonly status: ConnectionStatus;
  readonly durationMs: number | null;
  readonly errorCode: string | null;
  readonly message: string | null;
  readonly testedAt: string;
}

/**
 * Typed, allowlisted cloud-to-agent commands referencing opaque secrets only.
 */
export interface AgentConnectionCommandBase {
  readonly commandId: string;
  readonly type: AgentCommandType;
  readonly correlationId: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly connectionId: string;
  readonly databaseType: DatabaseType;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly oracle?: OracleConnectionOptions;
  readonly secretRef: SecretReference;
  readonly expiresAt: string;
}

export interface EncryptedCredentialEnvelope {
  readonly algorithm: 'aes-256-gcm';
  readonly iv: string;
  readonly authTag: string;
  readonly ciphertext: string;
}

export interface AgentTestConnectionCommand extends AgentConnectionCommandBase {
  readonly type: 'TEST_CONNECTION';
  /**
   * Optional short-lived encrypted credential envelope used ONLY for unsaved draft
   * connection tests. Never persisted to disk/database and never logged.
   */
  readonly encryptedCredentials?: EncryptedCredentialEnvelope;
}

export interface AgentDiscoverSchemaCommand extends AgentConnectionCommandBase {
  readonly type: 'DISCOVER_SCHEMA';
  readonly schemaFilter?: string;
  readonly encryptedCredentials?: EncryptedCredentialEnvelope;
}

export interface DiscoveredColumnSummary {
  readonly name: string;
  readonly dataType: string;
  readonly nullable: boolean;
  readonly isPrimaryKey: boolean;
}

export interface DiscoveredForeignKeySummary {
  readonly name: string;
  readonly columns: readonly string[];
  readonly referencedSchema: string;
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

export interface DiscoveredTableSummary {
  readonly schema: string;
  readonly name: string;
  readonly estimatedRows?: string;
  readonly columns: readonly DiscoveredColumnSummary[];
  readonly primaryKeys: readonly string[];
  readonly foreignKeys: readonly DiscoveredForeignKeySummary[];
}

export interface AgentDiscoverSchemaResult {
  readonly commandId: string;
  readonly connectionId: string;
  readonly success: boolean;
  readonly durationMs: number;
  readonly schemas: readonly string[];
  readonly tables: readonly DiscoveredTableSummary[];
  readonly errorCode?: string;
  readonly message?: string;
  readonly completedAt: string;
}

export type AgentPendingCommand = AgentTestConnectionCommand | AgentDiscoverSchemaCommand;
export type AgentCommandResult = AgentTestConnectionResult | AgentDiscoverSchemaResult;

export interface AgentTestConnectionResult {
  readonly commandId: string;
  readonly connectionId: string;
  readonly success: boolean;
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly message?: string;
  readonly completedAt: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: Record<string, string> };

const DATABASE_TYPES = new Set<DatabaseType>(['postgresql', 'mysql', 'oracle']);
const ROLES = new Set<ConnectionRole>(CONNECTION_ROLES);
const SSL_MODES = new Set<ConnectionSslMode>(CONNECTION_SSL_MODES);

// Matches ASCII control characters (0x00–0x1F, 0x7F) without using regex control ranges.
function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isCompatibleConnectionRole(
  databaseType: DatabaseType,
  role: ConnectionRole,
): boolean {
  if (databaseType === 'oracle') {
    return role === 'TARGET';
  }
  // PostgreSQL and MySQL can be selected as either SOURCE or TARGET.
  return true;
}

function validateHost(raw: unknown, errors: Record<string, string>, field: string): string {
  if (typeof raw !== 'string') {
    errors[field] = 'Host is required.';
    return '';
  }
  const host = raw.trim();
  if (!host) {
    errors[field] = 'Host is required.';
    return '';
  }
  if (host.length > CONNECTION_LIMITS.hostMaxLength) {
    errors[field] = `Host must be at most ${CONNECTION_LIMITS.hostMaxLength} characters.`;
    return '';
  }
  if (/\s/.test(host) || host.includes('://') || hasControlCharacters(host)) {
    errors[field] = 'Provide a valid hostname or IP address without protocol or spaces.';
    return '';
  }
  return host;
}

function validatePort(raw: unknown, errors: Record<string, string>, field: string): number {
  if (
    typeof raw !== 'number' ||
    !Number.isInteger(raw) ||
    raw < CONNECTION_LIMITS.portMin ||
    raw > CONNECTION_LIMITS.portMax
  ) {
    errors[field] =
      `Port must be an integer between ${CONNECTION_LIMITS.portMin} and ${CONNECTION_LIMITS.portMax}.`;
    return 0;
  }
  return raw;
}

function validateBoundedIdentifier(
  raw: unknown,
  label: string,
  maxLength: number,
  errors: Record<string, string>,
  field: string,
): string {
  if (typeof raw !== 'string') {
    errors[field] = `${label} is required.`;
    return '';
  }
  const value = raw.trim();
  if (!value) {
    errors[field] = `${label} is required.`;
    return '';
  }
  if (value.length > maxLength) {
    errors[field] = `${label} must be at most ${maxLength} characters.`;
    return '';
  }
  if (hasControlCharacters(value)) {
    errors[field] = `${label} cannot contain control characters.`;
    return '';
  }
  return value;
}

function validatePassword(raw: unknown, errors: Record<string, string>, field: string): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    errors[field] = 'Password is required.';
    return '';
  }
  if (raw.length > CONNECTION_LIMITS.passwordMaxLength) {
    errors[field] = `Password must be at most ${CONNECTION_LIMITS.passwordMaxLength} characters.`;
    return '';
  }
  return raw;
}

export function validateCreateConnectionRequest(
  input: unknown,
): ValidationResult<CreateConnectionRequest> {
  const errors: Record<string, string> = {};
  if (!isRecord(input)) {
    return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  }

  const rawName = typeof input['name'] === 'string' ? input['name'].trim() : '';
  if (rawName.length < CONNECTION_LIMITS.nameMinLength) {
    errors['name'] =
      `Connection name must be at least ${CONNECTION_LIMITS.nameMinLength} characters.`;
  } else if (rawName.length > CONNECTION_LIMITS.nameMaxLength) {
    errors['name'] =
      `Connection name must be at most ${CONNECTION_LIMITS.nameMaxLength} characters.`;
  } else if (hasControlCharacters(rawName)) {
    errors['name'] = 'Connection name cannot contain control characters.';
  }

  const projectId = typeof input['projectId'] === 'string' ? input['projectId'].trim() : '';
  if (!projectId) {
    errors['projectId'] = 'Project is required.';
  }

  const agentId = typeof input['agentId'] === 'string' ? input['agentId'].trim() : '';
  if (!agentId) {
    errors['agentId'] = 'Agent is required.';
  }

  const rawDbType = input['databaseType'];
  const databaseType =
    typeof rawDbType === 'string' && DATABASE_TYPES.has(rawDbType as DatabaseType)
      ? (rawDbType as DatabaseType)
      : null;
  if (!databaseType) {
    errors['databaseType'] = 'Database type must be postgresql, mysql, or oracle.';
  }

  const rawRole = input['role'];
  const role =
    typeof rawRole === 'string' && ROLES.has(rawRole as ConnectionRole)
      ? (rawRole as ConnectionRole)
      : null;
  if (!role) {
    errors['role'] = 'Role must be SOURCE or TARGET.';
  }

  if (databaseType && role && !isCompatibleConnectionRole(databaseType, role)) {
    errors['role'] =
      `${databaseType} connections must use role ${databaseType === 'oracle' ? 'TARGET' : 'SOURCE'}.`;
  }

  const config = isRecord(input['config']) ? input['config'] : {};
  const host = validateHost(config['host'], errors, 'config.host');
  const port = validatePort(config['port'], errors, 'config.port');
  const databaseName = validateBoundedIdentifier(
    config['databaseName'],
    'Database name',
    CONNECTION_LIMITS.databaseNameMaxLength,
    errors,
    'config.databaseName',
  );
  const username = validateBoundedIdentifier(
    config['username'],
    'Username',
    CONNECTION_LIMITS.usernameMaxLength,
    errors,
    'config.username',
  );

  const rawSslMode = config['sslMode'];
  const sslMode =
    typeof rawSslMode === 'string' && SSL_MODES.has(rawSslMode as ConnectionSslMode)
      ? (rawSslMode as ConnectionSslMode)
      : null;
  if (!sslMode) {
    errors['config.sslMode'] = 'SSL mode must be disable, require, or verify-full.';
  }

  let oracleOptions: OracleConnectionOptions | undefined;
  if (databaseType === 'oracle') {
    const rawOracle = isRecord(config['oracle']) ? config['oracle'] : null;
    const rawConnectBy = rawOracle?.['connectBy'];
    const connectBy: OracleConnectBy =
      rawConnectBy === 'SID' || rawConnectBy === 'SERVICE_NAME' ? rawConnectBy : 'SERVICE_NAME';
    const rawId =
      typeof rawOracle?.['identifier'] === 'string' ? rawOracle['identifier'].trim() : databaseName;
    if (!rawId || hasControlCharacters(rawId)) {
      errors['config.oracle.identifier'] = 'Oracle Service Name or SID is required.';
    } else {
      oracleOptions = { connectBy, identifier: rawId };
    }
  }

  const secret = isRecord(input['secret']) ? input['secret'] : {};
  const password = validatePassword(secret['password'], errors, 'secret.password');

  if (Object.keys(errors).length > 0 || !databaseType || !role || !sslMode) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      name: rawName,
      projectId,
      databaseType,
      role,
      agentId,
      config: {
        host,
        port,
        databaseName,
        username,
        sslMode,
        ...(oracleOptions ? { oracle: oracleOptions } : {}),
      },
      secret: { password },
    },
  };
}

export function validateUpdateConnectionRequest(
  input: unknown,
): ValidationResult<UpdateConnectionRequest> {
  const errors: Record<string, string> = {};
  if (!isRecord(input)) {
    return { ok: false, errors: { body: 'Request body must be a JSON object.' } };
  }

  let hasChange = false;
  let name: string | undefined;
  let agentId: string | undefined;
  let configUpdate: Partial<ConnectionEndpointInput> | undefined;
  let secretUpdate: TransientConnectionSecretInput | undefined;

  if (input['name'] !== undefined) {
    hasChange = true;
    const trimmed = typeof input['name'] === 'string' ? input['name'].trim() : '';
    if (
      trimmed.length < CONNECTION_LIMITS.nameMinLength ||
      trimmed.length > CONNECTION_LIMITS.nameMaxLength ||
      hasControlCharacters(trimmed)
    ) {
      errors['name'] =
        `Connection name must be between ${CONNECTION_LIMITS.nameMinLength} and ${CONNECTION_LIMITS.nameMaxLength} characters.`;
    } else {
      name = trimmed;
    }
  }

  if (input['agentId'] !== undefined) {
    hasChange = true;
    const trimmed = typeof input['agentId'] === 'string' ? input['agentId'].trim() : '';
    if (!trimmed) {
      errors['agentId'] = 'Agent ID cannot be empty.';
    } else {
      agentId = trimmed;
    }
  }

  if (input['config'] !== undefined) {
    if (!isRecord(input['config'])) {
      errors['config'] = 'Config must be an object.';
    } else {
      const rawCfg = input['config'];
      const nextCfg: {
        host?: string;
        port?: number;
        databaseName?: string;
        username?: string;
        sslMode?: ConnectionSslMode;
      } = {};
      if (rawCfg['host'] !== undefined) {
        hasChange = true;
        nextCfg.host = validateHost(rawCfg['host'], errors, 'config.host');
      }
      if (rawCfg['port'] !== undefined) {
        hasChange = true;
        nextCfg.port = validatePort(rawCfg['port'], errors, 'config.port');
      }
      if (rawCfg['databaseName'] !== undefined) {
        hasChange = true;
        nextCfg.databaseName = validateBoundedIdentifier(
          rawCfg['databaseName'],
          'Database name',
          CONNECTION_LIMITS.databaseNameMaxLength,
          errors,
          'config.databaseName',
        );
      }
      if (rawCfg['username'] !== undefined) {
        hasChange = true;
        nextCfg.username = validateBoundedIdentifier(
          rawCfg['username'],
          'Username',
          CONNECTION_LIMITS.usernameMaxLength,
          errors,
          'config.username',
        );
      }
      if (rawCfg['sslMode'] !== undefined) {
        hasChange = true;
        const mode = rawCfg['sslMode'];
        if (typeof mode === 'string' && SSL_MODES.has(mode as ConnectionSslMode)) {
          nextCfg.sslMode = mode as ConnectionSslMode;
        } else {
          errors['config.sslMode'] = 'SSL mode must be disable, require, or verify-full.';
        }
      }
      if (Object.keys(nextCfg).length > 0) {
        configUpdate = nextCfg;
      }
    }
  }

  if (input['secret'] !== undefined) {
    hasChange = true;
    if (!isRecord(input['secret'])) {
      errors['secret'] = 'Secret must be an object containing a password.';
    } else {
      const password = validatePassword(input['secret']['password'], errors, 'secret.password');
      secretUpdate = { password };
    }
  }

  if (!hasChange && Object.keys(errors).length === 0) {
    errors['body'] = 'Provide at least one field to update.';
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      ...(name !== undefined ? { name } : {}),
      ...(agentId !== undefined ? { agentId } : {}),
      ...(configUpdate !== undefined ? { config: configUpdate } : {}),
      ...(secretUpdate !== undefined ? { secret: secretUpdate } : {}),
    },
  };
}

/**
 * Projects a stored connection record into a safe API response DTO.
 * Explicitly omits `secretRef` and `secretProvider`.
 */
export function toConnectionResponseDto(record: StoredConnectionRecord): ConnectionResponseDto {
  return {
    id: record.id,
    clientId: record.clientId,
    projectId: record.projectId,
    agentId: record.agentId,
    name: record.name,
    databaseType: record.databaseType,
    role: record.role,
    host: record.host,
    port: record.port,
    databaseName: record.databaseName,
    username: record.username,
    sslMode: record.sslMode,
    status: record.status,
    secretConfigured: record.secretRef.trim().length > 0,
    lastTestedAt: record.lastTestedAt,
    lastErrorCode: record.lastErrorCode,
    lastErrorMessage: record.lastErrorMessage,
    createdBy: record.createdBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
