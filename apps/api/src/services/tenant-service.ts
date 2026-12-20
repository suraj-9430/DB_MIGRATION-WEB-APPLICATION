import { randomUUID } from 'node:crypto';
import type { ClientRole } from '@databridge/shared';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoAuditLogDoc,
  type MongoClientTenantDoc,
  type MongoMembershipDoc,
  type MongoProjectTenantDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

export type TenantErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'LAST_ADMIN_PROTECTION'
  | 'VERSION_CONFLICT';

export class TenantServiceError extends Error {
  readonly code: TenantErrorCode;
  readonly statusCode: number;

  constructor(code: TenantErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'TenantServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ClientSummary {
  readonly clientId: string;
  readonly name: string;
  readonly status: 'ACTIVE' | 'ARCHIVED' | 'DISABLED';
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectSummary {
  readonly projectId: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MembershipSummary {
  readonly clientId: string;
  readonly userId: string;
  readonly role: ClientRole;
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditEventSummary {
  readonly actorId: string;
  readonly clientId: string | null;
  readonly projectId: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly correlationId: string;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt: string;
}

export interface ListFilterOptions {
  readonly search?: string | undefined;
  readonly status?: string | undefined;
  readonly skip?: number | undefined;
  readonly limit?: number | undefined;
}

const VALID_ROLES = new Set<ClientRole>(['OWNER', 'ADMIN', 'ENGINEER', 'VIEWER']);

function toClientSummary(doc: MongoClientTenantDoc): ClientSummary {
  return {
    clientId: doc.clientId,
    name: doc.name,
    status: doc.status,
    version: doc.version ?? 1,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toProjectSummary(doc: MongoProjectTenantDoc): ProjectSummary {
  return {
    projectId: doc.projectId,
    clientId: doc.clientId,
    name: doc.name,
    description: doc.description,
    status: doc.status,
    version: doc.version ?? 1,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toMembershipSummary(doc: MongoMembershipDoc): MembershipSummary {
  return {
    clientId: doc.clientId,
    userId: doc.userId,
    role: doc.role,
    status: doc.status,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class TenantService {
  private readonly getDb: () => Db | null;
  private readonly memClients = new Map<string, MongoClientTenantDoc>();
  private readonly memProjects = new Map<string, MongoProjectTenantDoc>();
  private readonly memMemberships: MongoMembershipDoc[] = [];
  private readonly memAuditLogs: MongoAuditLogDoc[] = [];

  constructor(options?: { getDb?: () => Db | null }) {
    this.getDb = options?.getDb ?? getMongoDb;
  }

  async createClient(name: string, actorId: string, correlationId: string): Promise<ClientSummary> {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 100) {
      throw new TenantServiceError(
        'VALIDATION_ERROR',
        'Client name must be between 2 and 100 characters.',
        400,
      );
    }
    const now = new Date();
    const doc: MongoClientTenantDoc = {
      clientId: `cli_${randomUUID()}`,
      name: trimmed,
      status: 'ACTIVE',
      version: 1,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      const existing = await db
        .collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients)
        .findOne({ name: trimmed });
      if (existing) {
        throw new TenantServiceError('CONFLICT', `Client "${trimmed}" already exists.`, 409);
      }
      await db.collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients).insertOne(doc);
    } else {
      for (const existing of this.memClients.values()) {
        if (existing.name === trimmed) {
          throw new TenantServiceError('CONFLICT', `Client "${trimmed}" already exists.`, 409);
        }
      }
      this.memClients.set(doc.clientId, doc);
    }

    await this.recordAudit({
      actorId,
      clientId: doc.clientId,
      projectId: null,
      action: 'CLIENT_CREATED',
      resourceType: 'CLIENT',
      resourceId: doc.clientId,
      correlationId,
      metadata: { name: doc.name },
    });

    return toClientSummary(doc);
  }

  async listClients(
    scopedClientId?: string | null,
    options?: ListFilterOptions,
  ): Promise<readonly ClientSummary[]> {
    const search = options?.search?.trim().toLowerCase() || null;
    const status = options?.status?.trim().toUpperCase() || null;
    const skip = Math.max(0, options?.skip ?? 0);
    const limit = Math.max(1, Math.min(100, options?.limit ?? 50));

    const db = this.getDb();
    let docs: MongoClientTenantDoc[];
    if (db) {
      const filter: Record<string, unknown> = {};
      if (scopedClientId) filter['clientId'] = scopedClientId;
      if (status === 'ACTIVE' || status === 'ARCHIVED' || status === 'DISABLED') {
        filter['status'] = status;
      }
      docs = await db
        .collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients)
        .find(filter)
        .sort({ createdAt: -1 })
        .toArray();
    } else {
      docs = [...this.memClients.values()].filter(
        (c) =>
          (!scopedClientId || c.clientId === scopedClientId) && (!status || c.status === status),
      );
    }

    return docs
      .filter((c) => !search || c.name.toLowerCase().includes(search))
      .slice(skip, skip + limit)
      .map(toClientSummary);
  }

  async getClient(clientId: string, scopedClientId?: string | null): Promise<ClientSummary> {
    if (scopedClientId && scopedClientId !== clientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }
    const doc = await this.findClientDoc(clientId);
    if (!doc) {
      throw new TenantServiceError('NOT_FOUND', `Client "${clientId}" not found.`, 404);
    }
    return toClientSummary(doc);
  }

  async updateClient(
    clientId: string,
    patch: { name?: string | undefined; expectedVersion?: number | undefined },
    actorId: string,
    correlationId: string,
    scopedClientId?: string | null,
  ): Promise<ClientSummary> {
    if (scopedClientId && scopedClientId !== clientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }
    const existing = await this.findClientDoc(clientId);
    if (!existing) {
      throw new TenantServiceError('NOT_FOUND', `Client "${clientId}" not found.`, 404);
    }

    const currentVersion = existing.version ?? 1;
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== currentVersion) {
      throw new TenantServiceError(
        'VERSION_CONFLICT',
        'Client was modified by another request. Refresh and retry.',
        409,
      );
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    if (nextName.length < 2 || nextName.length > 100) {
      throw new TenantServiceError(
        'VALIDATION_ERROR',
        'Client name must be between 2 and 100 characters.',
        400,
      );
    }

    const now = new Date();
    const updated: MongoClientTenantDoc = {
      ...existing,
      name: nextName,
      version: currentVersion + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients)
        .updateOne(
          { clientId },
          { $set: { name: updated.name, version: updated.version, updatedAt: now } },
        );
    } else {
      this.memClients.set(clientId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId: null,
      action: 'CLIENT_UPDATED',
      resourceType: 'CLIENT',
      resourceId: clientId,
      correlationId,
      metadata: { name: updated.name, version: updated.version },
    });

    return toClientSummary(updated);
  }

  async archiveClient(
    clientId: string,
    actorId: string,
    correlationId: string,
    scopedClientId?: string | null,
  ): Promise<ClientSummary> {
    if (scopedClientId && scopedClientId !== clientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }
    const existing = await this.findClientDoc(clientId);
    if (!existing) {
      throw new TenantServiceError('NOT_FOUND', `Client "${clientId}" not found.`, 404);
    }

    const now = new Date();
    const updated: MongoClientTenantDoc = {
      ...existing,
      status: 'ARCHIVED',
      version: (existing.version ?? 1) + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients)
        .updateOne(
          { clientId },
          { $set: { status: 'ARCHIVED', version: updated.version, updatedAt: now } },
        );
    } else {
      this.memClients.set(clientId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId: null,
      action: 'CLIENT_ARCHIVED',
      resourceType: 'CLIENT',
      resourceId: clientId,
      correlationId,
      metadata: { note: 'Soft archive only; historical projects and audit logs retained.' },
    });

    return toClientSummary(updated);
  }

  async addMembership(
    clientId: string,
    userId: string,
    role: ClientRole,
    actorId: string,
    correlationId: string,
  ): Promise<MembershipSummary> {
    const trimmedClient = clientId.trim();
    const trimmedUser = userId.trim();
    if (!trimmedClient || !trimmedUser || !VALID_ROLES.has(role)) {
      throw new TenantServiceError(
        'VALIDATION_ERROR',
        'clientId, userId, and a valid role (OWNER, ADMIN, ENGINEER, VIEWER) are required.',
        400,
      );
    }

    const existing = await this.findMembershipDoc(trimmedClient, trimmedUser);
    if (existing && existing.status === 'ACTIVE') {
      throw new TenantServiceError(
        'CONFLICT',
        `User "${trimmedUser}" is already an active member of this client.`,
        409,
      );
    }

    const now = new Date();
    const doc: MongoMembershipDoc = {
      clientId: trimmedClient,
      userId: trimmedUser,
      role,
      status: 'ACTIVE',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships).updateOne(
        { clientId: doc.clientId, userId: doc.userId },
        {
          $set: { role: doc.role, status: 'ACTIVE', updatedAt: now },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
    } else {
      const idx = this.memMemberships.findIndex(
        (m) => m.clientId === doc.clientId && m.userId === doc.userId,
      );
      if (idx >= 0) {
        this.memMemberships[idx] = doc;
      } else {
        this.memMemberships.push(doc);
      }
    }

    await this.recordAudit({
      actorId,
      clientId: doc.clientId,
      projectId: null,
      action: 'MEMBERSHIP_CREATED',
      resourceType: 'MEMBERSHIP',
      resourceId: `${doc.clientId}:${doc.userId}`,
      correlationId,
      metadata: { role: doc.role, targetUserId: doc.userId },
    });

    return toMembershipSummary(doc);
  }

  async updateMembershipRole(
    clientId: string,
    userId: string,
    newRole: ClientRole,
    actorId: string,
    correlationId: string,
  ): Promise<MembershipSummary> {
    if (!VALID_ROLES.has(newRole)) {
      throw new TenantServiceError('VALIDATION_ERROR', 'Invalid membership role.', 400);
    }
    const existing = await this.findMembershipDoc(clientId, userId);
    if (!existing || existing.status !== 'ACTIVE') {
      throw new TenantServiceError(
        'NOT_FOUND',
        `Active membership for user "${userId}" not found.`,
        404,
      );
    }

    // Last-active-OWNER safeguard: cannot demote the sole remaining OWNER.
    if (existing.role === 'OWNER' && newRole !== 'OWNER') {
      const activeOwners = await this.countActiveOwners(clientId);
      if (activeOwners <= 1) {
        throw new TenantServiceError(
          'LAST_ADMIN_PROTECTION',
          'Cannot demote the last active OWNER of this client.',
          409,
        );
      }
    }

    const now = new Date();
    const updated: MongoMembershipDoc = { ...existing, role: newRole, updatedAt: now };
    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .updateOne({ clientId, userId }, { $set: { role: newRole, updatedAt: now } });
    } else {
      const idx = this.memMemberships.findIndex(
        (m) => m.clientId === clientId && m.userId === userId,
      );
      if (idx >= 0) this.memMemberships[idx] = updated;
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId: null,
      action: 'MEMBERSHIP_ROLE_CHANGED',
      resourceType: 'MEMBERSHIP',
      resourceId: `${clientId}:${userId}`,
      correlationId,
      metadata: { previousRole: existing.role, newRole, targetUserId: userId },
    });

    return toMembershipSummary(updated);
  }

  async listMemberships(clientId: string): Promise<readonly MembershipSummary[]> {
    const db = this.getDb();
    if (db) {
      const docs = await db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .find({ clientId })
        .toArray();
      return docs.map(toMembershipSummary);
    }
    return this.memMemberships.filter((m) => m.clientId === clientId).map(toMembershipSummary);
  }

  async revokeMembership(
    clientId: string,
    userId: string,
    actorId: string,
    correlationId: string,
  ): Promise<void> {
    const existing = await this.findMembershipDoc(clientId, userId);
    if (!existing) {
      return;
    }

    // Last-active-OWNER safeguard: cannot deactivate the sole remaining OWNER.
    if (existing.status === 'ACTIVE' && existing.role === 'OWNER') {
      const activeOwners = await this.countActiveOwners(clientId);
      if (activeOwners <= 1) {
        throw new TenantServiceError(
          'LAST_ADMIN_PROTECTION',
          'Cannot remove or deactivate the last active OWNER of this client.',
          409,
        );
      }
    }

    const now = new Date();
    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .updateOne({ clientId, userId }, { $set: { status: 'REVOKED', updatedAt: now } });
    } else {
      const idx = this.memMemberships.findIndex(
        (m) => m.clientId === clientId && m.userId === userId,
      );
      if (idx >= 0) {
        this.memMemberships[idx] = { ...existing, status: 'REVOKED', updatedAt: now };
      }
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId: null,
      action: 'MEMBERSHIP_DEACTIVATED',
      resourceType: 'MEMBERSHIP',
      resourceId: `${clientId}:${userId}`,
      correlationId,
      metadata: { targetUserId: userId },
    });
  }

  async createProject(
    input: { clientId: string; name: string; description?: string },
    actorId: string,
    correlationId: string,
  ): Promise<ProjectSummary> {
    const clientId = input.clientId.trim();
    const name = input.name.trim();
    if (!clientId || name.length < 2 || name.length > 100) {
      throw new TenantServiceError(
        'VALIDATION_ERROR',
        'clientId and project name (2–100 chars) are required.',
        400,
      );
    }

    const now = new Date();
    const doc: MongoProjectTenantDoc = {
      projectId: `prj_${randomUUID()}`,
      clientId,
      name,
      description: input.description?.trim() ?? '',
      status: 'ACTIVE',
      version: 1,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      const existing = await db
        .collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects)
        .findOne({ clientId, name });
      if (existing) {
        throw new TenantServiceError(
          'CONFLICT',
          `Project "${name}" already exists for this client.`,
          409,
        );
      }
      await db.collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects).insertOne(doc);
    } else {
      for (const existing of this.memProjects.values()) {
        if (existing.clientId === clientId && existing.name === name) {
          throw new TenantServiceError(
            'CONFLICT',
            `Project "${name}" already exists for this client.`,
            409,
          );
        }
      }
      this.memProjects.set(doc.projectId, doc);
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId: doc.projectId,
      action: 'PROJECT_CREATED',
      resourceType: 'PROJECT',
      resourceId: doc.projectId,
      correlationId,
      metadata: { name: doc.name },
    });

    return toProjectSummary(doc);
  }

  async listProjects(
    clientId?: string | null,
    options?: ListFilterOptions,
  ): Promise<readonly ProjectSummary[]> {
    const search = options?.search?.trim().toLowerCase() || null;
    const status = options?.status?.trim().toUpperCase() || null;
    const skip = Math.max(0, options?.skip ?? 0);
    const limit = Math.max(1, Math.min(100, options?.limit ?? 50));

    const db = this.getDb();
    let docs: MongoProjectTenantDoc[];
    if (db) {
      const filter: Record<string, unknown> = {};
      if (clientId) filter['clientId'] = clientId;
      if (status === 'ACTIVE' || status === 'ARCHIVED') filter['status'] = status;
      docs = await db
        .collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects)
        .find(filter)
        .sort({ createdAt: -1 })
        .toArray();
    } else {
      docs = [...this.memProjects.values()].filter(
        (p) => (!clientId || p.clientId === clientId) && (!status || p.status === status),
      );
    }

    return docs
      .filter(
        (p) =>
          !search ||
          p.name.toLowerCase().includes(search) ||
          p.description.toLowerCase().includes(search),
      )
      .slice(skip, skip + limit)
      .map(toProjectSummary);
  }

  async getProject(projectId: string, scopedClientId?: string | null): Promise<ProjectSummary> {
    const doc = await this.findProjectDoc(projectId);
    if (!doc) {
      throw new TenantServiceError('NOT_FOUND', `Project "${projectId}" not found.`, 404);
    }
    if (scopedClientId && doc.clientId !== scopedClientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }
    return toProjectSummary(doc);
  }

  async updateProject(
    projectId: string,
    patch: {
      name?: string | undefined;
      description?: string | undefined;
      expectedVersion?: number | undefined;
    },
    actorId: string,
    correlationId: string,
    scopedClientId?: string | null,
  ): Promise<ProjectSummary> {
    const existing = await this.findProjectDoc(projectId);
    if (!existing) {
      throw new TenantServiceError('NOT_FOUND', `Project "${projectId}" not found.`, 404);
    }
    if (scopedClientId && existing.clientId !== scopedClientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }

    const currentVersion = existing.version ?? 1;
    if (patch.expectedVersion !== undefined && patch.expectedVersion !== currentVersion) {
      throw new TenantServiceError(
        'VERSION_CONFLICT',
        'Project was modified by another request. Refresh and retry.',
        409,
      );
    }

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextDescription =
      patch.description !== undefined ? patch.description.trim() : existing.description;
    if (nextName.length < 2 || nextName.length > 100) {
      throw new TenantServiceError(
        'VALIDATION_ERROR',
        'Project name must be between 2 and 100 characters.',
        400,
      );
    }

    const now = new Date();
    const updated: MongoProjectTenantDoc = {
      ...existing,
      name: nextName,
      description: nextDescription,
      version: currentVersion + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects).updateOne(
        { projectId },
        {
          $set: {
            name: updated.name,
            description: updated.description,
            version: updated.version,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memProjects.set(projectId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId: existing.clientId,
      projectId,
      action: 'PROJECT_UPDATED',
      resourceType: 'PROJECT',
      resourceId: projectId,
      correlationId,
      metadata: { name: updated.name, version: updated.version },
    });

    return toProjectSummary(updated);
  }

  async archiveProject(
    projectId: string,
    actorId: string,
    correlationId: string,
    scopedClientId?: string | null,
  ): Promise<ProjectSummary> {
    const existing = await this.findProjectDoc(projectId);
    if (!existing) {
      throw new TenantServiceError('NOT_FOUND', `Project "${projectId}" not found.`, 404);
    }
    if (scopedClientId && existing.clientId !== scopedClientId) {
      throw new TenantServiceError('FORBIDDEN', 'Cross-tenant access denied.', 403);
    }

    const now = new Date();
    const updated: MongoProjectTenantDoc = {
      ...existing,
      status: 'ARCHIVED',
      version: (existing.version ?? 1) + 1,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects)
        .updateOne(
          { projectId },
          { $set: { status: 'ARCHIVED', version: updated.version, updatedAt: now } },
        );
    } else {
      this.memProjects.set(projectId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId: existing.clientId,
      projectId,
      action: 'PROJECT_ARCHIVED',
      resourceType: 'PROJECT',
      resourceId: projectId,
      correlationId,
      metadata: { note: 'Soft archive only; historical plans and executions retained.' },
    });

    return toProjectSummary(updated);
  }

  async listAuditLogs(input: {
    clientId?: string | null;
    action?: string | null;
    limit?: number;
  }): Promise<readonly AuditEventSummary[]> {
    const limit = Math.max(1, Math.min(200, input.limit ?? 50));
    const db = this.getDb();
    if (db) {
      const filter: Record<string, unknown> = {};
      if (input.clientId) filter['clientId'] = input.clientId;
      if (input.action) filter['action'] = input.action;
      const docs = await db
        .collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs)
        .find(filter)
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
      return docs.map((d) => ({
        actorId: d.actorId,
        clientId: d.clientId,
        projectId: d.projectId,
        action: d.action,
        resourceType: d.resourceType,
        resourceId: d.resourceId,
        correlationId: d.correlationId,
        ...(d.metadata ? { metadata: d.metadata } : {}),
        createdAt: d.createdAt.toISOString(),
      }));
    }

    return this.memAuditLogs
      .filter((d) => !input.clientId || d.clientId === input.clientId)
      .filter((d) => !input.action || d.action === input.action)
      .slice(-limit)
      .reverse()
      .map((d) => ({
        actorId: d.actorId,
        clientId: d.clientId,
        projectId: d.projectId,
        action: d.action,
        resourceType: d.resourceType,
        resourceId: d.resourceId,
        correlationId: d.correlationId,
        ...(d.metadata ? { metadata: d.metadata } : {}),
        createdAt: d.createdAt.toISOString(),
      }));
  }

  private async findClientDoc(clientId: string): Promise<MongoClientTenantDoc | null> {
    const db = this.getDb();
    if (db) {
      return db.collection<MongoClientTenantDoc>(MONGO_COLLECTIONS.clients).findOne({ clientId });
    }
    return this.memClients.get(clientId) ?? null;
  }

  private async findProjectDoc(projectId: string): Promise<MongoProjectTenantDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoProjectTenantDoc>(MONGO_COLLECTIONS.projects)
        .findOne({ projectId });
    }
    return this.memProjects.get(projectId) ?? null;
  }

  private async findMembershipDoc(
    clientId: string,
    userId: string,
  ): Promise<MongoMembershipDoc | null> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .findOne({ clientId, userId });
    }
    return this.memMemberships.find((m) => m.clientId === clientId && m.userId === userId) ?? null;
  }

  private async countActiveOwners(clientId: string): Promise<number> {
    const db = this.getDb();
    if (db) {
      return db
        .collection<MongoMembershipDoc>(MONGO_COLLECTIONS.memberships)
        .countDocuments({ clientId, role: 'OWNER', status: 'ACTIVE' });
    }
    return this.memMemberships.filter(
      (m) => m.clientId === clientId && m.role === 'OWNER' && m.status === 'ACTIVE',
    ).length;
  }

  private async recordAudit(entry: Omit<MongoAuditLogDoc, '_id' | 'createdAt'>): Promise<void> {
    const doc: MongoAuditLogDoc = { ...entry, createdAt: new Date() };
    const db = this.getDb();
    if (db) {
      await db.collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs).insertOne(doc);
    } else {
      this.memAuditLogs.push(doc);
    }
  }
}
