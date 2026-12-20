import { buildSchemaConversionPlan } from '@databridge/schema-converter';
import type {
  ApiErrorResponse,
  ApiResponse,
  DatabaseType,
  DiscoveredTableSummary,
} from '@databridge/shared';
import express, { type Router } from 'express';
import {
  PlanApprovalError,
  type ApprovePlanResult,
  type SchemaPlanStore,
  type StoredSchemaPlan,
} from '../services/plan-store.js';

const VALID_DIALECTS = new Set<DatabaseType>(['postgresql', 'mysql', 'oracle']);

/**
 * Phase 3 read-only schema conversion preview & immutable plan approval routes.
 * Strictly NO DDL execution endpoints, worker jobs, or customer row access.
 */
export function createSchemaPlanRouter(planStore: SchemaPlanStore): Router {
  const router = express.Router();

  router.post('/preview', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body = req.body as {
      sourceDialect?: unknown;
      sourceVersion?: unknown;
      targetDialect?: unknown;
      targetVersion?: unknown;
      tables?: unknown;
    };

    const sourceDialect =
      typeof body.sourceDialect === 'string' &&
      VALID_DIALECTS.has(body.sourceDialect as DatabaseType)
        ? (body.sourceDialect as DatabaseType)
        : null;
    const targetDialect =
      typeof body.targetDialect === 'string' &&
      VALID_DIALECTS.has(body.targetDialect as DatabaseType)
        ? (body.targetDialect as DatabaseType)
        : null;

    if (
      !sourceDialect ||
      !targetDialect ||
      !Array.isArray(body.tables) ||
      body.tables.length === 0
    ) {
      const error: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'sourceDialect, targetDialect, and a non-empty tables array are required.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(error);
      return;
    }

    const plan = buildSchemaConversionPlan({
      sourceDialect,
      sourceVersion: typeof body.sourceVersion === 'string' ? body.sourceVersion : 'unknown',
      targetDialect,
      ...(typeof body.targetVersion === 'string' ? { targetVersion: body.targetVersion } : {}),
      tables: body.tables as DiscoveredTableSummary[],
    });

    const stored = planStore.saveDraft(plan);
    const response: ApiResponse<StoredSchemaPlan> = {
      success: true,
      data: stored,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.get('/:migrationId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const migrationId = req.params['migrationId']?.trim() ?? '';
    const plan = await planStore.getPlanAsync(migrationId);
    if (!plan) {
      const error: ApiErrorResponse = {
        success: false,
        error: { code: 'PLAN_NOT_FOUND', message: 'Migration plan not found.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(404).json(error);
      return;
    }

    const response: ApiResponse<StoredSchemaPlan> = {
      success: true,
      data: plan,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  router.post('/approve', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body = req.body as {
      migrationId?: unknown;
      planFingerprint?: unknown;
      acknowledgeWarnings?: unknown;
    };

    const migrationId = typeof body.migrationId === 'string' ? body.migrationId.trim() : '';
    const planFingerprint =
      typeof body.planFingerprint === 'string' ? body.planFingerprint.trim() : '';
    const acknowledgeWarnings = body.acknowledgeWarnings === true;

    if (!migrationId || !planFingerprint) {
      const error: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'migrationId and full planFingerprint are required.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(error);
      return;
    }

    // Derive actor from server context only — never trust approvedBy from request body.
    const actorId =
      typeof res.locals['userId'] === 'string' ? res.locals['userId'] : 'local-dev-operator';

    try {
      const result = planStore.approvePlan({
        migrationId,
        planFingerprint,
        acknowledgeWarnings,
        actorId,
        correlationId,
      });

      const response: ApiResponse<ApprovePlanResult> = {
        success: true,
        data: result,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(response);
    } catch (err) {
      if (err instanceof PlanApprovalError) {
        const error: ApiErrorResponse = {
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(error);
        return;
      }
      const error: ApiErrorResponse = {
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Unexpected error while approving plan.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(500).json(error);
    }
  });

  return router;
}
