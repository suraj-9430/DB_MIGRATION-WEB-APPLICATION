import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  ALLOWED_AGENT_CAPABILITIES,
  ALLOWED_AGENT_ROLES,
  checkAgentVersionCompatibility,
  type AgentCapability,
  type AgentHeartbeatRequest,
  type AgentIdentitySummary,
  type AgentRole,
  type CreateEnrollmentTokenRequest,
  type CreateEnrollmentTokenResponse,
  type EnrollAgentRequest,
  type EnrollAgentResponse,
  type RotateAgentCredentialResponse,
} from '@databridge/shared';
import type { Db } from 'mongodb';
import {
  MONGO_COLLECTIONS,
  type MongoAgentEnrollmentTokenDoc,
  type MongoAgentIdentityDoc,
  type MongoAuditLogDoc,
} from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

export type AgentRegistryErrorCode =
  | 'VALIDATION_ERROR'
  | 'ENROLLMENT_TOKEN_INVALID'
  | 'ENROLLMENT_TOKEN_EXPIRED'
  | 'ENROLLMENT_TOKEN_REUSED'
  | 'ENROLLMENT_CROSS_PROJECT'
  | 'AGENT_VERSION_INCOMPATIBLE'
  | 'AGENT_CAPABILITY_DENIED'
  | 'AGENT_NAME_EXISTS'
  | 'AGENT_NOT_FOUND'
  | 'AGENT_UNAUTHORIZED'
  | 'AGENT_CROSS_PROJECT'
  | 'AGENT_REVOKED';

export class AgentRegistryError extends Error {
  readonly code: AgentRegistryErrorCode;
  readonly statusCode: number;

