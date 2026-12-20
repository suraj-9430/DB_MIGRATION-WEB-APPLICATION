import {
  MySQLAdapter,
  MySQLAdapterError,
  OracleAdapter,
  OracleAdapterError,
  PostgreSQLAdapter,
  PostgreSQLAdapterError,
} from '@databridge/database-adapters';
import type { SourceDatabaseAdapter } from '@databridge/migration-core';
import type {
  AgentCommandResult,
  AgentDiscoverSchemaCommand,
  AgentDiscoverSchemaResult,
  AgentPendingCommand,
  AgentTestConnectionCommand,
  AgentTestConnectionResult,
  DiscoveredForeignKeySummary,
  DiscoveredTableSummary,
} from '@databridge/shared';
import type { AgentConfig } from './config.js';
import { decryptTransientPassword, isDestinationAllowed } from './security.js';

export interface CommandExecutionDependencies {
  readonly testMySQL?: (command: AgentTestConnectionCommand, password: string) => Promise<void>;
  readonly testPostgreSQL?: (
    command: AgentTestConnectionCommand,
    password: string,
  ) => Promise<void>;
  readonly testOracle?: (command: AgentTestConnectionCommand, password: string) => Promise<void>;
}

async function defaultTestMySQL(
  command: AgentTestConnectionCommand,
  password: string,
): Promise<void> {
  const adapter = new MySQLAdapter({
    host: command.host,
    port: command.port,
    database: command.databaseName,
    user: command.username,
    password,
    sslMode: command.sslMode,
    connectTimeoutMillis: 8_000,
    queryTimeoutMillis: 8_000,
  });
  try {
    await adapter.testConnection();
  } finally {
    await adapter.close();
  }
}

async function defaultTestPostgreSQL(
  command: AgentTestConnectionCommand,
  password: string,
): Promise<void> {
  const adapter = new PostgreSQLAdapter({
    host: command.host,
    port: command.port,
    database: command.databaseName,
    user: command.username,
    password,
    ssl: { mode: command.sslMode },
    connectionTimeoutMillis: 8_000,
    queryTimeoutMillis: 8_000,
    statementTimeoutMillis: 8_000,
  });
  try {
    await adapter.testConnection();
  } finally {
    await adapter.close();
  }
}

async function defaultTestOracle(
  command: AgentTestConnectionCommand,
  password: string,
): Promise<void> {
  const adapter = new OracleAdapter({
    host: command.host,
    port: command.port,
    connectBy: command.oracle?.connectBy ?? 'SERVICE_NAME',
    identifier: command.oracle?.identifier ?? command.databaseName,
    user: command.username,
    password,
    sslMode: command.sslMode,
    connectTimeoutSeconds: 10,
  });
  try {
    await adapter.testConnection();
  } finally {
    await adapter.close();
  }
}

function testFailureResult(
  command: AgentTestConnectionCommand,
  startMs: number,
  errorCode: string,
  message: string,
): AgentTestConnectionResult {
  return {
    commandId: command.commandId,
    connectionId: command.connectionId,
    success: false,
    durationMs: Date.now() - startMs,
    errorCode,
    message,
    completedAt: new Date().toISOString(),
  };
}

function discoverFailureResult(
  command: AgentDiscoverSchemaCommand,
  startMs: number,
  errorCode: string,
  message: string,
): AgentDiscoverSchemaResult {
  return {
    commandId: command.commandId,
    connectionId: command.connectionId,
    success: false,
    durationMs: Date.now() - startMs,
    schemas: [],
    tables: [],
    errorCode,
    message,
    completedAt: new Date().toISOString(),
  };
}

export async function executeAgentCommand(
  command: AgentPendingCommand,
  config: AgentConfig,
  deps?: CommandExecutionDependencies,
): Promise<AgentCommandResult> {
  if (command.type === 'DISCOVER_SCHEMA') {
    return executeDiscoverSchemaCommand(command, config);
  }
  return executeTestConnectionCommand(command, config, deps);
}

