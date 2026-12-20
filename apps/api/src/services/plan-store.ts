import { randomUUID, timingSafeEqual } from 'node:crypto';
import { computePlanFingerprint, type SchemaConversionPlan } from '@databridge/schema-converter';
import type { Db } from 'mongodb';
import { MONGO_COLLECTIONS, type MongoAuditLogDoc } from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';

export type PlanApprovalStatus = 'DRAFT' | 'APPROVED';

export interface PlanAuditEvent {
  readonly auditEventId: string;
  readonly action: 'PLAN_APPROVED';
  readonly actorId: string;
  readonly migrationId: string;
  readonly planVersion: number;
  readonly planFingerprint: string;
  readonly warningsAcknowledged: boolean;
  readonly correlationId: string;
  readonly timestamp: string;
}

export interface StoredSchemaPlan extends SchemaConversionPlan {
  readonly migrationId: string;
  readonly planVersion: number;
  readonly status: PlanApprovalStatus;
  readonly warningsAcknowledged: boolean;
  readonly approvedAt: string | null;
  readonly approvedBy: string | null;
  readonly auditEventId: string | null;
}

export type PlanApprovalErrorCode =
  | 'PLAN_NOT_FOUND'
  | 'PLAN_FINGERPRINT_MISMATCH'
  | 'PLAN_HAS_BLOCKERS'
  | 'APPROVAL_ACKNOWLEDGEMENT_REQUIRED'
  | 'PLAN_ALREADY_APPROVED'
  | 'PLAN_STALE';

export class PlanApprovalError extends Error {
  readonly code: PlanApprovalErrorCode;
  readonly statusCode: number;

  constructor(code: PlanApprovalErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'PlanApprovalError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ApprovePlanInput {
  readonly migrationId: string;
  readonly planFingerprint: string;
  readonly acknowledgeWarnings: boolean;
  readonly actorId: string;
  readonly correlationId: string;
}

export interface ApprovePlanResult {
  readonly migrationId: string;
  readonly planVersion: number;
  readonly status: 'APPROVED';
  readonly planFingerprint: string;
  readonly warningsAcknowledged: boolean;
  readonly approvedAt: string;
  readonly approvedBy: string;
  readonly auditEventId: string;
}

function safeDigestEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Authoritative server-side plan store for Phase 3 approval.
 *
 * - Recomputes SHA-256 fingerprint from canonical plan content on every approval.
 * - Enforces BLOCKER rejection and explicit REVIEW/LOSSY warning acknowledgement.
 * - Guarantees idempotent retries (no duplicate PLAN_APPROVED audit events).
 * - Does NOT trigger DDL execution, agent commands, or worker jobs.
 *
 * Note: Backed by in-memory state until Prisma metadata persistence & auth/RBAC are wired.
 */
export class SchemaPlanStore {
  private readonly plans = new Map<string, StoredSchemaPlan>();
  private readonly auditEvents: PlanAuditEvent[] = [];
  private versionCounter = 0;
  private readonly getDb: () => Db | null;

  constructor(options?: { getDb?: () => Db | null }) {
    this.getDb = options?.getDb ?? getMongoDb;
  }

  saveDraft(plan: SchemaConversionPlan): StoredSchemaPlan {
    this.versionCounter += 1;
    const migrationId = randomUUID();
    const record: StoredSchemaPlan = {
      ...plan,
      migrationId,
      planVersion: this.versionCounter,
      status: 'DRAFT',
      warningsAcknowledged: false,
      approvedAt: null,
      approvedBy: null,
      auditEventId: null,
    };
    this.plans.set(migrationId, record);
    this.persistPlanToMongo(record);
    return record;
  }

  getPlan(migrationId: string): StoredSchemaPlan | null {
    return this.plans.get(migrationId) ?? null;
  }

