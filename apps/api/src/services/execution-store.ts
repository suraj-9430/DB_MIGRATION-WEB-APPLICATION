import { randomUUID, timingSafeEqual } from 'node:crypto';
import { computePlanFingerprint } from '@databridge/schema-converter';
import type { Db } from 'mongodb';
import { MONGO_COLLECTIONS, type MongoAuditLogDoc } from '../db/collections.js';
import { getMongoDb } from '../db/mongodb.js';
import type { StoredSchemaPlan } from './plan-store.js';

export type ExecutionState =
  | 'PREFLIGHT'
  | 'QUEUED'
  | 'RUNNING_DDL'
  | 'RUNNING_DATA'
  | 'PAUSING'
  | 'PAUSED'
  | 'RESUMING'
  | 'VALIDATING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'FAILED'
  | 'CANCELLED';

export interface DdlExecutionOutcome {
  readonly stage: 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';
  readonly tableId: string;
  readonly status: 'PENDING' | 'APPLIED' | 'SKIPPED' | 'FAILED';
  readonly message?: string;
}

export interface TableTransferMetrics {
  readonly tableId: string;
  readonly status: 'WAITING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly rowsSource: number;
  readonly rowsInserted: number;
  readonly rowsFailed: number;
  readonly errorMessage?: string;
}

export interface TableValidationResult {
  readonly tableId: string;
  readonly sourceCount: number;
  readonly targetCount: number;
  readonly status: 'PASSED' | 'MISMATCH' | 'SKIPPED';
}

export interface ExecutionEvent {
  readonly eventId: string;
  readonly timestamp: string;
  readonly level: 'INFO' | 'WARNING' | 'ERROR';
  readonly stage: ExecutionState;
  readonly message: string;
}

export interface MigrationExecutionRecord {
  readonly executionId: string;
  readonly migrationId: string;
  readonly planVersion: number;
  readonly planFingerprint: string;
  readonly sourceDialect: string;
  readonly targetDialect: string;
  readonly agentId: string;
  readonly projectId: string;
  readonly startedBy: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly state: ExecutionState;
  readonly batchSize: number;
  readonly pauseRequested: boolean;
  readonly cancelRequested: boolean;
  readonly ddlOutcomes: readonly DdlExecutionOutcome[];
  readonly tables: readonly TableTransferMetrics[];
  readonly validationResults: readonly TableValidationResult[];
  readonly events: readonly ExecutionEvent[];
  readonly errorMessage: string | null;
}

export class ExecutionGateError extends Error {
  readonly code:
    | 'PLAN_NOT_APPROVED'
    | 'PLAN_FINGERPRINT_MISMATCH'
    | 'CONFIRMATION_REQUIRED'
    | 'EXECUTION_NOT_FOUND'
    | 'EXECUTION_ALREADY_RUNNING';
  readonly statusCode: number;

