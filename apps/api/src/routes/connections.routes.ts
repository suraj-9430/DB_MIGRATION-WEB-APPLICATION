import {
  type AgentDiscoverSchemaResult,
  type ApiErrorResponse,
  type ApiResponse,
  type ConnectionResponseDto,
  type ConnectionTestResponseDto,
  validateCreateConnectionRequest,
} from '@databridge/shared';
import express, { type Router } from 'express';
import { getAuthContext } from '../middleware/rbac.js';
import { AgentDispatchError, type AgentDispatcher } from '../services/agent-dispatcher.js';
import {
  ConnectionRegistryError,
  type ConnectionRegistryService,
} from '../services/connection-registry.js';

export function createConnectionsRouter(
  dispatcher: AgentDispatcher,
  connectionRegistry: ConnectionRegistryService,
): Router {
  const router = express.Router();

  router.get('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const projectId =
      typeof req.query['projectId'] === 'string' && req.query['projectId'].trim()
        ? req.query['projectId'].trim()
        : undefined;
    const connections = await connectionRegistry.listConnections(projectId);
    const body: ApiResponse<readonly ConnectionResponseDto[]> = {
      success: true,
      data: connections,
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(body);
  });

  router.post('/test', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const validation = validateCreateConnectionRequest(req.body);
    if (!validation.ok) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Connection configuration failed validation.',
          details: validation.errors,
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    try {
      const result = await dispatcher.dispatchTestConnection(validation.value, correlationId);
      if (!result.success) {
        const status = result.errorCode === 'AGENT_UNAUTHORIZED' ? 403 : 422;
        const body: ApiErrorResponse = {
          success: false,
          error: {
            code: result.errorCode ?? 'DB_CONNECTION_FAILED',
            message: result.message ?? 'Database connection test failed.',
          },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(status).json(body);
        return;
      }

      const body: ApiResponse<ConnectionTestResponseDto> = {
        success: true,
        data: {
          connectionId: result.connectionId,
          requestId: result.commandId,
          status: 'CONNECTED',
          durationMs: result.durationMs,
          errorCode: null,
          message: result.message ?? 'Connection established successfully.',
          testedAt: result.completedAt,
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      if (err instanceof AgentDispatchError) {
        const body: ApiErrorResponse = {
          success: false,
          error: {
            code: err.code,
            message: err.message,
          },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(err.statusCode).json(body);
        return;
      }
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected error while dispatching connection test.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(500).json(body);
    }
  });

  router.post('/discover', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const validation = validateCreateConnectionRequest(req.body);
    if (!validation.ok) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Connection configuration failed validation.',
          details: validation.errors,
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    if (
      validation.value.databaseType !== 'mysql' &&
      validation.value.databaseType !== 'postgresql'
    ) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'UNSUPPORTED_DATABASE_TYPE',
          message: 'Schema discovery is only supported for MySQL and PostgreSQL sources.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    try {
      const result = await dispatcher.dispatchDiscoverSchema(validation.value, correlationId);
      if (!result.success) {
        const status = result.errorCode === 'AGENT_UNAUTHORIZED' ? 403 : 422;
        const body: ApiErrorResponse = {
          success: false,
          error: {
            code: result.errorCode ?? 'DB_DISCOVERY_FAILED',
            message: result.message ?? 'Schema discovery failed.',
          },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(status).json(body);
        return;
      }

      const body: ApiResponse<AgentDiscoverSchemaResult> = {
        success: true,
        data: result,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      if (err instanceof AgentDispatchError) {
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
        error: { code: 'INTERNAL_ERROR', message: 'Unexpected error during schema discovery.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(500).json(body);
    }
  });

  router.post('/:id/test', (_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'CONNECTION_NOT_FOUND',
        message:
          'Saved connection persistence is not wired yet. Use POST /api/v1/connections/test.',
      },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.status(404).json(body);
  });

  router.post('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const validation = validateCreateConnectionRequest(req.body);
    if (!validation.ok) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Connection configuration failed validation.',
          details: validation.errors,
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    const auth = getAuthContext(res.locals);
    const clientId = auth?.clientId ?? 'local-client';
    const actorId = auth?.userId ?? 'local-admin';
    try {
      const created = await connectionRegistry.createConnection(
        validation.value,
        clientId,
        actorId,
        correlationId,
      );
      const body: ApiResponse<ConnectionResponseDto> = {
        success: true,
        data: created,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(body);
    } catch (err) {
      if (err instanceof ConnectionRegistryError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      throw err;
    }
  });

  router.get('/:id', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    try {
      const found = await connectionRegistry.getConnection(
        String(req.params['id'] ?? '').trim(),
        auth?.clientId,
      );
      res.json({
        success: true,
        data: found,
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
    } catch (err) {
      if (err instanceof ConnectionRegistryError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      throw err;
    }
  });

  router.patch('/:id', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    const payload = req.body as {
      name?: string;
      agentId?: string;
      host?: string;
      port?: number;
      version?: number;
    };
    try {
      const updated = await connectionRegistry.updateConnection(
        String(req.params['id'] ?? '').trim(),
        {
          name: payload.name,
          agentId: payload.agentId,
          host: payload.host,
          port: payload.port,
          expectedVersion: typeof payload.version === 'number' ? payload.version : undefined,
        },
        auth?.clientId,
        auth?.userId ?? 'local-admin',
        correlationId,
      );
      res.json({
        success: true,
        data: updated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
    } catch (err) {
      if (err instanceof ConnectionRegistryError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      throw err;
    }
  });

  router.post('/:id/rotate-secret', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    try {
      const rotated = await connectionRegistry.rotateSecret(
        String(req.params['id'] ?? '').trim(),
        auth?.clientId,
        auth?.userId ?? 'local-admin',
        correlationId,
      );
      res.json({
        success: true,
        data: rotated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
    } catch (err) {
      if (err instanceof ConnectionRegistryError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      throw err;
    }
  });

  router.post('/:id/archive', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const auth = getAuthContext(res.locals);
    try {
      const archived = await connectionRegistry.archiveConnection(
        String(req.params['id'] ?? '').trim(),
        auth?.clientId,
        auth?.userId ?? 'local-admin',
        correlationId,
      );
      res.json({
        success: true,
        data: archived,
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
    } catch (err) {
      if (err instanceof ConnectionRegistryError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      throw err;
    }
  });

  return router;
}
