import type { AgentCommandResult, ApiErrorResponse, ApiResponse } from '@databridge/shared';
import express, { type Router } from 'express';
import type { AgentDispatcher } from '../services/agent-dispatcher.js';
import { verifyBearerToken } from '../services/crypto.js';
import type {
  DdlExecutionOutcome,
  ExecutionState,
  MigrationExecutionStore,
  TableTransferMetrics,
  TableValidationResult,
} from '../services/execution-store.js';

export function createAgentGatewayRouter(
  dispatcher: AgentDispatcher,
  executionStore: MigrationExecutionStore,
  sharedToken: string,
): Router {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!verifyBearerToken(req.header('authorization'), sharedToken)) {
      const correlationId = String(res.locals['correlationId'] ?? '');
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'AGENT_UNAUTHORIZED',
          message: 'Invalid or missing agent authentication token.',
        },
        meta: { correlationId, timestamp: new Date().toISOString() },
      };
      res.status(401).json(body);
      return;
    }
    next();
  });

  router.post('/poll', (req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const payload = req.body as { agentId?: unknown; projectId?: unknown; version?: unknown };
    const agentId = typeof payload.agentId === 'string' ? payload.agentId.trim() : '';
    const projectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
    const version = typeof payload.version === 'string' ? payload.version.trim() : 'unknown';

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