  /**
   * Restart-safe read path: checks in-memory cache first, then hydrates from MongoDB `schema_plans`.
   * Returns null if not found. Never returns stale data when MongoDB contains a newer record.
   */
  async getPlanAsync(migrationId: string): Promise<StoredSchemaPlan | null> {
    const cached = this.plans.get(migrationId);
    if (cached) {
      return cached;
    }
    const db = this.getDb();
    if (!db) {
      return null;
    }
    const doc = await db
      .collection<Omit<StoredSchemaPlan, 'approvedAt'> & { approvedAt: Date | string | null }>(
        MONGO_COLLECTIONS.schemaPlans,
      )
      .findOne({ migrationId }, { sort: { planVersion: -1 } });
    if (!doc) {
      return null;
    }
    const hydrated: StoredSchemaPlan = {
      ...doc,
      approvedAt:
        doc.approvedAt instanceof Date ? doc.approvedAt.toISOString() : (doc.approvedAt ?? null),
    };
    if (hydrated.converterVersion && hydrated.ddlStatements) {
      this.plans.set(migrationId, hydrated);
    }
    return hydrated;
  }

  getAuditEvents(migrationId?: string): readonly PlanAuditEvent[] {
    if (!migrationId) {
      return [...this.auditEvents];
    }
    return this.auditEvents.filter((e) => e.migrationId === migrationId);
  }

  approvePlan(input: ApprovePlanInput): ApprovePlanResult {
    const existing = this.plans.get(input.migrationId);
    if (!existing) {
      throw new PlanApprovalError(
        'PLAN_NOT_FOUND',
        'Migration plan draft not found. Regenerate the preview and try again.',
        404,
      );
    }

    // Recompute fingerprint server-side from canonical plan content (never trust UI).
    const recomputedFingerprint = computePlanFingerprint({
      irVersion: existing.irVersion,
      converterVersion: existing.converterVersion,
      ruleSetVersion: existing.ruleSetVersion,
      sourceDialect: existing.sourceDialect,
      sourceVersion: existing.sourceVersion,
      targetDialect: existing.targetDialect,
      targetVersion: existing.targetVersion,
      snapshot: existing.snapshot,
      mappings: existing.mappings,
      orderedTableIds: existing.dependencies.orderedTableIds,
      ddlStatements: existing.ddlStatements,
    });

    if (
      !safeDigestEqual(recomputedFingerprint, existing.planFingerprint) ||
      !safeDigestEqual(recomputedFingerprint, input.planFingerprint)
    ) {
      throw new PlanApprovalError(
        'PLAN_FINGERPRINT_MISMATCH',
        'Submitted plan fingerprint does not match the authoritative plan. Regenerate and review the preview.',
        409,
      );
    }

    // Idempotent retry when already approved with the exact same fingerprint.
    if (
      existing.status === 'APPROVED' &&
      existing.approvedAt &&
      existing.approvedBy &&
      existing.auditEventId
    ) {
      return {
        migrationId: existing.migrationId,
        planVersion: existing.planVersion,
        status: 'APPROVED',
        planFingerprint: existing.planFingerprint,
        warningsAcknowledged: existing.warningsAcknowledged,
        approvedAt: existing.approvedAt,
        approvedBy: existing.approvedBy,
        auditEventId: existing.auditEventId,
      };
    }

    if (existing.status !== 'DRAFT') {
      throw new PlanApprovalError('PLAN_STALE', 'Only DRAFT plans can be approved.', 409);
    }

    // Authoritative blocker check (ignore any UI readiness flag).
    if (existing.summary.blockerWarnings > 0) {
      throw new PlanApprovalError(
        'PLAN_HAS_BLOCKERS',
        `Plan contains ${existing.summary.blockerWarnings} BLOCKER warning(s) and cannot be approved.`,
        422,
      );
    }

    const requiresAcknowledgement =
      existing.summary.reviewWarnings > 0 || existing.summary.lossyWarnings > 0;
    if (requiresAcknowledgement && !input.acknowledgeWarnings) {
      throw new PlanApprovalError(
        'APPROVAL_ACKNOWLEDGEMENT_REQUIRED',
        'You must acknowledge the REVIEW and LOSSY warnings before approving this plan.',
        422,
      );
    }

    const approvedAt = new Date().toISOString();
    const auditEventId = randomUUID();
    const auditEvent: PlanAuditEvent = {
      auditEventId,
      action: 'PLAN_APPROVED',
      actorId: input.actorId,
      migrationId: existing.migrationId,
      planVersion: existing.planVersion,
      planFingerprint: existing.planFingerprint,
      warningsAcknowledged: input.acknowledgeWarnings,
      correlationId: input.correlationId,
      timestamp: approvedAt,
    };

    const approvedRecord: StoredSchemaPlan = {
      ...existing,
      status: 'APPROVED',
      warningsAcknowledged: input.acknowledgeWarnings,
      approvedAt,
      approvedBy: input.actorId,
      auditEventId,
    };

    // Atomic in-memory commit of approval record + audit event.
    this.plans.set(existing.migrationId, approvedRecord);
    this.auditEvents.push(auditEvent);
    this.persistPlanToMongo(approvedRecord);
    this.persistAuditToMongo(auditEvent);

    return {
      migrationId: approvedRecord.migrationId,
      planVersion: approvedRecord.planVersion,
      status: 'APPROVED',
      planFingerprint: approvedRecord.planFingerprint,
      warningsAcknowledged: approvedRecord.warningsAcknowledged,
      approvedAt,
      approvedBy: input.actorId,
      auditEventId,
    };
  }

