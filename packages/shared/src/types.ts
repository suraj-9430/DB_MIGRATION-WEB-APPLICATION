export type SourceDatabaseType = 'postgresql' | 'mysql';
export type TargetDatabaseType = 'oracle';
export type DatabaseType = SourceDatabaseType | TargetDatabaseType;

export type MigrationJobStatus =
  | 'DRAFT'
  | 'ANALYZING'
  | 'READY'
  | 'QUEUED'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type ErrorPolicy = 'STOP_MIGRATION' | 'STOP_TABLE' | 'SKIP_FAILED_BATCH';

export type ClientRole = 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER';

export type AgentStatus = 'PENDING_ENROLLMENT' | 'ONLINE' | 'OFFLINE' | 'REVOKED' | 'DISABLED';

/**
 * Secret reference for customer database credentials.
 * Plaintext database passwords must never be stored in the platform metadata store.
 */
export interface SecretReference {
  readonly provider: 'local-env' | 'local-file' | 'vault' | 'kms';
  readonly key: string;
  readonly version?: string;
}

export interface ConnectionMetadata {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslEnabled: boolean;
  readonly secretReference: SecretReference;
}

export interface MigrationJobConfiguration {
  readonly migrateSchema: boolean;
  readonly migrateData: boolean;
  readonly migrateIndexes: boolean;
  readonly migrateConstraints: boolean;
  readonly batchSize: number;
  readonly parallelTables: number;
  readonly onError: ErrorPolicy;
}

export interface ApiMeta {
  readonly correlationId: string;
  readonly timestamp: string;
}

export interface PaginationMeta {
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

export interface ApiResponse<T> {
  readonly success: true;
  readonly data: T;
  readonly meta: ApiMeta;
  readonly pagination?: PaginationMeta;
}

export interface ApiErrorBody {
  readonly code: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  readonly success: false;
  readonly error: ApiErrorBody;
  readonly meta: ApiMeta;
}
