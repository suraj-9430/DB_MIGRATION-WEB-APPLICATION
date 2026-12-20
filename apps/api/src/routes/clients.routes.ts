import type { ApiErrorResponse, ApiResponse, ClientRole } from '@databridge/shared';
import express, { type Response, type Router } from 'express';
import { getAuthContext } from '../middleware/rbac.js';
import { TenantServiceError, type TenantService } from '../services/tenant-service.js';
import { parsePagination } from '../utils/pagination.js';

function sendTenantError(res: Response, correlationId: string, err: unknown): void {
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
    error: { code: 'INTERNAL_ERROR', message: 'Unexpected tenant service error.' },
    meta: { correlationId, timestamp: new Date().toISOString() },
  };
  res.status(500).json(body);
}

export function createClientsRouter(tenantService: TenantService): Router {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const { skip, pageSize } = parsePagination(req.query as Record<string, unknown>);
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    try {
      const clients = await tenantService.listClients(auth?.clientId, {
        search,
        status,
        skip,
        limit: pageSize,
      });
      const body: ApiResponse<{ clients: typeof clients }> = {
        success: true,
        data: { clients },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  });

  router.post('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const payload = req.body as { name?: string };
      const created = await tenantService.createClient(payload.name ?? '', actorId, correlationId);
      const body: ApiResponse<typeof created> = {
        success: true,
        data: created,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  });

  router.get('/:clientId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    try {
      const client = await tenantService.getClient(clientId, auth?.clientId);
      const body: ApiResponse<typeof client> = {
        success: true,
        data: client,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  });

  router.patch('/:clientId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    const payload = req.body as { name?: string; version?: number };
    try {
      const updated = await tenantService.updateClient(
        clientId,
        {
          name: payload.name,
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
      sendTenantError(res, correlationId, err);
    }
  });

  router.post('/:clientId/archive', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const archived = await tenantService.archiveClient(
        clientId,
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
      sendTenantError(res, correlationId, err);
    }
  });

  const handleListMembers: express.RequestHandler = async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    if (auth?.clientId && auth.clientId !== clientId) {
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'FORBIDDEN', message: 'Cross-tenant access denied.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(403).json(body);
      return;
    }
    try {
      const members = await tenantService.listMemberships(clientId);
      const body: ApiResponse<{ members: typeof members }> = {
        success: true,
        data: { members },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  };

  const handleAddMember: express.RequestHandler = async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const payload = req.body as { userId?: string; role?: ClientRole };
      const member = await tenantService.addMembership(
        clientId,
        payload.userId ?? '',
        payload.role ?? 'VIEWER',
        actorId,
        correlationId,
      );
      const body: ApiResponse<typeof member> = {
        success: true,
        data: member,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  };

  const handleUpdateMemberRole: express.RequestHandler = async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const userId = String(req.params['userId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const payload = req.body as { role?: ClientRole };
      const updated = await tenantService.updateMembershipRole(
        clientId,
        userId,
        payload.role ?? 'VIEWER',
        actorId,
        correlationId,
      );
      const body: ApiResponse<typeof updated> = {
        success: true,
        data: updated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  };

  const handleRevokeMember: express.RequestHandler = async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const userId = String(req.params['userId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      await tenantService.revokeMembership(clientId, userId, actorId, correlationId);
      const body: ApiResponse<{ revoked: true }> = {
        success: true,
        data: { revoked: true },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendTenantError(res, correlationId, err);
    }
  };

  // Canonical Step 3 paths (/memberships) + legacy aliases (/members)
  router.get('/:clientId/memberships', handleListMembers);
  router.post('/:clientId/memberships', handleAddMember);
  router.patch('/:clientId/memberships/:userId', handleUpdateMemberRole);
  router.delete('/:clientId/memberships/:userId', handleRevokeMember);

  router.get('/:clientId/members', handleListMembers);
  router.post('/:clientId/members', handleAddMember);
  router.patch('/:clientId/members/:userId', handleUpdateMemberRole);
  router.delete('/:clientId/members/:userId', handleRevokeMember);

  // Nested client-scoped project routes
  router.get('/:clientId/projects', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    if (auth?.clientId && auth.clientId !== clientId) {
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'FORBIDDEN', message: 'Cross-tenant access denied.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(403).json(body);
      return;
    }
    const { skip, pageSize } = parsePagination(req.query as Record<string, unknown>);
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    try {
      const projects = await tenantService.listProjects(clientId, {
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
      sendTenantError(res, correlationId, err);
    }
  });

  router.post('/:clientId/projects', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const clientId = String(req.params['clientId'] ?? '').trim();
    const auth = getAuthContext(res.locals);
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const payload = req.body as { name?: string; description?: string };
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
      sendTenantError(res, correlationId, err);
    }
  });

  return router;
}
