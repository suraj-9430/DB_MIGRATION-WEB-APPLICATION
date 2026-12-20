import type { ObjectId } from 'mongodb';
import type {
  AgentCapability,
  AgentHealthState,
  AgentRole,
  AgentStatus,
  DatabaseType,
  ConnectionRole,
  ConnectionSslMode,
  ConnectionStatus,
} from '@databridge/shared';

/**
 * Typed MongoDB collection names for DataBridge platform metadata ONLY.
 * Customer database rows MUST NEVER be stored in any of these collections.
 */
export const MONGO_COLLECTIONS = {
  users: 'users',
  clients: 'clients',
  memberships: 'memberships',
  projects: 'projects',
  connections: 'connections',
  agents: 'agents',
  agentEnrollmentTokens: 'agent_enrollment_tokens',
  schemaSnapshots: 'schema_snapshots',
  schemaPlans: 'schema_plans',
  conversionResults: 'conversion_results',
  ddlPreviews: 'ddl_previews',
  migrationExecutions: 'migration_executions',
  migrationCheckpoints: 'migration_checkpoints',
  validationReports: 'validation_reports',
  agentTelemetry: 'agent_telemetry',
  auditLogs: 'audit_logs',
  platformSettings: 'platform_settings',
  userSessions: 'user_sessions',
  agentCommands: 'agent_commands',
} as const;

export type MongoCollectionName = (typeof MONGO_COLLECTIONS)[keyof typeof MONGO_COLLECTIONS];

export interface MongoClientOrgDoc {
  readonly _id?: ObjectId;
  readonly name: string;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoProjectDoc {
  readonly _id?: ObjectId;
  readonly clientId: ObjectId;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoConnectionDoc {
  readonly _id?: ObjectId;
  readonly clientId: ObjectId;
  readonly projectId: ObjectId;
  readonly agentId: string;
  readonly name: string;
  readonly databaseType: DatabaseType;
  readonly role: ConnectionRole;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly sslMode: ConnectionSslMode;
  readonly secretProvider: string;
  readonly secretRef: string; // Opaque reference ONLY — never plaintext password
  readonly status: ConnectionStatus;
  readonly lastTestedAt: Date | null;
  readonly lastErrorCode: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoSchemaPlanDoc {
  readonly _id?: ObjectId;
  readonly migrationId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly planVersion: number;
  readonly planFingerprint: string;
  readonly status: 'DRAFT' | 'APPROVED';
  readonly irVersion: string;
  readonly ruleSetVersion: string;
  readonly sourceDialect: DatabaseType;
  readonly targetDialect: DatabaseType;
  readonly warningsAcknowledged: boolean;
  readonly approvedBy: string | null;
  readonly approvedAt: Date | null;
  readonly auditEventId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoMigrationCheckpointDoc {
  readonly _id?: ObjectId;
  readonly executionId: string;
  readonly migrationId: string;
  readonly planFingerprint: string;
  readonly tableId: string;
  readonly batchSequence: number;
  readonly cursorJson: Record<string, unknown> | null;
  readonly rowCount: number;
  readonly commitState: 'PENDING' | 'COMMITTED' | 'AMBIGUOUS' | 'RECONCILED' | 'FAILED';
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoAuditLogDoc {
  readonly _id?: ObjectId;
  readonly actorId: string;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly correlationId: string;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface MongoUserDoc {
  readonly _id?: ObjectId;
  readonly userId: string;
  readonly email: string;
  readonly normalizedEmail: string;
  readonly fullName: string;
  readonly passwordHash: string; // scrypt salt:hash — never plaintext
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoUserSessionDoc {
  readonly _id?: ObjectId;
  readonly sessionId: string;
  readonly tokenHash: string; // SHA-256 hex ONLY
  readonly userId: string;
  readonly activeClientId: string | null;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface MongoMembershipDoc {
  readonly _id?: ObjectId;
  readonly clientId: string;
  readonly userId: string;
  readonly role: 'OWNER' | 'ADMIN' | 'ENGINEER' | 'VIEWER';
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoClientTenantDoc {
  readonly _id?: ObjectId;
  readonly clientId: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED' | 'DISABLED';
  readonly version?: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoProjectTenantDoc {
  readonly _id?: ObjectId;
  readonly projectId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly version?: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoSavedConnectionDoc {
  readonly _id?: ObjectId;
  readonly connectionId: string;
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
  readonly secretProvider: string;
  readonly secretRef: string; // Opaque reference ONLY — never plaintext password
  readonly secretVersion?: number;
  readonly version?: number;
  readonly status: ConnectionStatus;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export type AgentCommandLifecycleStatus =
  | 'CREATED'
  | 'DISPATCHED'
  | 'RECEIVED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED';

export interface MongoAgentCommandDoc {
  readonly _id?: ObjectId;
  readonly commandId: string;
  readonly commandType: string;
  readonly protocolVersion: string;
  readonly agentId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly nonceHash: string;
  readonly correlationId: string;
  readonly status: AgentCommandLifecycleStatus;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly attempts?: number;
  readonly nextAttemptAt?: Date | null;
  readonly acknowledgedAt: Date | null;
  readonly completedAt: Date | null;
  readonly resultCode: string | null;
  readonly resultMessage: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface MongoAgentEnrollmentTokenDoc {
  readonly _id?: ObjectId;
  readonly tokenId: string;
  readonly tokenHash: string; // SHA-256 hex ONLY — never plaintext token
  readonly clientId: string;
  readonly projectId: string;
  readonly role: AgentRole;
  readonly allowedCapabilities: readonly AgentCapability[];
  readonly label: string | null;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly usedByAgentId: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
}

export interface MongoAgentIdentityDoc {
  readonly _id?: ObjectId;
  readonly agentId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly name: string;
  readonly role: AgentRole;
  readonly capabilities: readonly AgentCapability[];
  readonly version: string;
  readonly versionCompatible: boolean;
  readonly status: AgentStatus;
  readonly health: AgentHealthState;
  readonly secretHash: string; // SHA-256 hex ONLY — never plaintext secret
  readonly credentialVersion: number;
  readonly credentialRotatedAt: Date | null;
  readonly lastSeenAt: Date | null;
  readonly enrolledAt: Date;
  readonly revokedAt: Date | null;
  readonly revokedReason: string | null;
  readonly updatedAt: Date;
}
