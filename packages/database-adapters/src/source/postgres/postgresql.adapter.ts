import type {
  ColumnMetadata,
  ConstraintMetadata,
  IndexMetadata,
  ReadOptions,
  Row,
  SchemaInfo,
  SourceDatabaseAdapter,
  TableMetadata,
} from '@databridge/migration-core';
import pg from 'pg';
import {
  type PostgreSQLAdapterConfig,
  type SanitizedPostgreSQLConfig,
  type ValidatedPostgreSQLConfig,
  sanitizePostgreSQLConfig,
  validatePostgreSQLConfig,
} from './postgres.config.js';
import { PostgreSQLAdapterError, classifyPostgreSQLError } from './postgres.errors.js';
import {
  type PgColumnRow,
  type PgConstraintRow,
  type PgIndexRow,
  type PgSchemaRow,
  type PgTableRow,
  mapColumnRow,
  mapConstraintRow,
  mapIndexRow,
  mapSchemaRow,
  mapTableRow,
} from './postgres.mapper.js';
import {
  HEALTH_CHECK_QUERY,
  LIST_COLUMNS_QUERY,
  LIST_CONSTRAINTS_QUERY,
  LIST_INDEXES_QUERY,
  LIST_SCHEMAS_QUERY,
  LIST_TABLES_QUERY,
} from './postgres.queries.js';

export interface QueryResultLike<TRow> {
  readonly rows: readonly TRow[];
}

export interface PgPoolLike {
  query<TRow = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResultLike<TRow>>;
  end(): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): unknown;
}

export type PgPoolFactory = (options: pg.PoolConfig) => PgPoolLike;

export interface PostgreSQLAdapterOptions {
  readonly poolFactory?: PgPoolFactory;
  readonly logger?: (entry: PostgreSQLAdapterLogEntry) => void;
}

export interface PostgreSQLAdapterLogEntry {
  readonly operation: string;
  readonly durationMs: number;
  readonly status: 'ok' | 'error';
  readonly errorCode?: string;
  readonly correlationId?: string;
}

const defaultPoolFactory: PgPoolFactory = (options) => new pg.Pool(options);

function validateIdentifierArg(value: string, label: string, operation: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new PostgreSQLAdapterError({
      code: 'CONFIGURATION',
      message: `Invalid ${label}: value must be a non-empty string.`,
      operation,
      retryable: false,
    });
  }
  return trimmed;
}

/**
 * PostgreSQL source database adapter.
 *
 * - Uses a single bounded `pg.Pool` owned by this adapter instance.
 * - Enforces read-only sessions by default (`default_transaction_read_only=on`).
 * - Uses static, parameterized catalog queries and never reads customer table rows.
 * - Sanitizes all errors and never logs credentials or connection URIs.
 *
 * Pool ownership: call `connect()` once before discovery and always call `close()`
 * (idempotent) in a `finally` block or shutdown hook.
 */
export class PostgreSQLAdapter implements SourceDatabaseAdapter {
  private readonly rawConfig: PostgreSQLAdapterConfig | undefined;
  private readonly poolFactory: PgPoolFactory;
  private readonly logger: ((entry: PostgreSQLAdapterLogEntry) => void) | undefined;

  private validatedConfig: ValidatedPostgreSQLConfig | null = null;
  private pool: PgPoolLike | null = null;
  private closingPromise: Promise<void> | null = null;

  constructor(config?: PostgreSQLAdapterConfig, options?: PostgreSQLAdapterOptions) {
    this.rawConfig = config;
    this.poolFactory = options?.poolFactory ?? defaultPoolFactory;
    this.logger = options?.logger;
  }

  getConnectionSummary(): SanitizedPostgreSQLConfig | null {
    return this.validatedConfig ? sanitizePostgreSQLConfig(this.validatedConfig) : null;
  }

  isConnected(): boolean {
    return this.pool !== null;
  }

