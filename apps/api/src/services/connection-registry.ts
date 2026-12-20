import { randomUUID } from 'node:crypto';
import type { ConnectionResponseDto, CreateConnectionRequest } from '@databridge/shared';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoAuditLogDoc,
  type MongoSavedConnectionDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

export class ConnectionRegistryError extends Error {
  readonly code: 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT' | 'VERSION_CONFLICT' | 'VALIDATION_ERROR';
  readonly statusCode: number;

  constructor(code: ConnectionRegistryError['code'], message: string, statusCode: number) {
    super(message);
    this.name = 'ConnectionRegistryError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function toResponseDto(doc: MongoSavedConnectionDoc): ConnectionResponseDto {
  return {
    id: doc.connectionId,
    clientId: doc.clientId,
    projectId: doc.projectId,
    agentId: doc.agentId,
    name: doc.name,
    databaseType: doc.databaseType,
    role: doc.role,
    host: doc.host,
    port: doc.port,
    databaseName: doc.databaseName,
    username: doc.username,
    sslMode: doc.sslMode,
    status: doc.status,
    secretConfigured: Boolean(doc.secretRef),
    lastTestedAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

/**
 * MongoDB-backed connection metadata registry.
 * NEVER persists or returns plaintext passwords — stores an opaque secretRef only.
 */
export class ConnectionRegistryService {
  private readonly getDb: () => Db | null;
  private readonly memConnections = new Map<string, MongoSavedConnectionDoc>();

  constructor(options?: { getDb?: () => Db | null }) {
    this.getDb = options?.getDb ?? getMongoDb;
  }

  async createConnection(
    request: CreateConnectionRequest,
    clientId: string,
    actorId: string,
    correlationId: string,
  ): Promise<ConnectionResponseDto> {
    const now = new Date();
    const connectionId = `conn_${randomUUID()}`;
    const doc: MongoSavedConnectionDoc = {
      connectionId,
      clientId,
      projectId: request.projectId,
      agentId: request.agentId,
      name: request.name,
      databaseType: request.databaseType,
      role: request.role,
      host: request.config.host,
      port: request.config.port,
      databaseName: request.config.databaseName,
      username: request.config.username,
      sslMode: request.config.sslMode,
      secretProvider: 'opaque-ref',
      secretRef: `vault://databridge/${request.projectId}/${connectionId}/v1`,
      secretVersion: 1,
      version: 1,
      status: 'NOT_TESTED',
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      const existing = await db
        .collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections)
        .findOne({ projectId: doc.projectId, name: doc.name });
      if (existing) {
        throw new ConnectionRegistryError(
          'CONFLICT',
          `Connection "${doc.name}" already exists in project "${doc.projectId}".`,
          409,
        );
      }
      await db.collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections).insertOne(doc);
    } else {
      for (const existing of this.memConnections.values()) {
        if (existing.projectId === doc.projectId && existing.name === doc.name) {
          throw new ConnectionRegistryError(
            'CONFLICT',
            `Connection "${doc.name}" already exists in project "${doc.projectId}".`,
            409,
          );
        }
      }
      this.memConnections.set(connectionId, doc);
    }

    await this.recordAudit(
      actorId,
      clientId,
      request.projectId,
      'CONNECTION_CREATED',
      connectionId,
      correlationId,
      {
        name: doc.name,
        databaseType: doc.databaseType,
        role: doc.role,
        host: doc.host,
        port: doc.port,
      },
    );

    return toResponseDto(doc);
  }

  async listConnections(
    projectId?: string,
    scopedClientId?: string | null,
  ): Promise<readonly ConnectionResponseDto[]> {
    const db = this.getDb();
    if (db) {
      const filter: Record<string, unknown> = {};
      if (projectId) filter['projectId'] = projectId;
      if (scopedClientId) filter['clientId'] = scopedClientId;
      const docs = await db
        .collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections)
        .find(filter)
        .sort({ createdAt: -1 })
        .toArray();
      return docs.map(toResponseDto);
    }
    return [...this.memConnections.values()]
      .filter(
        (c) =>
          (!projectId || c.projectId === projectId) &&
          (!scopedClientId || c.clientId === scopedClientId),
      )
      .map(toResponseDto);
  }

  async getConnection(
    connectionId: string,
    scopedClientId?: string | null,
  ): Promise<ConnectionResponseDto> {
    const doc = await this.findDoc(connectionId);
    if (!doc) {
      throw new ConnectionRegistryError(
        'NOT_FOUND',
        `Connection "${connectionId}" not found.`,
        404,
      );
    }
    if (scopedClientId && doc.clientId !== scopedClientId) {
      throw new ConnectionRegistryError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }
    return toResponseDto(doc);
  }