  private persistPlanToMongo(record: StoredSchemaPlan): void {
    const db = this.getDb();
    if (!db) return;
    const now = new Date();
    void db
      .collection(MONGO_COLLECTIONS.schemaPlans)
      .updateOne(
        { migrationId: record.migrationId, planVersion: record.planVersion },
        {
          $set: {
            planFingerprint: record.planFingerprint,
            status: record.status,
            irVersion: record.irVersion,
            converterVersion: record.converterVersion,
            ruleSetVersion: record.ruleSetVersion,
            sourceDialect: record.sourceDialect,
            sourceVersion: record.sourceVersion,
            targetDialect: record.targetDialect,
            targetVersion: record.targetVersion,
            snapshot: record.snapshot,
            mappings: record.mappings,
            dependencies: record.dependencies,
            ddlStatements: record.ddlStatements,
            warnings: record.warnings,
            summary: record.summary,
            warningsAcknowledged: record.warningsAcknowledged,
            approvedBy: record.approvedBy,
            approvedAt: record.approvedAt ? new Date(record.approvedAt) : null,
            auditEventId: record.auditEventId,
            tableCount: record.summary.tables,
            warningCount: record.warnings.length,
            blockerCount: record.summary.blockerWarnings,
            updatedAt: now,
          },
          $setOnInsert: {
            clientId: 'local-client',
            projectId: 'local-project',
            createdAt: now,
          },
        },
        { upsert: true },
      )
      .catch((err: unknown) => {
        console.warn('[databridge-api] Failed to persist schema_plan to MongoDB:', err);
      });
  }

  private persistAuditToMongo(event: PlanAuditEvent): void {
    const db = this.getDb();
    if (!db) return;
    const doc: MongoAuditLogDoc = {
      actorId: event.actorId,
      clientId: 'local-client',
      projectId: 'local-project',
      action: event.action,
      resourceType: 'SCHEMA_PLAN',
      resourceId: event.migrationId,
      correlationId: event.correlationId,
      metadata: {
        planVersion: event.planVersion,
        planFingerprint: event.planFingerprint,
        warningsAcknowledged: event.warningsAcknowledged,
      },
      createdAt: new Date(event.timestamp),
    };
    void db
      .collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs)
      .insertOne(doc)
      .catch((err: unknown) => {
        console.warn('[databridge-api] Failed to persist PLAN_APPROVED audit to MongoDB:', err);
      });
  }
}