export async function executeTestConnectionCommand(
  command: AgentTestConnectionCommand,
  config: AgentConfig,
  deps?: CommandExecutionDependencies,
): Promise<AgentTestConnectionResult> {
  const startMs = Date.now();

  if (command.type !== 'TEST_CONNECTION') {
    return testFailureResult(
      command,
      startMs,
      'COMMAND_REJECTED',
      'Unsupported agent command type.',
    );
  }

  if (command.agentId !== config.agentId || command.projectId !== config.projectId) {
    return testFailureResult(
      command,
      startMs,
      'AGENT_UNAUTHORIZED',
      'Command scope does not match this agent identity and project.',
    );
  }

  const expiresAtMs = Date.parse(command.expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
    return testFailureResult(
      command,
      startMs,
      'COMMAND_EXPIRED',
      'Connection test command expired.',
    );
  }

  const destinationCheck = isDestinationAllowed(command.host, config.allowedHosts);
  if (!destinationCheck.allowed) {
    return testFailureResult(command, startMs, 'DESTINATION_BLOCKED', destinationCheck.reason);
  }

  if (!command.encryptedCredentials) {
    return testFailureResult(
      command,
      startMs,
      'SECRET_UNAVAILABLE',
      'No credential envelope was supplied for the connection test.',
    );
  }

  let password: string;
  try {
    password = decryptTransientPassword(command.encryptedCredentials, config.sharedToken);
  } catch {
    return testFailureResult(
      command,
      startMs,
      'SECRET_RESOLUTION_FAILED',
      'Agent could not decrypt the transient credential envelope. Verify AGENT_SHARED_TOKEN matches the API.',
    );
  }

  const testMySQL = deps?.testMySQL ?? defaultTestMySQL;
  const testPostgreSQL = deps?.testPostgreSQL ?? defaultTestPostgreSQL;
  const testOracle = deps?.testOracle ?? defaultTestOracle;

  try {
    switch (command.databaseType) {
      case 'mysql':
        await testMySQL(command, password);
        break;
      case 'postgresql':
        await testPostgreSQL(command, password);
        break;
      case 'oracle':
        await testOracle(command, password);
        break;
      default:
        return testFailureResult(
          command,
          startMs,
          'UNSUPPORTED_DATABASE_TYPE',
          `Database type "${String(command.databaseType)}" is not supported.`,
        );
    }

    const label =
      command.databaseType === 'mysql'
        ? 'MySQL'
        : command.databaseType === 'postgresql'
          ? 'PostgreSQL'
          : 'Oracle';

    return {
      commandId: command.commandId,
      connectionId: command.connectionId,
      success: true,
      durationMs: Date.now() - startMs,
      message: `${label} connection established successfully.`,
      completedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (
      err instanceof MySQLAdapterError ||
      err instanceof PostgreSQLAdapterError ||
      err instanceof OracleAdapterError
    ) {
      return testFailureResult(command, startMs, `DB_${err.code}`, err.message);
    }
    return testFailureResult(
      command,
      startMs,
      'DB_CONNECTION_FAILED',
      'Database connection test failed due to an unexpected adapter error.',
    );
  }
}

export async function executeDiscoverSchemaCommand(
  command: AgentDiscoverSchemaCommand,
  config: AgentConfig,
): Promise<AgentDiscoverSchemaResult> {
  const startMs = Date.now();

  if (command.agentId !== config.agentId || command.projectId !== config.projectId) {
    return discoverFailureResult(
      command,
      startMs,
      'AGENT_UNAUTHORIZED',
      'Command scope does not match this agent identity and project.',
    );
  }

  const expiresAtMs = Date.parse(command.expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
    return discoverFailureResult(
      command,
      startMs,
      'COMMAND_EXPIRED',
      'Schema discovery command expired.',
    );
  }

  const destinationCheck = isDestinationAllowed(command.host, config.allowedHosts);
  if (!destinationCheck.allowed) {
    return discoverFailureResult(command, startMs, 'DESTINATION_BLOCKED', destinationCheck.reason);
  }

  if (!command.encryptedCredentials) {
    return discoverFailureResult(
      command,
      startMs,
      'SECRET_UNAVAILABLE',
      'No credential envelope was supplied for schema discovery.',
    );
  }

  let password: string;
  try {
    password = decryptTransientPassword(command.encryptedCredentials, config.sharedToken);
  } catch {
    return discoverFailureResult(
      command,
      startMs,
      'SECRET_RESOLUTION_FAILED',
      'Agent could not decrypt the transient credential envelope.',
    );
  }

  let adapter: SourceDatabaseAdapter;
  if (command.databaseType === 'mysql') {
    adapter = new MySQLAdapter({
      host: command.host,
      port: command.port,
      database: command.databaseName,
      user: command.username,
      password,
      sslMode: command.sslMode,
      connectTimeoutMillis: 8_000,
      queryTimeoutMillis: 12_000,
    });
  } else if (command.databaseType === 'postgresql') {
    adapter = new PostgreSQLAdapter({
      host: command.host,
      port: command.port,
      database: command.databaseName,
      user: command.username,
      password,
      ssl: { mode: command.sslMode },
      connectionTimeoutMillis: 8_000,
      queryTimeoutMillis: 12_000,
      statementTimeoutMillis: 12_000,
    });
  } else {
    return discoverFailureResult(
      command,
      startMs,
      'UNSUPPORTED_DATABASE_TYPE',
      `Schema discovery is only supported for MySQL and PostgreSQL sources.`,
    );
  }

  try {
    await adapter.connect();
    const allSchemas = await adapter.discoverSchemas();
    const targetSchemaNames = command.schemaFilter
      ? [command.schemaFilter]
      : command.databaseType === 'mysql'
        ? [command.databaseName]
        : allSchemas.map((s) => s.name);

    const tables: DiscoveredTableSummary[] = [];
    for (const schemaName of targetSchemaNames) {
      const schemaTables = await adapter.discoverTables(schemaName);
      for (const table of schemaTables) {
        const [columns, constraints] = await Promise.all([
          adapter.discoverColumns(schemaName, table.name),
          adapter.discoverConstraints(schemaName, table.name),
        ]);

        const pkConstraint = constraints.find((c) => c.type === 'PRIMARY_KEY');
        const primaryKeys = pkConstraint ? [...pkConstraint.columns] : [];
        const pkSet = new Set(primaryKeys);

        const foreignKeys: DiscoveredForeignKeySummary[] = constraints
          .filter((c) => c.type === 'FOREIGN_KEY' && c.referencedTable)
          .map((fk) => ({
            name: fk.name,
            columns: [...fk.columns],
            referencedSchema: fk.referencedSchema ?? schemaName,
            referencedTable: fk.referencedTable ?? '',
            referencedColumns: fk.referencedColumns ? [...fk.referencedColumns] : [],
          }));

        tables.push({
          schema: schemaName,
          name: table.name,
          ...(table.estimatedRows !== undefined ? { estimatedRows: table.estimatedRows } : {}),
          columns: columns.map((col) => ({
            name: col.name,
            dataType: col.dataType,
            nullable: col.nullable,
            isPrimaryKey: pkSet.has(col.name),
          })),
          primaryKeys,
          foreignKeys,
        });
      }
    }

    return {
      commandId: command.commandId,
      connectionId: command.connectionId,
      success: true,
      durationMs: Date.now() - startMs,
      schemas: allSchemas.map((s) => s.name),
      tables,
      completedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof MySQLAdapterError || err instanceof PostgreSQLAdapterError) {
      return discoverFailureResult(command, startMs, `DB_${err.code}`, err.message);
    }
    return discoverFailureResult(
      command,
      startMs,
      'DB_DISCOVERY_FAILED',
      'Schema discovery failed due to an unexpected adapter error.',
    );
  } finally {
    await adapter.close();
  }
}
