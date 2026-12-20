import type { AgentCommandResult, ApiErrorResponse, ApiResponse } from '@databridge/shared';
import express, { type Router } from 'express';
import { extractSessionToken } from '../middleware/auth.js';
import type { AgentDispatcher } from '../services/agent-dispatcher.js';
import { AgentRegistryError, type AgentRegistryService } from '../services/agent-registry.js';
import { verifyBearerToken } from '../services/crypto.js';
import type {
  DdlExecutionOutcome,
  ExecutionState,
  MigrationExecutionStore,
  TableTransferMetrics,
  TableValidationResult,
} from '../services/execution-store.js';

interface AuthenticatedAgentPrincipal {
  readonly agentId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly authMode: 'per-agent' | 'shared-token';
}

export function createAgentGatewayRouter(
  dispatcher: AgentDispatcher,
  executionStore: MigrationExecutionStore,
  sharedToken: string,
  agentRegistry?: AgentRegistryService,
): Router {
  const router = express.Router();

  router.use(async (req, res, next) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const rawBearer = extractSessionToken(req.header('authorization'));

    // Explicitly forbid human user session tokens on machine-to-machine gateway routes.
    if (rawBearer?.startsWith('dbses_')) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'AGENT_UNAUTHORIZED',
          message: 'User session tokens cannot authenticate agent gateway endpoints.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(401).json(body);
      return;
    }

    const headerAgentId = req.header('x-agent-id')?.trim();
    if (headerAgentId && rawBearer && agentRegistry) {
      try {
        const doc = await agentRegistry.authenticateAgent(headerAgentId, rawBearer);
        const principal: AuthenticatedAgentPrincipal = {
          agentId: doc.agentId,
          clientId: doc.clientId,
          projectId: doc.projectId,
          authMode: 'per-agent',
        };
        res.locals['agentPrincipal'] = principal;
        next();
        return;
      } catch (err) {
        const status = err instanceof AgentRegistryError ? err.statusCode : 401;
        const code = err instanceof AgentRegistryError ? err.code : 'AGENT_UNAUTHORIZED';
        const message =
          err instanceof AgentRegistryError ? err.message : 'Invalid agent authentication.';
        const body: ApiErrorResponse = {
          success: false,
          error: { code, message },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(status).json(body);
        return;
      }
    }

    // Legacy shared-token path (disabled if per-agent header is supplied or in production without token).
    if (verifyBearerToken(req.header('authorization'), sharedToken)) {
      res.locals['agentPrincipal'] = {
        agentId: '',
        clientId: '',
        projectId: '',
        authMode: 'shared-token',
      } satisfies AuthenticatedAgentPrincipal;
      next();
      return;
    }

    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'AGENT_UNAUTHORIZED',
        message: 'Invalid or missing agent authentication token.',
      },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.status(401).json(body);
  });

  router.post('/poll', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const principal = res.locals['agentPrincipal'] as AuthenticatedAgentPrincipal | undefined;
    const payload = req.body as { agentId?: unknown; projectId?: unknown; version?: unknown };
    const bodyAgentId = typeof payload.agentId === 'string' ? payload.agentId.trim() : '';
    const bodyProjectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
    const version = typeof payload.version === 'string' ? payload.version.trim() : 'unknown';

    // When authenticated via per-agent credential, caller cannot spoof another agentId/projectId.
    if (principal?.authMode === 'per-agent') {
      if (
        (bodyAgentId && bodyAgentId !== principal.agentId) ||
        (bodyProjectId && bodyProjectId !== principal.projectId)
      ) {
        const body: ApiErrorResponse = {
          success: false,
          error: {
            code: 'AGENT_SCOPE_MISMATCH',
            message: 'Caller identity does not match authenticated agent scope.',
          },
          meta: { correlationId, timestamp: new Date().toISOString() },
        };
        res.status(403).json(body);
        return;
      }
    }

    const agentId = principal?.authMode === 'per-agent' ? principal.agentId : bodyAgentId;
    const projectId = principal?.authMode === 'per-agent' ? principal.projectId : bodyProjectId;

    if (!agentId || !projectId) {
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'agentId and projectId are required.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    dispatcher.recordHeartbeat(agentId, projectId, version);
    const command = dispatcher.pollNextCommand(agentId, projectId);
    const body: ApiResponse<{ command: typeof command }> = {
      success: true,
      data: { command },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(body);
  });

  router.post('/results', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const result = req.body as Partial<AgentCommandResult>;
    if (!result.commandId || typeof result.success !== 'boolean') {
      const body: ApiErrorResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid agent result payload.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(body);
      return;
    }

    const accepted = dispatcher.completeCommand(result as AgentCommandResult);
    const body: ApiResponse<{ accepted: boolean }> = {
      success: true,
      data: { accepted },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(body);
  });

  router.post('/progress', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body = req.body as {
      executionId?: string;
      state?: ExecutionState;
      ddlOutcomes?: DdlExecutionOutcome[];
      tables?: TableTransferMetrics[];
      validationResults?: TableValidationResult[];
      event?: { level: 'INFO' | 'WARNING' | 'ERROR'; stage: ExecutionState; message: string };
      errorMessage?: string | null;
      completed?: boolean;
    };

    if (!body.executionId) {
      const err: ApiErrorResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'executionId is required.' },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(400).json(err);
      return;
    }

    const updated = executionStore.applyProgressUpdate({
      executionId: body.executionId,
      ...(body.state ? { state: body.state } : {}),
      ...(body.ddlOutcomes ? { ddlOutcomes: body.ddlOutcomes } : {}),
      ...(body.tables ? { tables: body.tables } : {}),
      ...(body.validationResults ? { validationResults: body.validationResults } : {}),
      ...(body.event ? { event: body.event } : {}),
      ...(body.errorMessage !== undefined ? { errorMessage: body.errorMessage } : {}),
      ...(body.completed !== undefined ? { completed: body.completed } : {}),
    });

    const response: ApiResponse<{ pauseRequested: boolean; cancelRequested: boolean }> = {
      success: true,
      data: {
        pauseRequested: updated?.pauseRequested ?? false,
        cancelRequested: updated?.cancelRequested ?? false,
      },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.json(response);
  });

  return router;
}
