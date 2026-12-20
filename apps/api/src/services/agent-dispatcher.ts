import { randomUUID } from 'node:crypto';
import type {
  AgentCommandResult,
  AgentDiscoverSchemaCommand,
  AgentDiscoverSchemaResult,
  AgentPendingCommand,
  AgentTestConnectionCommand,
  AgentTestConnectionResult,
  CreateConnectionRequest,
  EncryptedCredentialEnvelope,
} from '@databridge/shared';
import type { DdlStatement } from '@databridge/schema-converter';
import type { AgentCommandLedger } from './agent-command-ledger.js';
import { encryptTransientPassword } from './crypto.js';

export interface AgentExecuteMigrationCommand {
  readonly commandId: string;
  readonly type: 'EXECUTE_MIGRATION';
  readonly executionId: string;
  readonly migrationId: string;
  readonly planVersion: number;
  readonly planFingerprint: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly batchSize: number;
  readonly orderedTableIds: readonly string[];
  readonly tableColumns: Readonly<Record<string, readonly string[]>>;
  readonly ddlStatements: readonly DdlStatement[];
  readonly source: {
    readonly databaseType: 'mysql' | 'postgresql';
    readonly host: string;
    readonly port: number;
    readonly databaseName: string;
    readonly username: string;
    readonly sslMode: 'disable' | 'require' | 'verify-full';
    readonly encryptedCredentials: EncryptedCredentialEnvelope;
  };
  readonly target: {
    readonly databaseType: 'postgresql';
    readonly host: string;
    readonly port: number;
    readonly databaseName: string;
    readonly username: string;
    readonly sslMode: 'disable' | 'require' | 'verify-full';
    readonly encryptedCredentials: EncryptedCredentialEnvelope;
  };
  readonly expiresAt: string;
}

export type QueuedAgentCommand = AgentPendingCommand | AgentExecuteMigrationCommand;

interface AgentHeartbeat {
  readonly agentId: string;
  readonly projectId: string;
  readonly version: string;
  readonly lastSeenMs: number;
}

interface PendingCommandEntry {
  readonly command: AgentPendingCommand;
  readonly timer: NodeJS.Timeout;
  readonly resolve: (result: AgentCommandResult) => void;
  readonly reject: (err: AgentDispatchError) => void;
}

export type AgentDispatchErrorCode = 'AGENT_UNAVAILABLE' | 'AGENT_UNAUTHORIZED' | 'TIMEOUT';

export class AgentDispatchError extends Error {
  readonly code: AgentDispatchErrorCode;
  readonly statusCode: number;

