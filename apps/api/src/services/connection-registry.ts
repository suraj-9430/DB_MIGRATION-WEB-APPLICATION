import { randomUUID } from 'node:crypto';
import type { ConnectionResponseDto, CreateConnectionRequest } from '@databridge/shared';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoAuditLogDoc,
  type MongoSavedConnectionDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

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
 * NEVER persists plaintext passwords — stores an opaque secretRef only.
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
      secretRef: `vault://databridge/${request.projectId}/${connectionId}`,
      status: 'NOT_TESTED',
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections).insertOne(doc);
      const audit: MongoAuditLogDoc = {
        actorId,
        clientId,
        projectId: request.projectId,
        action: 'CONNECTION_CREATED',
        resourceType: 'CONNECTION',
        resourceId: connectionId,
        correlationId,
        metadata: {
          name: doc.name,
          databaseType: doc.databaseType,
          role: doc.role,
          host: doc.host,
          port: doc.port,
        },
        createdAt: now,
      };
      await db.collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs).insertOne(audit);
    } else {
      this.memConnections.set(connectionId, doc);
    }

    return toResponseDto(doc);
  }

  async listConnections(projectId?: string): Promise<readonly ConnectionResponseDto[]> {
    const db = this.getDb();
    if (db) {
      const docs = await db
        .collection<MongoSavedConnectionDoc>(MONGO_COLLECTIONS.connections)
        .find(projectId ? { projectId } : {})
        .sort({ createdAt: -1 })
        .toArray();
      return docs.map(toResponseDto);
    }
    return [...this.memConnections.values()]
      .filter((c) => !projectId || c.projectId === projectId)
      .map(toResponseDto);
  }
}