  constructor(code: ExecutionGateError['code'], message: string, statusCode: number) {
    super(message);
    this.name = 'ExecutionGateError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Authoritative execution gate and progress store for Phase 4.
 * Never executes SQL directly and never stores customer rows or passwords.
 */
export class MigrationExecutionStore {
  private readonly byMigrationId = new Map<string, MigrationExecutionRecord>();
  private readonly byExecutionId = new Map<string, MigrationExecutionRecord>();
  private readonly getDb: () => Db | null;

  constructor(options?: { getDb?: () => Db | null }) {
    this.getDb = options?.getDb ?? getMongoDb;
  }

  startExecution(input: {
    plan: StoredSchemaPlan;
    submittedFingerprint: string;
    confirmTargetWrites: boolean;
    agentId: string;
    projectId: string;
    startedBy: string;
    batchSize: number;
  }): MigrationExecutionRecord {
    if (!input.confirmTargetWrites) {
      throw new ExecutionGateError(
        'CONFIRMATION_REQUIRED',
        'Explicit confirmation that target objects and data will be modified is required.',
        400,
      );
    }

    if (input.plan.status !== 'APPROVED') {
      throw new ExecutionGateError(
        'PLAN_NOT_APPROVED',
        'Only APPROVED migration plans may be executed. Approve the plan first.',
        409,
      );
    }

    const recomputed = computePlanFingerprint({
      irVersion: input.plan.irVersion,
      converterVersion: input.plan.converterVersion,
      ruleSetVersion: input.plan.ruleSetVersion,
      sourceDialect: input.plan.sourceDialect,
      sourceVersion: input.plan.sourceVersion,
      targetDialect: input.plan.targetDialect,
      targetVersion: input.plan.targetVersion,
      snapshot: input.plan.snapshot,
      mappings: input.plan.mappings,
      orderedTableIds: input.plan.dependencies.orderedTableIds,
      ddlStatements: input.plan.ddlStatements,
    });

    if (
      !safeEqual(recomputed, input.plan.planFingerprint) ||
      !safeEqual(recomputed, input.submittedFingerprint)
    ) {
      throw new ExecutionGateError(
        'PLAN_FINGERPRINT_MISMATCH',
        'Approved plan fingerprint verification failed. Execution blocked.',
        409,
      );
    }

    const existing = this.byMigrationId.get(input.plan.migrationId);
    if (
      existing &&
      (existing.state === 'PREFLIGHT' ||
        existing.state === 'QUEUED' ||
        existing.state === 'RUNNING_DDL' ||
        existing.state === 'RUNNING_DATA' ||
        existing.state === 'VALIDATING')
    ) {
      throw new ExecutionGateError(
        'EXECUTION_ALREADY_RUNNING',
        'An execution for this migration plan is already in progress.',
        409,
      );
    }

    const now = new Date().toISOString();
    const executionId = randomUUID();
    const record: MigrationExecutionRecord = {
      executionId,
      migrationId: input.plan.migrationId,
      planVersion: input.plan.planVersion,
      planFingerprint: input.plan.planFingerprint,
      sourceDialect: input.plan.sourceDialect,
      targetDialect: input.plan.targetDialect,
      agentId: input.agentId,
      projectId: input.projectId,
      startedBy: input.startedBy,
      startedAt: now,
      completedAt: null,
      state: 'QUEUED',
      batchSize: Math.max(10, Math.min(5000, Math.trunc(input.batchSize))),
      pauseRequested: false,
      cancelRequested: false,
      ddlOutcomes: input.plan.ddlStatements.map((s) => ({
        stage: s.stage,
        tableId: s.tableId,
        status: s.sql.startsWith('-- SKIPPED') ? 'SKIPPED' : 'PENDING',
      })),
      tables: input.plan.dependencies.orderedTableIds.map((tableId) => ({
        tableId,
        status: 'WAITING',
        rowsSource: 0,
        rowsInserted: 0,
        rowsFailed: 0,
      })),
      validationResults: [],
      events: [
        {
          eventId: randomUUID(),
          timestamp: now,
          level: 'INFO',
          stage: 'QUEUED',
          message: `Execution queued for approved Plan v${input.plan.planVersion} (fingerprint ${input.plan.planFingerprint.slice(0, 12)}…).`,
        },
      ],
      errorMessage: null,
    };

    this.byMigrationId.set(input.plan.migrationId, record);
    this.byExecutionId.set(executionId, record);
    this.persistExecutionToMongo(record);
    this.persistExecutionAuditToMongo(record, 'MIGRATION_STARTED');
    return record;
  }

  getByMigrationId(migrationId: string): MigrationExecutionRecord | null {
    return this.byMigrationId.get(migrationId) ?? null;
  }

  /**
   * Restart-safe read path: checks in-memory cache first, then hydrates from MongoDB `migration_executions`.
   */
  async getByMigrationIdAsync(migrationId: string): Promise<MigrationExecutionRecord | null> {
    const cached = this.byMigrationId.get(migrationId);
    if (cached) {
      return cached;
    }
    const db = this.getDb();
    if (!db) {
      return null;
    }
    const doc = await db
      .collection<
        Omit<MigrationExecutionRecord, 'startedAt' | 'completedAt'> & {
          startedAt: Date | string;
          completedAt: Date | string | null;
        }
      >(MONGO_COLLECTIONS.migrationExecutions)
      .findOne({ migrationId }, { sort: { startedAt: -1 } });
    if (!doc) {
      return null;
    }
    const hydrated: MigrationExecutionRecord = {
      ...doc,
      startedAt: doc.startedAt instanceof Date ? doc.startedAt.toISOString() : doc.startedAt,
      completedAt:
        doc.completedAt instanceof Date ? doc.completedAt.toISOString() : (doc.completedAt ?? null),
      events: doc.events ?? [],
    };
    this.byMigrationId.set(migrationId, hydrated);
    this.byExecutionId.set(hydrated.executionId, hydrated);
    return hydrated;
  }

  getByExecutionId(executionId: string): MigrationExecutionRecord | null {
    return this.byExecutionId.get(executionId) ?? null;
  }

  requestPause(migrationId: string): MigrationExecutionRecord {
    const existing = this.byMigrationId.get(migrationId);
    if (!existing) {
      throw new ExecutionGateError('EXECUTION_NOT_FOUND', 'Execution not found.', 404);
    }
    if (existing.pauseRequested || existing.state === 'PAUSED') {
      return existing;
    }
    if (
      existing.state !== 'QUEUED' &&
      existing.state !== 'RUNNING_DDL' &&
      existing.state !== 'RUNNING_DATA'
    ) {
      return existing;
    }
    const updated: MigrationExecutionRecord = {
      ...existing,
      pauseRequested: true,
      state: 'PAUSING',
      events: [
        ...existing.events,
        {
          eventId: randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'INFO',
          stage: 'PAUSING',
          message: 'Pause requested — waiting for current batch to settle safely.',
        },
      ],
    };
    this.save(updated);
    return updated;
  }

  requestResume(migrationId: string): MigrationExecutionRecord {
    const existing = this.byMigrationId.get(migrationId);
    if (!existing) {
      throw new ExecutionGateError('EXECUTION_NOT_FOUND', 'Execution not found.', 404);
    }
    if (!existing.pauseRequested && existing.state !== 'PAUSED' && existing.state !== 'PAUSING') {
      return existing;
    }
    const updated: MigrationExecutionRecord = {
      ...existing,
      pauseRequested: false,
      state: 'RESUMING',
      events: [
        ...existing.events,
        {
          eventId: randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'INFO',
          stage: 'RESUMING',
          message: 'Resume requested — continuing from the last committed batch.',
        },
      ],
    };
    this.save(updated);
    return updated;
  }

  requestCancel(migrationId: string): MigrationExecutionRecord {
    const existing = this.byMigrationId.get(migrationId);
    if (!existing) {
      throw new ExecutionGateError('EXECUTION_NOT_FOUND', 'Execution not found.', 404);
    }
    const updated: MigrationExecutionRecord = {
      ...existing,
      cancelRequested: true,
      events: [
        ...existing.events,
        {
          eventId: randomUUID(),
          timestamp: new Date().toISOString(),
          level: 'WARNING',
          stage: existing.state,
          message: 'Cancellation requested — stopping safely at the next batch boundary.',
        },
      ],
    };
    this.save(updated);
    return updated;
  }

  applyProgressUpdate(update: {
    executionId: string;
    state?: ExecutionState;
    ddlOutcomes?: readonly DdlExecutionOutcome[];
    tables?: readonly TableTransferMetrics[];
    validationResults?: readonly TableValidationResult[];
    event?: { level: 'INFO' | 'WARNING' | 'ERROR'; stage: ExecutionState; message: string };
    errorMessage?: string | null;
    completed?: boolean;
  }): MigrationExecutionRecord | null {
    const existing = this.byExecutionId.get(update.executionId);
    if (!existing) return null;

    const updated: MigrationExecutionRecord = {
      ...existing,
      state: update.state ?? existing.state,
      ddlOutcomes: update.ddlOutcomes ?? existing.ddlOutcomes,
      tables: update.tables ?? existing.tables,
      validationResults: update.validationResults ?? existing.validationResults,
      errorMessage: update.errorMessage !== undefined ? update.errorMessage : existing.errorMessage,
      completedAt: update.completed ? new Date().toISOString() : existing.completedAt,
      events: update.event
        ? [
            ...existing.events,
            {
              eventId: randomUUID(),
              timestamp: new Date().toISOString(),
              level: update.event.level,
              stage: update.event.stage,
              message: update.event.message,
            },
          ].slice(-100)
        : existing.events,
    };

    this.save(updated);
    return updated;
  }

  private save(record: MigrationExecutionRecord): void {
    this.byMigrationId.set(record.migrationId, record);
    this.byExecutionId.set(record.executionId, record);
    this.persistExecutionToMongo(record);
    this.persistCheckpointsToMongo(record);
  }

  private persistExecutionToMongo(record: MigrationExecutionRecord): void {
    const db = this.getDb();
    if (!db) return;
    const now = new Date();
    void db
      .collection(MONGO_COLLECTIONS.migrationExecutions)
      .updateOne(
        { executionId: record.executionId },
        {
          $set: {
            migrationId: record.migrationId,
            planVersion: record.planVersion,
            planFingerprint: record.planFingerprint,
            sourceDialect: record.sourceDialect,
            targetDialect: record.targetDialect,
            agentId: record.agentId,
            projectId: record.projectId,
            startedBy: record.startedBy,
            state: record.state,
            batchSize: record.batchSize,
            pauseRequested: record.pauseRequested,
            cancelRequested: record.cancelRequested,
            ddlOutcomes: record.ddlOutcomes,
            tables: record.tables,
            validationResults: record.validationResults,
            events: record.events,
            errorMessage: record.errorMessage,
            completedAt: record.completedAt ? new Date(record.completedAt) : null,
            updatedAt: now,
          },
          $setOnInsert: {
            startedAt: new Date(record.startedAt),
          },
        },
        { upsert: true },
      )
      .catch((err: unknown) => {
        console.warn('[databridge-api] Failed to persist migration_execution to MongoDB:', err);
      });
  }

  private persistCheckpointsToMongo(record: MigrationExecutionRecord): void {
    const db = this.getDb();
    if (!db) return;
    const now = new Date();
    const col = db.collection(MONGO_COLLECTIONS.migrationCheckpoints);
    for (const table of record.tables) {
      if (table.status === 'WAITING' && table.rowsInserted === 0) continue;
      const idempotencyKey = `${record.executionId}:${table.tableId}:summary`;
      const commitState =
        table.status === 'COMPLETED'
          ? 'COMMITTED'
          : table.status === 'FAILED'
            ? 'FAILED'
            : 'PENDING';
      void col
        .updateOne(
          { executionId: record.executionId, tableId: table.tableId, batchSequence: 0 },
          {
            $set: {
              migrationId: record.migrationId,
              planFingerprint: record.planFingerprint,
              rowCount: table.rowsInserted,
              rowsSource: table.rowsSource,
              rowsFailed: table.rowsFailed,
              commitState,
              idempotencyKey,
              updatedAt: now,
            },
            $setOnInsert: {
              cursorJson: null,
              createdAt: now,
            },
          },
          { upsert: true },
        )
        .catch((err: unknown) => {
          console.warn('[databridge-api] Failed to persist migration_checkpoint to MongoDB:', err);
        });
    }
  }

  private persistExecutionAuditToMongo(record: MigrationExecutionRecord, action: string): void {
    const db = this.getDb();
    if (!db) return;
    const doc: MongoAuditLogDoc = {
      actorId: record.startedBy,
      clientId: 'local-client',
      projectId: record.projectId,
      action,
      resourceType: 'MIGRATION_EXECUTION',
      resourceId: record.executionId,
      correlationId: record.executionId,
      metadata: {
        migrationId: record.migrationId,
        planVersion: record.planVersion,
        planFingerprint: record.planFingerprint,
        agentId: record.agentId,
        batchSize: record.batchSize,
      },
      createdAt: new Date(record.startedAt),
    };
    void db
      .collection<MongoAuditLogDoc>(MONGO_COLLECTIONS.auditLogs)
      .insertOne(doc)
      .catch((err: unknown) => {
        console.warn('[databridge-api] Failed to persist execution audit to MongoDB:', err);
      });
  }
}
