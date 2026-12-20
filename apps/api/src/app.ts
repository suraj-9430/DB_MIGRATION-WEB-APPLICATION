import {
  API_BASE_PATH,
  PLATFORM_NAME,
  PLATFORM_VERSION,
  SUPPORTED_SOURCE_DATABASES,
  SUPPORTED_TARGET_DATABASES,
  type ApiErrorResponse,
  type ApiResponse,
} from '@databridge/shared';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ApiConfig } from './config.js';
import { checkMongoHealth, type MongoHealthStatus } from './db/mongodb.js';
import { attachAuthContext } from './middleware/auth.js';
import { correlationIdMiddleware } from './middleware/correlation-id.js';
import { errorHandler } from './middleware/error-handler.js';
import { requestLoggerMiddleware } from './middleware/request-logger.js';
import { createAgentGatewayRouter } from './routes/agent-gateway.routes.js';
import { createAgentsRouter } from './routes/agents.routes.js';
import { createAuditRouter } from './routes/audit.routes.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createClientsRouter } from './routes/clients.routes.js';
import { createConnectionsRouter } from './routes/connections.routes.js';
import { createMigrationsRouter } from './routes/migrations.routes.js';
import { createProjectsRouter } from './routes/projects.routes.js';
import { createSchemaPlanRouter } from './routes/schema-plan.routes.js';
import { AgentDispatcher } from './services/agent-dispatcher.js';
import { AgentRegistryService } from './services/agent-registry.js';
import { AuthService } from './services/auth-service.js';
import { ConnectionRegistryService } from './services/connection-registry.js';
import { MigrationExecutionStore } from './services/execution-store.js';
import { SchemaPlanStore } from './services/plan-store.js';
import { TenantService } from './services/tenant-service.js';

export function createApp(config: ApiConfig): Express {
  const app = express();
  const dispatcher = new AgentDispatcher(
    config.agentSharedToken,
    config.agentHeartbeatTtlMs,
    config.agentCommandTimeoutMs,
  );
  const authService = new AuthService();
  const tenantService = new TenantService();
  const connectionRegistry = new ConnectionRegistryService();
  const agentRegistry = new AgentRegistryService();
  const planStore = new SchemaPlanStore();
  const executionStore = new MigrationExecutionStore();

  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(correlationIdMiddleware);
  app.use(requestLoggerMiddleware);
  app.use(attachAuthContext(authService));

  app.get('/health', async (_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const metadataStore = await checkMongoHealth();
    const body: ApiResponse<{
      status: string;
      service: string;
      version: string;
      metadataStore: MongoHealthStatus;
    }> = {
      success: true,
      data: {
        status: 'ok',
        service: 'databridge-api',
        version: PLATFORM_VERSION,
        metadataStore,
      },
      meta: {
        correlationId,
        timestamp: new Date().toISOString(),
      },
    };
    res.json(body);
  });

  app.get(API_BASE_PATH, (_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body: ApiResponse<{
      name: string;
      version: string;
      supportedSources: readonly string[];
      supportedTargets: readonly string[];
      phase: string;
    }> = {
      success: true,
      data: {
        name: PLATFORM_NAME,
        version: PLATFORM_VERSION,
        supportedSources: SUPPORTED_SOURCE_DATABASES,
        supportedTargets: SUPPORTED_TARGET_DATABASES,
        phase: 'phase-2-connection-testing',
      },
      meta: {
        correlationId,
        timestamp: new Date().toISOString(),
      },
    };
    res.json(body);
  });

  app.get(`${API_BASE_PATH}/health/ready`, async (_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const metadataStore = await checkMongoHealth();
    const ready = metadataStore.provider === 'in-memory' || metadataStore.connected;
    const body: ApiResponse<{ ready: boolean; metadataStore: MongoHealthStatus }> = {
      success: true,
      data: { ready, metadataStore },
      meta: { correlationId, timestamp: new Date().toISOString() },
    };
    res.status(ready ? 200 : 503).json(body);
  });

  app.use(`${API_BASE_PATH}/auth`, createAuthRouter(authService));
  app.use(`${API_BASE_PATH}/clients`, createClientsRouter(tenantService));
  app.use(`${API_BASE_PATH}/projects`, createProjectsRouter(tenantService));
  app.use(`${API_BASE_PATH}/audit-events`, createAuditRouter(tenantService));
  app.use(`${API_BASE_PATH}/agents`, createAgentsRouter(agentRegistry));
  app.use(`${API_BASE_PATH}/connections`, createConnectionsRouter(dispatcher, connectionRegistry));
  app.use(`${API_BASE_PATH}/schema-plan`, createSchemaPlanRouter(planStore));
  app.use(
    `${API_BASE_PATH}/migrations`,
    createMigrationsRouter(planStore, executionStore, dispatcher),
  );
  app.use(
    `${API_BASE_PATH}/agent-gateway`,
    createAgentGatewayRouter(dispatcher, executionStore, config.agentSharedToken),
  );

  app.use((_req, res) => {
    const correlationId = String(res.locals['correlationId'] ?? '');
    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found',
      },
      meta: {
        correlationId,
        timestamp: new Date().toISOString(),
      },
    };
    res.status(404).json(body);
  });

  app.use(errorHandler);

  return app;
}
