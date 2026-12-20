import { MongoClient, type Db } from 'mongodb';
import { MONGO_COLLECTIONS } from './collections.js';

export interface MongoConfig {
  readonly uri: string;
  readonly database: string;
  readonly maxPoolSize: number;
  readonly serverSelectionTimeoutMs: number;
  readonly connectTimeoutMs: number;
}

export interface MongoHealthStatus {
  readonly provider: 'mongodb' | 'in-memory';
  readonly connected: boolean;
  readonly database: string | null;
  readonly latencyMs: number | null;
}

const URI_CREDENTIAL_PATTERN = /mongodb(?:\+srv)?:\/\/[^\s'"`]+/gi;

export function sanitizeMongoErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(URI_CREDENTIAL_PATTERN, 'mongodb://[REDACTED]');
}

export function loadMongoConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): MongoConfig | null {
  const uri = env['MONGODB_URI']?.trim();
  if (!uri) {
    return null;
  }
  if (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://')) {
    throw new Error('Invalid MONGODB_URI: must start with mongodb:// or mongodb+srv://');
  }

  const database = env['MONGODB_DATABASE']?.trim() || 'databridge_platform';
  if (/[\s/.$"\\]/.test(database)) {
    throw new Error('Invalid MONGODB_DATABASE: contains forbidden database name characters.');
  }

  return {
    uri,
    database,
    maxPoolSize: 10,
    serverSelectionTimeoutMs: 5_000,
    connectTimeoutMs: 5_000,
  };
}

let activeClient: MongoClient | null = null;
let activeDb: Db | null = null;
let activeDatabaseName: string | null = null;

export async function connectMongo(config: MongoConfig): Promise<Db> {
  if (activeDb) {
    return activeDb;
  }

  const client = new MongoClient(config.uri, {
    maxPoolSize: config.maxPoolSize,
    minPoolSize: 0,
    serverSelectionTimeoutMS: config.serverSelectionTimeoutMs,
    connectTimeoutMS: config.connectTimeoutMs,
    retryWrites: true,
  });

  try {
    await client.connect();
    const db = client.db(config.database);
    await db.command({ ping: 1 });
    activeClient = client;
    activeDb = db;
    activeDatabaseName = config.database;
    await ensureMongoIndexes(db);
    return db;
  } catch (err) {
    await client.close().catch(() => {});
    throw new Error(`MongoDB connection failed: ${sanitizeMongoErrorMessage(err)}`);
  }
}

export function getMongoDb(): Db | null {
  return activeDb;
}

export async function checkMongoHealth(): Promise<MongoHealthStatus> {
  if (!activeDb) {
    return {
      provider: 'in-memory',
      connected: false,
      database: null,
      latencyMs: null,
    };
  }

  const start = Date.now();
  try {
    await activeDb.command({ ping: 1 });
    return {
      provider: 'mongodb',
      connected: true,
      database: activeDatabaseName,
      latencyMs: Date.now() - start,
    };
  } catch {
    return {
      provider: 'mongodb',
      connected: false,
      database: activeDatabaseName,
      latencyMs: null,
    };
  }
}

/**
 * Idempotent index bootstrap for DataBridge metadata collections.
 */
export async function ensureMongoIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection(MONGO_COLLECTIONS.users).createIndex({ email: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.memberships)
      .createIndex({ clientId: 1, userId: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.projects)
      .createIndex({ clientId: 1, name: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.connections)
      .createIndex({ projectId: 1, name: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.connections)
      .createIndex({ clientId: 1, projectId: 1, status: 1 }),
    db
      .collection(MONGO_COLLECTIONS.agents)
      .createIndex({ projectId: 1, name: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.agents).createIndex({ agentId: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.agents).createIndex({ clientId: 1, projectId: 1, status: 1 }),
    db
      .collection(MONGO_COLLECTIONS.agentEnrollmentTokens)
      .createIndex({ tokenId: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.agentEnrollmentTokens)
      .createIndex({ tokenHash: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.agentEnrollmentTokens)
      .createIndex({ projectId: 1, expiresAt: 1 }),
    db
      .collection(MONGO_COLLECTIONS.schemaPlans)
      .createIndex({ migrationId: 1, planVersion: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.schemaPlans).createIndex({ planFingerprint: 1 }),
    db
      .collection(MONGO_COLLECTIONS.migrationExecutions)
      .createIndex({ migrationId: 1, startedAt: -1 }),
    db
      .collection(MONGO_COLLECTIONS.migrationCheckpoints)
      .createIndex({ executionId: 1, tableId: 1, batchSequence: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.migrationCheckpoints)
      .createIndex({ idempotencyKey: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.auditLogs)
      .createIndex({ clientId: 1, projectId: 1, createdAt: -1 }),
    db.collection(MONGO_COLLECTIONS.auditLogs).createIndex({ correlationId: 1 }),
    db.collection(MONGO_COLLECTIONS.users).createIndex({ userId: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.userSessions).createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.userSessions).createIndex({ userId: 1, expiresAt: 1 }),
    db.collection(MONGO_COLLECTIONS.clients).createIndex({ clientId: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.clients).createIndex({ name: 1 }, { unique: true }),
    db.collection(MONGO_COLLECTIONS.agentCommands).createIndex({ commandId: 1 }, { unique: true }),
    db
      .collection(MONGO_COLLECTIONS.agentCommands)
      .createIndex({ agentId: 1, status: 1, nextAttemptAt: 1 }),
    db.collection(MONGO_COLLECTIONS.agentCommands).createIndex({ expiresAt: 1 }),
  ]);
}

export async function closeMongo(): Promise<void> {
  const client = activeClient;
  activeClient = null;
  activeDb = null;
  activeDatabaseName = null;
  if (!client) {
    return;
  }
  await client.close().catch(() => {});
}
