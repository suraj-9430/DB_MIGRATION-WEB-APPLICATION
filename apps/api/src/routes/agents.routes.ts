import type {
  AgentHeartbeatRequest,
  ApiErrorResponse,
  ApiResponse,
  CreateEnrollmentTokenRequest,
  EnrollAgentRequest,
} from '@databridge/shared';
import express, { type Response, type Router } from 'express';
import { AgentCommandError, AgentCommandLedger } from '../services/agent-command-ledger.js';
import { AgentRegistryError, type AgentRegistryService } from '../services/agent-registry.js';

function sendRegistryError(res: Response, correlationId: string, err: unknown): void {
  if (err instanceof AgentRegistryError) {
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
    error: { code: 'INTERNAL_ERROR', message: 'Unexpected agent registry error.' },
    meta: { correlationId, timestamp: new Date().toISOString() },
  };
  res.status(500).json(body);
}

function extractBearerSecret(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function createAgentsRouter(
  registry: AgentRegistryService,
  commandLedger: AgentCommandLedger = new AgentCommandLedger(),
): Router {
  const router = express.Router();

  router.post('/enrollment-tokens', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const payload = req.body as Partial<CreateEnrollmentTokenRequest>;
      const actorId = String(req.header('x-actor-id') ?? 'local-admin').trim() || 'local-admin';
      const created = await registry.createEnrollmentToken(
        payload as CreateEnrollmentTokenRequest,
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
      sendRegistryError(res, correlationId, err);
    }
  });

  router.post('/enroll', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const payload = req.body as Partial<EnrollAgentRequest>;
      const enrolled = await registry.enrollAgent(payload as EnrollAgentRequest, correlationId);
      const body: ApiResponse<typeof enrolled> = {
        success: true,
        data: enrolled,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(201).json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.get('/', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const projectId =
        typeof req.query['projectId'] === 'string' ? req.query['projectId'] : undefined;
      const agents = await registry.listAgents(projectId);
      const body: ApiResponse<{ agents: typeof agents }> = {
        success: true,
        data: { agents },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.get('/:agentId', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const agentId = String(req.params['agentId'] ?? '').trim();
      const agent = await registry.getAgent(agentId);
      if (!agent) {
        const errBody: ApiErrorResponse = {
          success: false,
          error: { code: 'AGENT_NOT_FOUND', message: `Agent "${agentId}" not found.` },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(404).json(errBody);
        return;
      }
      const body: ApiResponse<typeof agent> = {
        success: true,
        data: agent,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.post('/:agentId/heartbeat', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const secret = extractBearerSecret(req.header('authorization'));
    if (!secret) {
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'AGENT_UNAUTHORIZED', message: 'Missing agent bearer credential.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(401).json(body);
      return;
    }

    try {
      const agentId = String(req.params['agentId'] ?? '').trim();
      const payload = req.body as Partial<AgentHeartbeatRequest>;
      const updated = await registry.recordHeartbeat(
        agentId,
        secret,
        payload as AgentHeartbeatRequest,
        correlationId,
      );
      const body: ApiResponse<typeof updated> = {
        success: true,
        data: updated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.post('/:agentId/rotate-credential', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const agentId = String(req.params['agentId'] ?? '').trim();
      const actorId = String(req.header('x-actor-id') ?? 'local-admin').trim() || 'local-admin';
      const rotated = await registry.rotateCredential(agentId, actorId, correlationId);
      const body: ApiResponse<typeof rotated> = {
        success: true,
        data: rotated,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.post('/:agentId/revoke', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    try {
      const agentId = String(req.params['agentId'] ?? '').trim();
      const actorId = String(req.header('x-actor-id') ?? 'local-admin').trim() || 'local-admin';
      const reason =
        typeof (req.body as { reason?: unknown } | undefined)?.reason === 'string'
          ? (req.body as { reason: string }).reason
          : undefined;
      const revoked = await registry.revokeAgent(agentId, reason, actorId, correlationId);
      const body: ApiResponse<typeof revoked> = {
        success: true,
        data: revoked,
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.json(body);
    } catch (err) {
      sendRegistryError(res, correlationId, err);
    }
  });

  router.get('/:agentId/commands', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const agentId = String(req.params['agentId'] ?? '').trim();
    const commands = await commandLedger.listCommandsForAgent(agentId);
    res.json({
      success: true,
      data: { commands },
      meta: { correlationId, timestamp: new Date().toISOString() },
    });
  });

  router.post('/:agentId/commands/:commandId/ack', async (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const secret = extractBearerSecret(req.header('authorization'));
    if (!secret) {
      res.status(401).json({
        success: false,
        error: { code: 'AGENT_UNAUTHORIZED', message: 'Missing agent bearer credential.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
      return;
    }
    try {
      const agentId = String(req.params['agentId'] ?? '').trim();
      const commandId = String(req.params['commandId'] ?? '').trim();
      const payload = req.body as {
        projectId?: string;
        status?: 'RECEIVED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
        resultCode?: string;
        resultMessage?: string;
      };
      const agent = await registry.authenticateAgent(agentId, secret, payload.projectId?.trim());
      const acked = await commandLedger.acknowledgeCommand(
        commandId,
        agent.agentId,
        agent.projectId,
        payload.status ?? 'RECEIVED',
        {
          ...(payload.resultCode ? { code: payload.resultCode } : {}),
          ...(payload.resultMessage ? { message: payload.resultMessage } : {}),
        },
      );
      res.json({
        success: true,
        data: acked,
        meta: { correlationId, timestamp: new Date().toISOString() },
      });
    } catch (err) {
      if (err instanceof AgentCommandError) {
        res.status(err.statusCode).json({
          success: false,
          error: { code: err.code, message: err.message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        });
        return;
      }
      sendRegistryError(res, correlationId, err);
    }
  });

  return router;
}
