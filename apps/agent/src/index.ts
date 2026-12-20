import { runApprovedMigration, type ExecutionDdlStatement } from '@databridge/database-adapters';
import {
  API_BASE_PATH,
  PLATFORM_NAME,
  PLATFORM_VERSION,
  type AgentPendingCommand,
  type ApiResponse,
  type EncryptedCredentialEnvelope,
} from '@databridge/shared';
import { executeAgentCommand } from './command-handler.js';
import { loadAgentConfig, type AgentConfig } from './config.js';
import { decryptTransientPassword, isDestinationAllowed } from './security.js';

interface ExecuteMigrationCommand {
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
  readonly ddlStatements: readonly ExecutionDdlStatement[];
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

type PolledCommand = AgentPendingCommand | ExecuteMigrationCommand;

interface PollResponseData {
  readonly command: PolledCommand | null;
}

async function pollOnce(config: AgentConfig): Promise<PolledCommand | null> {
  const response = await fetch(`${config.controlPlaneUrl}${API_BASE_PATH}/agent-gateway/poll`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.sharedToken}`,
    },
    body: JSON.stringify({
      agentId: config.agentId,
      projectId: config.projectId,
      version: PLATFORM_VERSION,
    }),
  });

  if (!response.ok) {
    throw new Error(`Gateway poll failed with status ${response.status}`);
  }

  const envelope = (await response.json()) as ApiResponse<PollResponseData>;
  return envelope.data.command;
}

async function submitResult(config: AgentConfig, result: unknown): Promise<void> {
  const response = await fetch(`${config.controlPlaneUrl}${API_BASE_PATH}/agent-gateway/results`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.sharedToken}`,
    },
    body: JSON.stringify(result),
  });
  if (!response.ok) {
    throw new Error(`Gateway result submission failed with status ${response.status}`);
  }
}

async function pushProgress(
  config: AgentConfig,
  payload: Record<string, unknown>,
): Promise<{ pauseRequested: boolean; cancelRequested: boolean }> {
  const response = await fetch(`${config.controlPlaneUrl}${API_BASE_PATH}/agent-gateway/progress`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.sharedToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    return { pauseRequested: false, cancelRequested: false };
  }
  const json = (await response.json()) as ApiResponse<{
    pauseRequested: boolean;
    cancelRequested: boolean;
  }>;
  return json.data;
}

async function handleExecuteMigration(
  command: ExecuteMigrationCommand,
  config: AgentConfig,
): Promise<void> {
  if (command.agentId !== config.agentId || command.projectId !== config.projectId) {
    await pushProgress(config, {
      executionId: command.executionId,
      state: 'FAILED',
      errorMessage: 'Command scope does not match this agent identity and project.',
      completed: true,
    });
    return;
  }

  const expiresAtMs = Date.parse(command.expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
    await pushProgress(config, {
      executionId: command.executionId,
      state: 'FAILED',
      errorMessage: 'Execution command expired before start and was rejected.',
      completed: true,
    });
    return;
  }

  const srcCheck = isDestinationAllowed(command.source.host, config.allowedHosts);
  const tgtCheck = isDestinationAllowed(command.target.host, config.allowedHosts);
  if (!srcCheck.allowed || !tgtCheck.allowed) {
    await pushProgress(config, {
      executionId: command.executionId,
      state: 'FAILED',
      errorMessage: !srcCheck.allowed
        ? srcCheck.reason
        : !tgtCheck.allowed
          ? tgtCheck.reason
          : 'Blocked',
      completed: true,
    });
    return;
  }

  let sourcePassword: string;
  let targetPassword: string;
  try {
    sourcePassword = decryptTransientPassword(
      command.source.encryptedCredentials,
      config.sharedToken,
    );
    targetPassword = decryptTransientPassword(
      command.target.encryptedCredentials,
      config.sharedToken,
    );
  } catch {
    await pushProgress(config, {
      executionId: command.executionId,
      state: 'FAILED',
      errorMessage: 'Agent could not decrypt transient execution credentials.',
      completed: true,
    });
    return;
  }

  await runApprovedMigration({
    executionId: command.executionId,
    source: {
      databaseType: command.source.databaseType,
      host: command.source.host,
      port: command.source.port,
      databaseName: command.source.databaseName,
      username: command.source.username,
      password: sourcePassword,
      sslMode: command.source.sslMode,
    },
    target: {
      databaseType: 'postgresql',
      host: command.target.host,
      port: command.target.port,
      databaseName: command.target.databaseName,
      username: command.target.username,
      password: targetPassword,
      sslMode: command.target.sslMode,
    },
    orderedTableIds: command.orderedTableIds,
    tableColumns: command.tableColumns,
    ddlStatements: command.ddlStatements,
    batchSize: command.batchSize,
    callbacks: {
      onProgress: (update) => pushProgress(config, { executionId: command.executionId, ...update }),
    },
  });
}

async function main(): Promise<void> {
  const config = loadAgentConfig();
  let stopped = false;

  const stop = (signal: string) => {
    console.log(`[databridge-agent] Received ${signal}, stopping poll loop...`);
    stopped = true;
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  console.log(
    `[databridge-agent] ${PLATFORM_NAME} v${PLATFORM_VERSION} online ` +
      `(agentId=${config.agentId}, projectId=${config.projectId}, controlPlane=${config.controlPlaneUrl})`,
  );

  while (!stopped) {
    try {
      const command = await pollOnce(config);
      if (command) {
        console.log(
          `[databridge-agent] Executing ${command.type} (commandId=${command.commandId})`,
        );
        if (command.type === 'EXECUTE_MIGRATION') {
          await handleExecuteMigration(command, config);
          console.log(
            `[databridge-agent] Completed EXECUTE_MIGRATION (executionId=${command.executionId})`,
          );
        } else {
          const result = await executeAgentCommand(command, config);
          await submitResult(config, result);
          console.log(
            `[databridge-agent] Completed ${command.type} (commandId=${command.commandId}, success=${result.success}, durationMs=${result.durationMs})`,
          );
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[databridge-agent] Control plane unreachable: ${message}`);
    }

    if (!stopped) {
      await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
    }
  }
}

void main();
