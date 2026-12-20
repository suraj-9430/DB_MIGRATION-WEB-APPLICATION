import type { ApiErrorResponse, ApiResponse } from '@databridge/shared';
import express, { type Response, type Router } from 'express';
import { getAuthContext } from '../middleware/rbac.js';
import { TenantServiceError, type TenantService } from '../services/tenant-service.js';
import { parsePagination } from '../utils/pagination.js';

function sendProjectError(res: Response, correlationId: string, err: unknown): void {
  if (err instanceof TenantServiceError) {
    const body: ApiErrorResponse = {
      success: false,
      error: { code: err.code, message: err.message },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  const body: ApiErrorResponse = {
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Unexpected project service error.' },
    meta: { correlationId, timestamp: new Date().toISOString() },
  };
  res.status(500).json(body);
}

export function createProjectsRouter(tenantService: TenantService): Router {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const { skip, pageSize } = parsePagination(req.query as Record<string, unknown>);
    const queryClientId =
      typeof req.query['clientId'] === 'string' && req.query['clientId'].trim()
        ? req.query['clientId'].trim()
        : undefined;
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    try {
      const projects = await tenantService.listProjects(auth?.clientId ?? queryClientId, {
        search,
        status,
        skip,
        limit: pageSize,
      });
      const body: ApiResponse<{ projects: typeof projects }> = {
        success: true,
        data: { projects },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendProjectError(res, correlationId, err);
    }
  });

  router.post('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const payload = req.body as { clientId?: string; name?: string; description?: string };
      const clientId = auth?.clientId ?? payload.clientId ?? 'local-client';
      const created = await tenantService.createProject(
        {
          clientId,
          name: payload.name ?? '',
          ...(payload.description ? { description: payload.description } : {}),
        },
        actorId,
        correlationId,
      );
      const body: ApiResponse<typeof created> = {
        success: true,
        data: created,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(body);
    } catch (err) {
      sendProjectError(res, correlationId, err);
    }
  });

  router.get('/:projectId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const projectId = String(req.params['projectId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    try {
      const project = await tenantService.getProject(projectId, auth?.clientId);
      const body: ApiResponse<typeof project> = {
        success: true,
        data: project,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendProjectError(res, correlationId, err);
    }
  });

  router.patch('/:projectId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const projectId = String(req.params['projectId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    const payload = req.body as { name?: string; description?: string; version?: number };
    try {
      const updated = await tenantService.updateProject(
        projectId,
        {
          name: payload.name,
          description: payload.description,
          expectedVersion: typeof payload.version === 'number' ? payload.version : undefined,
        },
        actorId,
        correlationId,
        auth?.clientId,
      );
      const body: ApiResponse<typeof updated> = {
        success: true,
        data: updated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendProjectError(res, correlationId, err);
    }
  });

  router.post('/:projectId/archive', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const projectId = String(req.params['projectId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const archived = await tenantService.archiveProject(
        projectId,
        actorId,
        correlationId,
        auth?.clientId,
      );
      const body: ApiResponse<typeof archived> = {
        success: true,
        data: archived,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendProjectError(res, correlationId, err);
    }
  });

  return router;
}
