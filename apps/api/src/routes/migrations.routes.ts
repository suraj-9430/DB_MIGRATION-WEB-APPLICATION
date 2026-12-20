import type { ApiErrorResponse, ApiResponse } from '@databridge/shared';
import express, { type Router } from 'express';
import { AgentDispatchError, type AgentDispatcher } from '../services/agent-dispatcher.js';
import {
  ExecutionGateError,
  type MigrationExecutionRecord,
  type MigrationExecutionStore,
} from '../services/execution-store.js';
import type { SchemaPlanStore } from '../services/plan-store.js';

interface StartMigrationBody {
  readonly planFingerprint?: unknown;
  readonly confirmTargetWrites?: unknown;
  readonly projectId?: unknown;
  readonly agentId?: unknown;
  readonly batchSize?: unknown;
  readonly source?: {
    readonly databaseType?: unknown;
    readonly host?: unknown;
    readonly port?: unknown;
    readonly databaseName?: unknown;
    readonly username?: unknown;
    readonly password?: unknown;
    readonly sslMode?: unknown;
  };
  readonly target?: {
    readonly databaseType?: unknown;
    readonly host?: unknown;
    readonly port?: unknown;
    readonly databaseName?: unknown;
    readonly username?: unknown;
    readonly password?: unknown;
    readonly sslMode?: unknown;
  };
}

export interface PreflightReport {
  readonly ready: boolean;
  readonly migrationId: string;
  readonly planVersion: number;
  readonly planStatus: string;
  readonly planFingerprint: string;
  readonly targetDialect: string;
  readonly tableCount: number;
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
}

export function evaluateMigrationPreflight(
  plan: {
    migrationId: string;
    planVersion: number;
    status: string;
    planFingerprint: string;
    targetDialect: string;
    summary: {
      tables: number;
      blockerWarnings: number;
      reviewWarnings: number;
      lossyWarnings: number;
    };
  },
  submittedFingerprint?: string,
): PreflightReport {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (plan.status !== 'APPROVED') {
    blockers.push('Plan is not APPROVED. Complete Phase 3 approval before starting execution.');
  }
  if (submittedFingerprint && submittedFingerprint !== plan.planFingerprint) {
    blockers.push('Submitted plan fingerprint does not match the authoritative plan.');
  }
  if (plan.summary.blockerWarnings > 0) {
    blockers.push(`Plan has ${plan.summary.blockerWarnings} unresolved BLOCKER warning(s).`);
  }
  if (plan.targetDialect !== 'postgresql') {
    blockers.push(
      `Target dialect "${plan.targetDialect}" is not yet enabled for live execution. PostgreSQL targets are currently supported.`,
    );
  }
  if (plan.summary.reviewWarnings > 0) {
    warnings.push(`${plan.summary.reviewWarnings} REVIEW warning(s) recorded on plan.`);
  }
  if (plan.summary.lossyWarnings > 0) {
    warnings.push(`${plan.summary.lossyWarnings} LOSSY mapping warning(s) recorded on plan.`);
  }

  return {
    ready: blockers.length === 0,
    migrationId: plan.migrationId,
    planVersion: plan.planVersion,
    planStatus: plan.status,
    planFingerprint: plan.planFingerprint,
    targetDialect: plan.targetDialect,
    tableCount: plan.summary.tables,
    blockers,
    warnings,
  };
}