  async updateConnection(
    connectionId: string,
    patch: {
      name?: string | undefined;
      agentId?: string | undefined;
      host?: string | undefined;
      port?: number | undefined;
      expectedVersion?: number | undefined;
    },
    scopedClientId: string | null | undefined,
    actorId: string,
    correlationId: string,
  ): Promise<ConnectionResponseDto> {
    const existing = await this.findDoc(connectionId);
    if (!existing) {
      throw new ConnectionRegistryError(
        'NOT_FOUND',
        `Connection "${connectionId}" not found.`,
        404,
      );
    }
    if (scopedClientId && existing.clientId !== scopedClientId) {
      throw new ConnectionRegistryError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }

    const currentVersion = existing.version ?? 1;
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== currentVersion) {
      throw new ConnectionRegistryError(
        'VERSION_CONFLICT',
        'Connection was modified by another request. Refresh and retry.',
        409,
      );
    }

    const now = new Date();
    const updated: MongoSavedConnectionDoc = {
      ...existing,
      name: patch.name?.trim() || existing.name,
      agentId: patch.agentId?.trim() || existing.agentId,
      host: patch.host?.trim() || existing.host,
      port:
        typeof patch.port === 'number' && patch.port >= 1 && patch.port <= 65535
          ? Math.trunc(patch.port)
          : existing.port,
      version: currentVersion + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections).updateOne(
        { connectionId },
        {
          $set: {
            name: updated.name,
            agentId: updated.agentId,
            host: updated.host,
            port: updated.port,
            version: updated.version,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memConnections.set(connectionId, updated);
    }

    await this.recordAudit(
      actorId,
      existing.clientId,
      existing.projectId,
      'CONNECTION_UPDATED',
      connectionId,
      correlationId,
      { name: updated.name, version: updated.version },
    );

    return toResponseDto(updated);
  }

  async rotateSecret(
    connectionId: string,
    scopedClientId: string | null | undefined,
    actorId: string,
    correlationId: string,
  ): Promise<{ connectionId: string; secretVersion: number; rotatedAt: string }> {
    const existing = await this.findDoc(connectionId);
    if (!existing) {
      throw new ConnectionRegistryError(
        'NOT_FOUND',
        `Connection "${connectionId}" not found.`,
        404,
      );
    }
    if (scopedClientId && existing.clientId !== scopedClientId) {
      throw new ConnectionRegistryError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }

    const now = new Date();
    const nextSecretVersion = (existing.secretVersion ?? 1) + 1;
    const nextRef = `vault://databridge/${existing.projectId}/${connectionId}/v${nextSecretVersion}`;
    const updated: MongoSavedConnectionDoc = {
      ...existing,
      secretRef: nextRef,
      secretVersion: nextSecretVersion,
      version: (existing.version ?? 1) + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections).updateOne(
        { connectionId },
        {
          $set: {
            secretRef: nextRef,
            secretVersion: nextSecretVersion,
            version: updated.version,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memConnections.set(connectionId, updated);
    }

    await this.recordAudit(
      actorId,
      existing.clientId,
      existing.projectId,
      'CONNECTION_SECRET_ROTATED',
      connectionId,
      correlationId,
      { secretVersion: nextSecretVersion },
    );

    return { connectionId, secretVersion: nextSecretVersion, rotatedAt: now.toISOString() };
  }

  async archiveConnection(
    connectionId: string,
    scopedClientId: string | null | undefined,
    actorId: string,
    correlationId: string,
  ): Promise<ConnectionResponseDto> {
    const existing = await this.findDoc(connectionId);
    if (!existing) {
      throw new ConnectionRegistryError(
        'NOT_FOUND',
        `Connection "${connectionId}" not found.`,
        404,
      );
    }
    if (scopedClientId && existing.clientId !== scopedClientId) {
      throw new ConnectionRegistryError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }

    const now = new Date();
    const updated: MongoSavedConnectionDoc = {
      ...existing,
      status: 'DISABLED',
      version: (existing.version ?? 1) + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections)
        .updateOne(
          { connectionId },
          { $set: { status: 'DISABLED', version: updated.version, updatedAt: now } },
        );
    } else {
      this.memConnections.set(connectionId, updated);
    }

    await this.recordAudit(
      actorId,
      existing.clientId,
      existing.projectId,
      'CONNECTION_ARCHIVED',
      connectionId,
      correlationId,
    );

    return toResponseDto(updated);
  }

  private async findDoc(connectionId: string): Promise<MongoSavedConnectionDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections)
        .findOne({ connectionId });
    }
    return this.memConnections.get(connectionId) ?? null;
  }

  private async recordAudit(
    actorId: string,
    clientId: string,
    projectId: string,
    action: string,
    resourceId: string,
    correlationId: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const db = this.getDb();
    if (!db) return;
    const doc: MongoAuditLogDoc = {
      actorId,
      clientId,
      projectId,
      action,
      resourceType: 'CONNECTION',
      resourceId,
      correlationId,
      ...(metadata ? { metadata } : {}),
      createdAt: new Date(),
    };
    await db.collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs).insertOne(doc);
  }
}