  async connect(): Promise<void> {
    if (this.pool) {
      return;
    }

    if (!this.rawConfig) {
      throw new PostgreSQLAdapterError({
        code: 'CONFIGURATION',
        message: 'PostgreSQLAdapter requires a valid PostgreSQLAdapterConfig before connecting.',
        operation: 'connect',
        retryable: false,
      });
    }

    const start = Date.now();
    let config: ValidatedPostgreSQLConfig;
    try {
      config = validatePostgreSQLConfig(this.rawConfig);
    } catch (err) {
      const adapterErr = new PostgreSQLAdapterError({
        code: 'CONFIGURATION',
        message: err instanceof Error ? err.message : 'Invalid PostgreSQL configuration.',
        operation: 'connect',
        retryable: false,
      });
      this.emitLog('connect', start, 'error', adapterErr.code);
      throw adapterErr;
    }

    const poolConfig: pg.PoolConfig = {
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl,
      max: config.maxPoolSize,
      connectionTimeoutMillis: config.connectionTimeoutMillis,
      idleTimeoutMillis: config.idleTimeoutMillis,
      statement_timeout: config.statementTimeoutMillis,
      query_timeout: config.queryTimeoutMillis,
      application_name: config.applicationName,
      ...(config.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
    };

    let candidatePool: PgPoolLike | null = null;
    try {
      candidatePool = this.poolFactory(poolConfig);
      // Prevent unhandled idle-client error events from crashing the process.
      candidatePool.on?.('error', (idleErr) => {
        const classified = this.classify(idleErr, 'idle-client', config);
        this.emitLog('idle-client', Date.now(), 'error', classified.code);
      });

      await candidatePool.query(HEALTH_CHECK_QUERY);
      this.validatedConfig = config;
      this.pool = candidatePool;
      this.emitLog('connect', start, 'ok');
    } catch (err) {
      if (candidatePool) {
        await candidatePool.end().catch(() => {
          // Best-effort cleanup of a partially initialized pool.
        });
      }
      const classified = this.classify(err, 'connect', config);
      this.emitLog('connect', start, 'error', classified.code);
      throw classified;
    }
  }

  async testConnection(): Promise<boolean> {
    const start = Date.now();
    const wasConnected = this.pool !== null;

    if (!wasConnected) {
      try {
        await this.connect();
        this.emitLog('testConnection', start, 'ok');
        return true;
      } catch (err) {
        const code = err instanceof PostgreSQLAdapterError ? err.code : 'DISCOVERY';
        this.emitLog('testConnection', start, 'error', code);
        throw err;
      } finally {
        await this.close();
      }
    }

    try {
      await this.executeQuery(HEALTH_CHECK_QUERY, [], 'testConnection');
      this.emitLog('testConnection', start, 'ok');
      return true;
    } catch (err) {
      const code = err instanceof PostgreSQLAdapterError ? err.code : 'DISCOVERY';
      this.emitLog('testConnection', start, 'error', code);
      throw err;
    }
  }

  async discoverSchemas(): Promise<SchemaInfo[]> {
    const config = this.requireConnectedConfig('discoverSchemas');
    const result = await this.executeQuery<PgSchemaRow>(
      LIST_SCHEMAS_QUERY,
      [config.excludeSystemSchemas],
      'discoverSchemas',
    );
    return result.rows.map(mapSchemaRow);
  }

  async discoverTables(schema: string): Promise<TableMetadata[]> {
    const normalizedSchema = validateIdentifierArg(schema, 'schema', 'discoverTables');
    const result = await this.executeQuery<PgTableRow>(
      LIST_TABLES_QUERY,
      [normalizedSchema],
      'discoverTables',
    );
    return result.rows.map(mapTableRow);
  }

  async discoverColumns(schema: string, table: string): Promise<ColumnMetadata[]> {
    const normalizedSchema = validateIdentifierArg(schema, 'schema', 'discoverColumns');
    const normalizedTable = validateIdentifierArg(table, 'table', 'discoverColumns');
    const result = await this.executeQuery<PgColumnRow>(
      LIST_COLUMNS_QUERY,
      [normalizedSchema, normalizedTable],
      'discoverColumns',
    );
    return result.rows.map(mapColumnRow);
  }

  async discoverIndexes(schema: string, table: string): Promise<IndexMetadata[]> {
    const normalizedSchema = validateIdentifierArg(schema, 'schema', 'discoverIndexes');
    const normalizedTable = validateIdentifierArg(table, 'table', 'discoverIndexes');
    const result = await this.executeQuery<PgIndexRow>(
      LIST_INDEXES_QUERY,
      [normalizedSchema, normalizedTable],
      'discoverIndexes',
    );
    return result.rows.map(mapIndexRow);
  }

  async discoverConstraints(schema: string, table: string): Promise<ConstraintMetadata[]> {
    const normalizedSchema = validateIdentifierArg(schema, 'schema', 'discoverConstraints');
    const normalizedTable = validateIdentifierArg(table, 'table', 'discoverConstraints');
    const result = await this.executeQuery<PgConstraintRow>(
      LIST_CONSTRAINTS_QUERY,
      [normalizedSchema, normalizedTable],
      'discoverConstraints',
    );

    const constraints: ConstraintMetadata[] = [];
    for (const row of result.rows) {
      const mapped = mapConstraintRow(row);
      if (mapped) {
        constraints.push(mapped);
      }
    }
    return constraints;
  }

  // eslint-disable-next-line require-yield
  async *streamRows(_schema: string, _table: string, _options: ReadOptions): AsyncIterable<Row> {
    throw new PostgreSQLAdapterError({
      code: 'DISCOVERY',
      message:
        'streamRows is out of scope for Phase 2.1 — data transfer is implemented in a later phase.',
      operation: 'streamRows',
      retryable: false,
    });
  }

  async close(): Promise<void> {
    if (this.closingPromise) {
      return this.closingPromise;
    }

    const activePool = this.pool;
    this.pool = null;
    this.validatedConfig = null;

    if (!activePool) {
      return;
    }

    const start = Date.now();
    this.closingPromise = activePool
      .end()
      .then(() => {
        this.emitLog('close', start, 'ok');
      })
      .catch((err) => {
        const classified = classifyPostgreSQLError(err, { operation: 'close' });
        this.emitLog('close', start, 'error', classified.code);
        throw classified;
      })
      .finally(() => {
        this.closingPromise = null;
      });

    return this.closingPromise;
  }

  private requireConnectedConfig(operation: string): ValidatedPostgreSQLConfig {
    if (!this.pool || !this.validatedConfig) {
      throw new PostgreSQLAdapterError({
        code: 'CONFIGURATION',
        message: `PostgreSQLAdapter is not connected. Call connect() before ${operation}().`,
        operation,
        retryable: false,
      });
    }
    return this.validatedConfig;
  }

  private async executeQuery<TRow>(
    sql: string,
    params: readonly unknown[],
    operation: string,
  ): Promise<QueryResultLike<TRow>> {
    const config = this.requireConnectedConfig(operation);
    const activePool = this.pool;
    if (!activePool) {
      throw new PostgreSQLAdapterError({
        code: 'CONFIGURATION',
        message: `PostgreSQLAdapter is not connected. Call connect() before ${operation}().`,
        operation,
        retryable: false,
      });
    }

    const start = Date.now();
    try {
      const result = await activePool.query<TRow>(sql, params);
      this.emitLog(operation, start, 'ok');
      return result;
    } catch (err) {
      const classified = this.classify(err, operation, config);
      this.emitLog(operation, start, 'error', classified.code);
      throw classified;
    }
  }

  private classify(
    err: unknown,
    operation: string,
    config: ValidatedPostgreSQLConfig,
  ): PostgreSQLAdapterError {
    return classifyPostgreSQLError(err, {
      operation,
      host: config.host,
      port: config.port,
      database: config.database,
      secretValues: [config.password],
    });
  }

  private emitLog(
    operation: string,
    startTimeMs: number,
    status: 'ok' | 'error',
    errorCode?: string,
  ): void {
    if (!this.logger) {
      return;
    }
    this.logger({
      operation,
      durationMs: Date.now() - startTimeMs,
      status,
      ...(errorCode ? { errorCode } : {}),
    });
  }
}
