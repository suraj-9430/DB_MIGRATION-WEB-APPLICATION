import type { ApiResponse } from '@databridge/shared';
import express, { type Router } from 'express';
import { getAuthContext } from '../middleware/rbac.js';
import type { TenantService } from '../services/tenant-service.js';
import { parsePagination } from '../utils/pagination.js';

export function createAuditRouter(tenantService: TenantService): Router {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const { pageSize } = parsePagination(req.query as Record<string, unknown>);
    const action =
      typeof req.query['action'] === 'string' && req.query['action'].trim()
        ? req.query['action'].trim()
        : null;
    const events = await tenantService.listAuditLogs({
      clientId: auth?.clientId ?? null,
      action,
      limit: pageSize,
    });
    const body: ApiResponse<{ events: typeof events }> = {
      success: true,
      data: { events },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(body);
  });

  return router;
}
