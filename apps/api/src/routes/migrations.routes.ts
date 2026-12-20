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

export function createMigrationsRouter(
  planStore: SchemaPlanStore,
  executionStore: MigrationExecutionStore,
  dispatcher: AgentDispatcher,
): Router {
  const router = express.Router();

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

  router.get('/:id/progress', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = executionStore.getByMigrationId(migrationId);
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

  router.get('/:id/events', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['id']?.trim() ?? '';
    const execution = executionStore.getByMigrationId(migrationId);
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