  constructor(code: AgentRegistryErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'AgentRegistryError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const DEFAULT_TTL_MINUTES = 15;
const MIN_TTL_MINUTES = 1;
const MAX_TTL_MINUTES = 60;
const HEARTBEAT_OFFLINE_THRESHOLD_MS = 60_000;

function hashSecret(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generateOpaqueSecret(prefix: string): string {
  return `${prefix}_${randomBytes(24).toString('base64url')}`;
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isValidRole(value: unknown): value is AgentRole {
  return typeof value === 'string' && (ALLOWED_AGENT_ROLES as readonly string[]).includes(value);
}

function sanitizeCapabilities(input: readonly unknown[] | undefined): AgentCapability[] {
  if (!input || input.length === 0) return [];
  const allowed = new Set<string>(ALLOWED_AGENT_CAPABILITIES);
  const unique = new Set<AgentCapability>();
  for (const cap of input) {
    if (typeof cap === 'string' && allowed.has(cap)) {
      unique.add(cap as AgentCapability);
    }
  }
  return [...unique];
}

function defaultCapabilitiesForRole(role: AgentRole): AgentCapability[] {
  if (role === 'SOURCE') return ['TEST_CONNECTION', 'DISCOVER_SCHEMA'];
  if (role === 'TARGET') return ['TEST_CONNECTION'];
  return ['TEST_CONNECTION', 'DISCOVER_SCHEMA', 'EXECUTE_MIGRATION'];
}

function toSummary(doc: MongoAgentIdentityDoc, nowMs: number = Date.now()): AgentIdentitySummary {
  const status =
    doc.status === 'REVOKED'
      ? 'REVOKED'
      : doc.status === 'DISABLED'
        ? 'DISABLED'
        : doc.lastSeenAt && nowMs - doc.lastSeenAt.getTime() <= HEARTBEAT_OFFLINE_THRESHOLD_MS
          ? 'ONLINE'
          : 'OFFLINE';

  return {
    agentId: doc.agentId,
    clientId: doc.clientId,
    projectId: doc.projectId,
    name: doc.name,
    role: doc.role,
    capabilities: [...doc.capabilities],
    version: doc.version,
    versionCompatible: doc.versionCompatible,
    status,
    health: doc.health,
    lastSeenAt: doc.lastSeenAt ? doc.lastSeenAt.toISOString() : null,
    enrolledAt: doc.enrolledAt.toISOString(),
    credentialVersion: doc.credentialVersion,
    credentialRotatedAt: doc.credentialRotatedAt ? doc.credentialRotatedAt.toISOString() : null,
    revokedAt: doc.revokedAt ? doc.revokedAt.toISOString() : null,
    revokedReason: doc.revokedReason,
  };
}

export interface AgentRegistryOptions {
  readonly getDb?: () => Db | null;
  readonly now?: () => Date;
}

/**
 * MongoDB-backed (with in-memory fallback for unit tests / no-DB dev)
 * agent identity, single-use enrollment, heartbeat, rotation and revocation service.
 *
 * Security invariants:
 * - Raw enrollment tokens and raw agent secrets are NEVER persisted or logged.
 * - Single-use enrollment tokens are consumed atomically (rejecting replay/expiry/cross-project).
 * - Revoked agents cannot authenticate, send heartbeats, or rotate credentials.
 */
export class AgentRegistryService {
  private readonly getDb: () => Db | null;
  private readonly now: () => Date;

  // In-memory fallback used only when MongoDB is not connected (e.g. unit tests).
  private readonly memTokensByHash = new Map<string, MongoAgentEnrollmentTokenDoc>();
  private readonly memAgentsById = new Map<string, MongoAgentIdentityDoc>();
  private readonly memAuditLogs: MongoAuditLogDoc[] = [];

  constructor(options?: AgentRegistryOptions) {
    this.getDb = options?.getDb ?? getMongoDb;
    this.now = options?.now ?? (() => new Date());
  }

  async createEnrollmentToken(
    request: CreateEnrollmentTokenRequest,
    actorId: string,
    correlationId: string,
  ): Promise<CreateEnrollmentTokenResponse> {
    const clientId = request.clientId?.trim();
    const projectId = request.projectId?.trim();
    if (!clientId || !projectId) {
      throw new AgentRegistryError('VALIDATION_ERROR', 'clientId and projectId are required.', 400);
    }
    if (!isValidRole(request.role)) {
      throw new AgentRegistryError(
        'VALIDATION_ERROR',
        'role must be one of SOURCE, TARGET, or BOTH.',
        400,
      );
    }

    const ttlMinutes = Math.max(
      MIN_TTL_MINUTES,
      Math.min(MAX_TTL_MINUTES, Math.trunc(request.ttlMinutes ?? DEFAULT_TTL_MINUTES)),
    );
    const allowedCapabilities =
      request.allowedCapabilities && request.allowedCapabilities.length > 0
        ? sanitizeCapabilities(request.allowedCapabilities)
        : defaultCapabilitiesForRole(request.role);
    if (allowedCapabilities.length === 0) {
      throw new AgentRegistryError(
        'VALIDATION_ERROR',
        'At least one valid allowed capability is required.',
        400,
      );
    }

    const now = this.now();
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
    const tokenId = randomUUID();
    const rawToken = generateOpaqueSecret('dbenr');
    const doc: MongoAgentEnrollmentTokenDoc = {
      tokenId,
      tokenHash: hashSecret(rawToken),
      clientId,
      projectId,
      role: request.role,
      allowedCapabilities,
      label: request.label?.trim() || null,
      expiresAt,
      usedAt: null,
      usedByAgentId: null,
      createdBy: actorId,
      createdAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db
        .collection<MongoAgentEnrollmentTokenDoc>(MONGO_COLLECTIONS.agentEnrollmentTokens)
        .insertOne(doc);
    } else {
      this.memTokensByHash.set(doc.tokenHash, doc);
    }

    await this.recordAudit({
      actorId,
      clientId,
      projectId,
      action: 'AGENT_ENROLLMENT_TOKEN_CREATED',
      resourceType: 'AGENT_ENROLLMENT_TOKEN',
      resourceId: tokenId,
      correlationId,
      metadata: {
        role: doc.role,
        allowedCapabilities: doc.allowedCapabilities,
        expiresAt: expiresAt.toISOString(),
      },
    });

    return {
      tokenId,
      enrollmentToken: rawToken,
      clientId,
      projectId,
      role: doc.role,
      allowedCapabilities: doc.allowedCapabilities,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async enrollAgent(
    request: EnrollAgentRequest,
    correlationId: string,
  ): Promise<EnrollAgentResponse> {
    const rawToken = request.enrollmentToken?.trim();
    const projectId = request.projectId?.trim();
    const name = request.name?.trim();
    const version = request.version?.trim();

    if (!rawToken || !projectId || !name || !version) {
      throw new AgentRegistryError(
        'VALIDATION_ERROR',
        'enrollmentToken, projectId, name, and version are required.',
        400,
      );
    }

    const compat = checkAgentVersionCompatibility(version);
    if (!compat.compatible) {
      await this.recordAudit({
        actorId: 'enrollment',
        clientId: null,
        projectId,
        action: 'AGENT_ENROLLMENT_REJECTED',
        resourceType: 'AGENT',
        resourceId: name,
        correlationId,
        metadata: { reason: 'AGENT_VERSION_INCOMPATIBLE', version },
      });
      throw new AgentRegistryError(
        'AGENT_VERSION_INCOMPATIBLE',
        compat.reason ?? 'Agent version is incompatible with control plane.',
        422,
      );
    }

    const tokenHash = hashSecret(rawToken);
    const now = this.now();
    const tokenDoc = await this.consumeEnrollmentToken(tokenHash, projectId, now, correlationId);

    const requestedCapabilities = sanitizeCapabilities(request.capabilities);
    const allowedSet = new Set<AgentCapability>(tokenDoc.allowedCapabilities);
    const unauthorizedCap = requestedCapabilities.find((c) => !allowedSet.has(c));
    if (unauthorizedCap) {
      await this.recordAudit({
        actorId: 'enrollment',
        clientId: tokenDoc.clientId,
        projectId: tokenDoc.projectId,
        action: 'AGENT_ENROLLMENT_REJECTED',
        resourceType: 'AGENT_ENROLLMENT_TOKEN',
        resourceId: tokenDoc.tokenId,
        correlationId,
        metadata: { reason: 'AGENT_CAPABILITY_DENIED', capability: unauthorizedCap },
      });
      throw new AgentRegistryError(
        'AGENT_CAPABILITY_DENIED',
        `Capability "${unauthorizedCap}" is not permitted by this enrollment token.`,
        403,
      );
    }

    const capabilities =
      requestedCapabilities.length > 0 ? requestedCapabilities : [...tokenDoc.allowedCapabilities];

    const agentId = `agt_${randomUUID()}`;
    const rawSecret = generateOpaqueSecret('dbsec');
    const agentDoc: MongoAgentIdentityDoc = {
      agentId,
      clientId: tokenDoc.clientId,
      projectId: tokenDoc.projectId,
      name,
      role: tokenDoc.role,
      capabilities,
      version: compat.agentVersion,
      versionCompatible: true,
      status: 'ONLINE',
      health: 'HEALTHY',
      secretHash: hashSecret(rawSecret),
      credentialVersion: 1,
      credentialRotatedAt: null,
      lastSeenAt: now,
      enrolledAt: now,
      revokedAt: null,
      revokedReason: null,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      const existingByName = await db
        .collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents)
        .findOne({ projectId: agentDoc.projectId, name: agentDoc.name });
      if (existingByName) {
        throw new AgentRegistryError(
          'AGENT_NAME_EXISTS',
          `An agent named "${name}" already exists in project "${projectId}".`,
          409,
        );
      }
      await db.collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents).insertOne(agentDoc);
      await db
        .collection<MongoAgentEnrollmentTokenDoc>(MONGO_COLLECTIONS.agentEnrollmentTokens)
        .updateOne({ tokenId: tokenDoc.tokenId }, { $set: { usedByAgentId: agentId } });
    } else {
      for (const existing of this.memAgentsById.values()) {
        if (existing.projectId === agentDoc.projectId && existing.name === agentDoc.name) {
          throw new AgentRegistryError(
            'AGENT_NAME_EXISTS',
            `An agent named "${name}" already exists in project "${projectId}".`,
            409,
          );
        }
      }
      this.memAgentsById.set(agentId, agentDoc);
      this.memTokensByHash.set(tokenHash, { ...tokenDoc, usedAt: now, usedByAgentId: agentId });
    }

    await this.recordAudit({
      actorId: agentId,
      clientId: agentDoc.clientId,
      projectId: agentDoc.projectId,
      action: 'AGENT_ENROLLED',
      resourceType: 'AGENT',
      resourceId: agentId,
      correlationId,
      metadata: {
        role: agentDoc.role,
        capabilities: agentDoc.capabilities,
        version: agentDoc.version,
        tokenId: tokenDoc.tokenId,
      },
    });

    return {
      agentId,
      agentSecret: rawSecret,
      clientId: agentDoc.clientId,
      projectId: agentDoc.projectId,
      name: agentDoc.name,
      role: agentDoc.role,
      capabilities: agentDoc.capabilities,
      version: agentDoc.version,
      status: 'ONLINE',
      enrolledAt: agentDoc.enrolledAt.toISOString(),
      credentialVersion: agentDoc.credentialVersion,
    };
  }

  async authenticateAgent(
    agentId: string,
    rawSecret: string,
    expectedProjectId?: string,
  ): Promise<MongoAgentIdentityDoc> {
    const doc = await this.findAgentDoc(agentId);
    if (!doc) {
      throw new AgentRegistryError('AGENT_UNAUTHORIZED', 'Invalid agent credentials.', 401);
    }
    if (doc.status === 'REVOKED') {
      throw new AgentRegistryError(
        'AGENT_REVOKED',
        `Agent "${agentId}" has been revoked and cannot authenticate.`,
        403,
      );
    }
    if (!safeEqualHex(hashSecret(rawSecret), doc.secretHash)) {
      throw new AgentRegistryError('AGENT_UNAUTHORIZED', 'Invalid agent credentials.', 401);
    }
    if (expectedProjectId && doc.projectId !== expectedProjectId) {
      throw new AgentRegistryError(
        'AGENT_CROSS_PROJECT',
        `Agent "${agentId}" is not authorized for project "${expectedProjectId}".`,
        403,
      );
    }
    return doc;
  }

  async recordHeartbeat(
    agentId: string,
    rawSecret: string,
    payload: AgentHeartbeatRequest,
    correlationId: string,
  ): Promise<AgentIdentitySummary> {
    const doc = await this.authenticateAgent(agentId, rawSecret, payload.projectId?.trim());
    const version = payload.version?.trim() || doc.version;
    const compat = checkAgentVersionCompatibility(version);
    const capabilities =
      payload.capabilities && payload.capabilities.length > 0
        ? sanitizeCapabilities(payload.capabilities)
        : [...doc.capabilities];
    const health =
      payload.health === 'DEGRADED' || payload.health === 'UNHEALTHY' ? payload.health : 'HEALTHY';
    const now = this.now();

    const updated: MongoAgentIdentityDoc = {
      ...doc,
      version: compat.agentVersion,
      versionCompatible: compat.compatible,
      capabilities,
      health,
      status: 'ONLINE',
      lastSeenAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents).updateOne(
        { agentId },
        {
          $set: {
            version: updated.version,
            versionCompatible: updated.versionCompatible,
            capabilities: updated.capabilities,
            health: updated.health,
            status: updated.status,
            lastSeenAt: updated.lastSeenAt,
            updatedAt: updated.updatedAt,
          },
        },
      );
    } else {
      this.memAgentsById.set(agentId, updated);
    }

    if (!compat.compatible) {
      await this.recordAudit({
        actorId: agentId,
        clientId: doc.clientId,
        projectId: doc.projectId,
        action: 'AGENT_VERSION_MISMATCH',
        resourceType: 'AGENT',
        resourceId: agentId,
        correlationId,
        metadata: { version: updated.version, reason: compat.reason ?? 'incompatible' },
      });
    }

    return toSummary(updated, now.getTime());
  }

  async listAgents(projectId?: string): Promise<readonly AgentIdentitySummary[]> {
    const nowMs = this.now().getTime();
    const filterProject = projectId?.trim() || null;
    const db = this.getDb();
    if (db) {
      const docs = await db
        .collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents)
        .find(filterProject ? { projectId: filterProject } : {})
        .sort({ enrolledAt: -1 })
        .toArray();
      return docs.map((d) => toSummary(d, nowMs));
    }
    const docs = [...this.memAgentsById.values()].filter(
      (d) => !filterProject || d.projectId === filterProject,
    );
    return docs.map((d) => toSummary(d, nowMs));
  }

  async getAgent(agentId: string): Promise<AgentIdentitySummary | null> {
    const doc = await this.findAgentDoc(agentId);
    return doc ? toSummary(doc, this.now().getTime()) : null;
  }

  async rotateCredential(
    agentId: string,
    actorId: string,
    correlationId: string,
  ): Promise<RotateAgentCredentialResponse> {
    const doc = await this.findAgentDoc(agentId);
    if (!doc) {
      throw new AgentRegistryError('AGENT_NOT_FOUND', `Agent "${agentId}" not found.`, 404);
    }
    if (doc.status === 'REVOKED') {
      throw new AgentRegistryError(
        'AGENT_REVOKED',
        `Cannot rotate credentials for revoked agent "${agentId}".`,
        403,
      );
    }

    const now = this.now();
    const newSecret = generateOpaqueSecret('dbsec');
    const nextVersion = doc.credentialVersion + 1;
    const updated: MongoAgentIdentityDoc = {
      ...doc,
      secretHash: hashSecret(newSecret),
      credentialVersion: nextVersion,
      credentialRotatedAt: now,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents).updateOne(
        { agentId },
        {
          $set: {
            secretHash: updated.secretHash,
            credentialVersion: nextVersion,
            credentialRotatedAt: now,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memAgentsById.set(agentId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId: doc.clientId,
      projectId: doc.projectId,
      action: 'AGENT_CREDENTIAL_ROTATED',
      resourceType: 'AGENT',
      resourceId: agentId,
      correlationId,
      metadata: { credentialVersion: nextVersion },
    });

    return {
      agentId,
      agentSecret: newSecret,
      credentialVersion: nextVersion,
      credentialRotatedAt: now.toISOString(),
    };
  }

  async revokeAgent(
    agentId: string,
    reason: string | undefined,
    actorId: string,
    correlationId: string,
  ): Promise<AgentIdentitySummary> {
    const doc = await this.findAgentDoc(agentId);
    if (!doc) {
      throw new AgentRegistryError('AGENT_NOT_FOUND', `Agent "${agentId}" not found.`, 404);
    }

    const now = this.now();
    const revokedReason = reason?.trim() || 'Revoked by administrator';
    const updated: MongoAgentIdentityDoc = {
      ...doc,
      status: 'REVOKED',
      revokedAt: doc.revokedAt ?? now,
      revokedReason: doc.revokedReason ?? revokedReason,
      updatedAt: now,
    };

    const db = this.getDb();
    if (db) {
      await db.collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents).updateOne(
        { agentId },
        {
          $set: {
            status: 'REVOKED',
            revokedAt: updated.revokedAt,
            revokedReason: updated.revokedReason,
            updatedAt: now,
          },
        },
      );
    } else {
      this.memAgentsById.set(agentId, updated);
    }

    await this.recordAudit({
      actorId,
      clientId: doc.clientId,
      projectId: doc.projectId,
      action: 'AGENT_REVOKED',
      resourceType: 'AGENT',
      resourceId: agentId,
      correlationId,
      metadata: { reason: updated.revokedReason },
    });

    return toSummary(updated, now.getTime());
  }

  getInMemoryAuditLogs(): readonly MongoAuditLogDoc[] {
    return [...this.memAuditLogs];
  }

  private async consumeEnrollmentToken(
    tokenHash: string,
    projectId: string,
    now: Date,
    correlationId: string,
  ): Promise<MongoAgentEnrollmentTokenDoc> {
    const db = this.getDb();
    if (db) {
      const col = db.collection<MongoAgentEnrollmentTokenDoc>(
        MONGO_COLLECTIONS.agentEnrollmentTokens,
      );
      const consumed = await col.findOneAndUpdate(
        { tokenHash, projectId, usedAt: null, expiresAt: { $gt: now } },
        { $set: { usedAt: now } },
        { returnDocument: 'after' },
      );
      if (consumed) {
        return consumed;
      }

      const existing = await col.findOne({ tokenHash });
      return this.throwEnrollmentRejection(existing, projectId, now, correlationId);
    }

    const existing = this.memTokensByHash.get(tokenHash) ?? null;
    if (
      !existing ||
      existing.projectId !== projectId ||
      existing.usedAt ||
      existing.expiresAt <= now
    ) {
      return this.throwEnrollmentRejection(existing, projectId, now, correlationId);
    }

    const consumed: MongoAgentEnrollmentTokenDoc = { ...existing, usedAt: now };
    this.memTokensByHash.set(tokenHash, consumed);
    return consumed;
  }

  private async throwEnrollmentRejection(
    existing: MongoAgentEnrollmentTokenDoc | null,
    projectId: string,
    now: Date,
    correlationId: string,
  ): Promise<never> {
    let code: AgentRegistryErrorCode = 'ENROLLMENT_TOKEN_INVALID';
    let message = 'Invalid enrollment token.';
    let statusCode = 401;

    if (existing) {
      if (existing.projectId !== projectId) {
        code = 'ENROLLMENT_CROSS_PROJECT';
        message = 'Enrollment token is not scoped for the requested project.';
        statusCode = 403;
      } else if (existing.usedAt) {
        code = 'ENROLLMENT_TOKEN_REUSED';
        message = 'Enrollment token has already been used.';
        statusCode = 409;
      } else if (existing.expiresAt <= now) {
        code = 'ENROLLMENT_TOKEN_EXPIRED';
        message = 'Enrollment token has expired.';
        statusCode = 410;
      }
    }

    await this.recordAudit({
      actorId: 'enrollment',
      clientId: existing?.clientId ?? null,
      projectId,
      action: 'AGENT_ENROLLMENT_REJECTED',
      resourceType: 'AGENT_ENROLLMENT_TOKEN',
      resourceId: existing?.tokenId ?? 'unknown',
      correlationId,
      metadata: { reason: code },
    });

    throw new AgentRegistryError(code, message, statusCode);
  }

  private async findAgentDoc(agentId: string): Promise<MongoAgentIdentityDoc | null> {
    const db = this.getDb();
    if (db) {
      return db.collection<MongoAgentIdentityDoc>(MONGO_COLLECTIONS.agents).findOne({ agentId });
    }
    return this.memAgentsById.get(agentId) ?? null;
  }

  private async recordAudit(entry: Omit<MongoAuditLogDoc, '_id' | 'createdAt'>): Promise<void> {
    const doc: MongoAuditLogDoc = {
      ...entry,
      createdAt: this.now(),
    };
    const db = this.getDb();
    if (db) {
      await db.collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs).insertOne(doc);
    } else {
      this.memAuditLogs.push(doc);
    }
  }
}