export function createMigrationsRouter(
  planStore: SchemaPlanStore,
  executionStore: MigrationExecutionStore,
  dispatcher: AgentDispatcher,
): Router {
  const router = express.Router();

  // Step 5B read-only preflight check (zero DDL or data writes)
  router.post('/:id/preflight', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const plan = await planStore.getPlanAsync(migrationId);
    if (!plan) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'PLAN_NOT_FOUND', message: 'Migration plan not found.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }

    const body = req.body as { planFingerprint?: unknown } | undefined;
    const submittedFingerprint =
      typeof body?.planFingerprint === 'string' && body.planFingerprint.trim()
        ? body.planFingerprint.trim()
        : undefined;
    const report = evaluateMigrationPreflight(plan, submittedFingerprint);
    const response: ApiResponse<PreflightReport> = {
      success: true,
      data: report,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  // Step 5B durable execution summary endpoint
  router.get('/:id/execution', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = await executionStore.getByMigrationIdAsync(migrationId);
    if (!execution) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'EXECUTION_NOT_FOUND', message: 'No execution found for this migration.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }
    const response: ApiResponse<MigrationExecutionRecord> = {
      success: true,
      data: execution,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  // Step 5B validation & final report endpoint (metadata summaries only, zero customer rows)
  router.get('/:id/report', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = await executionStore.getByMigrationIdAsync(migrationId);
    if (!execution) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'EXECUTION_NOT_FOUND', message: 'No execution found for this migration.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }
    const totalSource = execution.tables.reduce((acc, t) => acc + t.rowsSource, 0);
    const totalInserted = execution.tables.reduce((acc, t) => acc + t.rowsInserted, 0);
    const totalFailed = execution.tables.reduce((acc, t) => acc + t.rowsFailed, 0);
    const mismatches = execution.validationResults.filter((v) => v.status === 'MISMATCH').length;
    const response: ApiResponse<{
      executionId: string;
      migrationId: string;
      planVersion: number;
      planFingerprint: string;
      state: string;
      startedAt: string;
      completedAt: string | null;
      totals: { sourceRows: number; insertedRows: number; failedRows: number; mismatches: number };
      ddlOutcomes: typeof execution.ddlOutcomes;
      tables: typeof execution.tables;
      validationResults: typeof execution.validationResults;
    }> = {
      success: true,
      data: {
        executionId: execution.executionId,
        migrationId: execution.migrationId,
        planVersion: execution.planVersion,
        planFingerprint: execution.planFingerprint,
        state: execution.state,
        startedAt: execution.startedAt,
        completedAt: execution.completedAt,
        totals: {
          sourceRows: totalSource,
          insertedRows: totalInserted,
          failedRows: totalFailed,
          mismatches,
        },
        ddlOutcomes: execution.ddlOutcomes,
        tables: execution.tables,
        validationResults: execution.validationResults,
      },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.post('/:id/start', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const plan = planStore.getPlan(migrationId);
    if (!plan) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'PLAN_NOT_FOUND', message: 'Approved migration plan not found.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }

    const body = req.body as StartMigrationBody;
    const planFingerprint =
      typeof body.planFingerprint === 'string' ? body.planFingerprint.trim() : '';
    const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : 'local-project';
    const agentId = typeof body.agentId === 'string' ? body.agentId.trim() : 'local-agent';
    const batchSize =
      typeof body.batchSize === 'number' && Number.isFinite(body.batchSize) ? body.batchSize : 500;

    if (
      !body.source ||
      !body.target ||
      typeof body.source.password !== 'string' ||
      body.source.password.length === 0 ||
      typeof body.target.password !== 'string' ||
      body.target.password.length === 0
    ) {
      const err: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message:
            'Source and target connection details (including transient passwords) are required.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(err);
      return;
    }

    if (body.target.databaseType !== 'postgresql') {
      const err: ApiErrorResponse = {
        success: false,
        error: {
          code: 'UNSUPPORTED_TARGET_EXECUTION',
          message:
            'Phase 4 live execution currently supports PostgreSQL targets only. Oracle execution is next.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(err);
      return;
    }

    const sourceDbType =
      body.source.databaseType === 'mysql' || body.source.databaseType === 'postgresql'
        ? body.source.databaseType
        : null;
    if (!sourceDbType) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Source must be mysql or postgresql.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(err);
      return;
    }

    const actorId =
      typeof res.locals['userId'] === 'string' ? res.locals['userId'] : 'local-dev-operator';

    try {
      const execution = executionStore.startExecution({
        plan,
        submittedFingerprint: planFingerprint,
        confirmTargetWrites: body.confirmTargetWrites === true,
        agentId,
        projectId,
        startedBy: actorId,
        batchSize,
      });

      const tableColumns: Record<string, string[]> = {};
      for (const table of plan.snapshot.tables) {
        tableColumns[table.id] = table.columns.map((c) => c.name);
      }

      dispatcher.enqueueMigrationExecution({
        executionId: execution.executionId,
        migrationId: plan.migrationId,
        planVersion: plan.planVersion,
        planFingerprint: plan.planFingerprint,
        projectId,
        agentId,
        batchSize: execution.batchSize,
        orderedTableIds: plan.dependencies.orderedTableIds,
        tableColumns,
        ddlStatements: plan.ddlStatements,
        source: {
          databaseType: sourceDbType,
          host: String(body.source.host ?? 'localhost'),
          port: Number(body.source.port ?? (sourceDbType === 'mysql' ? 3306 : 5432)),
          databaseName: String(body.source.databaseName ?? ''),
          username: String(body.source.username ?? ''),
          password: body.source.password,
          sslMode:
            body.source.sslMode === 'require' || body.source.sslMode === 'verify-full'
              ? body.source.sslMode
              : 'disable',
        },
        target: {
          databaseType: 'postgresql',
          host: String(body.target.host ?? 'localhost'),
          port: Number(body.target.port ?? 5432),
          databaseName: String(body.target.databaseName ?? ''),
          username: String(body.target.username ?? ''),
          password: body.target.password,
          sslMode:
            body.target.sslMode === 'require' || body.target.sslMode === 'verify-full'
              ? body.target.sslMode
              : 'disable',
        },
      });

      const response: ApiResponse<MigrationExecutionRecord> = {
        success: true,
        data: execution,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(202).json(response);
    } catch (err) {
      if (err instanceof ExecutionGateError || err instanceof AgentDispatchError) {
        const bodyErr: ApiErrorResponse = {
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(bodyErr);
        return;
      }
      const bodyErr: ApiErrorResponse = {
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Failed to start migration execution.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(500).json(bodyErr);
    }
  });

  router.get('/:id/progress', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = await executionStore.getByMigrationIdAsync(migrationId);
    if (!execution) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'EXECUTION_NOT_FOUND', message: 'No execution found for this migration.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }

    const response: ApiResponse<MigrationExecutionRecord> = {
      success: true,
      data: execution,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.post('/:id/pause', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    try {
      const execution = executionStore.requestPause(migrationId);
      const response: ApiResponse<MigrationExecutionRecord> = {
        success: true,
        data: execution,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(response);
    } catch (err) {
      if (err instanceof ExecutionGateError) {
        const bodyErr: ApiErrorResponse = {
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(bodyErr);
        return;
      }
      throw err;
    }
  });

  router.post('/:id/resume', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    try {
      const execution = executionStore.requestResume(migrationId);
      const response: ApiResponse<MigrationExecutionRecord> = {
        success: true,
        data: execution,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(response);
    } catch (err) {
      if (err instanceof ExecutionGateError) {
        const bodyErr: ApiErrorResponse = {
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(bodyErr);
        return;
      }
      throw err;
    }
  });

  router.get('/:id/events', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = await executionStore.getByMigrationIdAsync(migrationId);
    if (!execution) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'EXECUTION_NOT_FOUND', message: 'No execution found for this migration.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(err);
      return;
    }
    const response: ApiResponse<typeof execution.events> = {
      success: true,
      data: execution.events,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.post('/:id/cancel', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    try {
      const execution = executionStore.requestCancel(migrationId);
      const response: ApiResponse<MigrationExecutionRecord> = {
        success: true,
        data: execution,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(response);
    } catch (err) {
      if (err instanceof ExecutionGateError) {
        const bodyErr: ApiErrorResponse = {
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(bodyErr);
        return;
      }
      throw err;
    }
  });

  return router;
}