  constructor(code: AgentDispatchErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'AgentDispatchError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * In-memory authenticated agent command dispatcher for TEST_CONNECTION,
 * DISCOVER_SCHEMA, and Phase 4 EXECUTE_MIGRATION commands.
 * Passwords are encrypted with AES-256-GCM strictly in memory and never persisted or logged.
 */
export class AgentDispatcher {
  private readonly heartbeats = new Map<string, AgentHeartbeat>();
  private readonly queues = new Map<string, QueuedAgentCommand[]>();
  private readonly pending = new Map<string, PendingCommandEntry>();

  constructor(
    private readonly sharedToken: string,
    private readonly heartbeatTtlMs: number,
    private readonly commandTimeoutMs: number,
    private readonly commandLedger?: AgentCommandLedger,
  ) {
    if (process.env['NODE_ENV'] === 'production' && !this.commandLedger) {
      throw new Error('AgentCommandLedger is required for AgentDispatcher in production mode.');
    }
  }

  recordHeartbeat(agentId: string, projectId: string, version: string): void {
    this.heartbeats.set(agentId, {
      agentId,
      projectId,
      version,
      lastSeenMs: Date.now(),
    });
  }

  pollNextCommand(agentId: string, projectId: string): QueuedAgentCommand | null {
    const queueKey = this.queueKey(agentId, projectId);
    const queue = this.queues.get(queueKey);
    if (!queue || queue.length === 0) {
      return null;
    }
    const next = queue.shift() ?? null;
    if (queue.length === 0) {
      this.queues.delete(queueKey);
    }
    return next;
  }

  completeCommand(result: AgentCommandResult): boolean {
    const entry = this.pending.get(result.commandId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pending.delete(result.commandId);
    if (this.commandLedger) {
      void this.commandLedger
        .acknowledgeCommand(
          result.commandId,
          entry.command.agentId,
          entry.command.projectId,
          result.success ? 'SUCCEEDED' : 'FAILED',
          {
            ...(result.errorCode ? { code: result.errorCode } : {}),
            ...(result.message ? { message: result.message } : {}),
          },
        )
        .catch(() => {});
    }
    entry.resolve(result);
    return true;
  }

  async dispatchTestConnection(
    request: CreateConnectionRequest,
    correlationId: string,
  ): Promise<AgentTestConnectionResult> {
    this.assertAgentEligible(request.agentId, request.projectId);
    const commandId = randomUUID();
    const command: AgentTestConnectionCommand = {
      commandId,
      type: 'TEST_CONNECTION',
      correlationId,
      projectId: request.projectId,
      agentId: request.agentId,
      connectionId: `draft-${commandId}`,
      databaseType: request.databaseType,
      host: request.config.host,
      port: request.config.port,
      databaseName: request.config.databaseName,
      username: request.config.username,
      sslMode: request.config.sslMode,
      ...(request.config.oracle ? { oracle: request.config.oracle } : {}),
      secretRef: { provider: 'local-env', key: 'ephemeral-draft-test' },
      expiresAt: new Date(Date.now() + this.commandTimeoutMs).toISOString(),
      encryptedCredentials: encryptTransientPassword(request.secret.password, this.sharedToken),
    };

    return (await this.enqueueAndWait(command)) as AgentTestConnectionResult;
  }

  async dispatchDiscoverSchema(
    request: CreateConnectionRequest,
    correlationId: string,
  ): Promise<AgentDiscoverSchemaResult> {
    this.assertAgentEligible(request.agentId, request.projectId);
    const commandId = randomUUID();
    const command: AgentDiscoverSchemaCommand = {
      commandId,
      type: 'DISCOVER_SCHEMA',
      correlationId,
      projectId: request.projectId,
      agentId: request.agentId,
      connectionId: `draft-${commandId}`,
      databaseType: request.databaseType,
      host: request.config.host,
      port: request.config.port,
      databaseName: request.config.databaseName,
      username: request.config.username,
      sslMode: request.config.sslMode,
      secretRef: { provider: 'local-env', key: 'ephemeral-draft-discovery' },
      expiresAt: new Date(Date.now() + this.commandTimeoutMs).toISOString(),
      encryptedCredentials: encryptTransientPassword(request.secret.password, this.sharedToken),
    };

    return (await this.enqueueAndWait(command)) as AgentDiscoverSchemaResult;
  }

  enqueueMigrationExecution(input: {
    executionId: string;
    migrationId: string;
    planVersion: number;
    planFingerprint: string;
    projectId: string;
    agentId: string;
    batchSize: number;
    orderedTableIds: readonly string[];
    tableColumns: Readonly<Record<string, readonly string[]>>;
    ddlStatements: readonly DdlStatement[];
    source: {
      databaseType: 'mysql' | 'postgresql';
      host: string;
      port: number;
      databaseName: string;
      username: string;
      password: string;
      sslMode: 'disable' | 'require' | 'verify-full';
    };
    target: {
      databaseType: 'postgresql';
      host: string;
      port: number;
      databaseName: string;
      username: string;
      password: string;
      sslMode: 'disable' | 'require' | 'verify-full';
    };
  }): string {
    this.assertAgentEligible(input.agentId, input.projectId);
    const commandId = randomUUID();
    const command: AgentExecuteMigrationCommand = {
      commandId,
      type: 'EXECUTE_MIGRATION',
      executionId: input.executionId,
      migrationId: input.migrationId,
      planVersion: input.planVersion,
      planFingerprint: input.planFingerprint,
      projectId: input.projectId,
      agentId: input.agentId,
      batchSize: input.batchSize,
      orderedTableIds: input.orderedTableIds,
      tableColumns: input.tableColumns,
      ddlStatements: input.ddlStatements,
      source: {
        databaseType: input.source.databaseType,
        host: input.source.host,
        port: input.source.port,
        databaseName: input.source.databaseName,
        username: input.source.username,
        sslMode: input.source.sslMode,
        encryptedCredentials: encryptTransientPassword(input.source.password, this.sharedToken),
      },
      target: {
        databaseType: 'postgresql',
        host: input.target.host,
        port: input.target.port,
        databaseName: input.target.databaseName,
        username: input.target.username,
        sslMode: input.target.sslMode,
        encryptedCredentials: encryptTransientPassword(input.target.password, this.sharedToken),
      },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const queueKey = this.queueKey(input.agentId, input.projectId);
    const existingQueue = this.queues.get(queueKey) ?? [];
    existingQueue.push(command);
    this.queues.set(queueKey, existingQueue);
    this.persistDispatchedCommand(
      commandId,
      'EXECUTE_APPROVED_PLAN',
      input.agentId,
      input.projectId,
      input.executionId,
    );
    return commandId;
  }

  private persistDispatchedCommand(
    commandId: string,
    commandType: string,
    agentId: string,
    projectId: string,
    correlationId: string,
  ): void {
    if (!this.commandLedger) return;
    void this.commandLedger
      .createCommand({
        commandType,
        agentId,
        clientId: 'local-client',
        projectId,
        correlationId: `${correlationId}:${commandId}`,
        ttlMs: this.commandTimeoutMs,
      })
      .catch(() => {});
  }

  private assertAgentEligible(agentId: string, projectId: string): void {
    const heartbeat = this.heartbeats.get(agentId);
    if (!heartbeat || Date.now() - heartbeat.lastSeenMs > this.heartbeatTtlMs) {
      throw new AgentDispatchError(
        'AGENT_UNAVAILABLE',
        `Assigned agent "${agentId}" is offline or unreachable. Start the self-hosted agent and retry.`,
        503,
      );
    }
    if (heartbeat.projectId !== projectId) {
      throw new AgentDispatchError(
        'AGENT_UNAUTHORIZED',
        `Agent "${agentId}" is not authorized for project "${projectId}".`,
        403,
      );
    }
  }

  private enqueueAndWait(command: AgentPendingCommand): Promise<AgentCommandResult> {
    const queueKey = this.queueKey(command.agentId, command.projectId);
    const existingQueue = this.queues.get(queueKey) ?? [];
    existingQueue.push(command);
    this.queues.set(queueKey, existingQueue);
    this.persistDispatchedCommand(
      command.commandId,
      command.type,
      command.agentId,
      command.projectId,
      command.correlationId,
    );

    return new Promise<AgentCommandResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.commandId);
        const q = this.queues.get(queueKey);
        if (q) {
          const filtered = q.filter((item) => item.commandId !== command.commandId);
          if (filtered.length > 0) {
            this.queues.set(queueKey, filtered);
          } else {
            this.queues.delete(queueKey);
          }
        }
        reject(
          new AgentDispatchError(
            'TIMEOUT',
            'Operation timed out waiting for the self-hosted agent response.',
            504,
          ),
        );
      }, this.commandTimeoutMs);

      this.pending.set(command.commandId, { command, timer, resolve, reject });
    });
  }

  private queueKey(agentId: string, projectId: string): string {
    return `${projectId}::${agentId}`;
  }
}
