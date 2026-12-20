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
import mysql from 'mysql2/promise';
import {
  type MySQLAdapterConfig,
  type ValidatedMySQLConfig,
  validateMySQLConfig,
} from './mysql.config.js';
import { MySQLAdapterError, classifyMySQLError } from './mysql.errors.js';

export interface MySQLConnectionLike {
  query(options: { sql: string; timeout?: number }, values?: readonly unknown[]): Promise<unknown>;
  end(): Promise<void>;
}

export type MySQLConnectionFactory = (
  options: mysql.ConnectionOptions,
) => Promise<MySQLConnectionLike>;

export interface MySQLAdapterOptions {
  readonly connectionFactory?: MySQLConnectionFactory;
}

const defaultConnectionFactory: MySQLConnectionFactory = async (options) => {
  const conn = await mysql.createConnection(options);
  return {
    query: (opts, values) => conn.query(opts, values ? [...values] : undefined),
    end: () => conn.end(),
  };
};

const LIST_SCHEMAS_SQL = `
SELECT SCHEMA_NAME AS schema_name
FROM information_schema.SCHEMATA
WHERE SCHEMA_NAME NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')
ORDER BY SCHEMA_NAME
`;

const LIST_TABLES_SQL = `
SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, TABLE_ROWS AS table_rows
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
ORDER BY TABLE_NAME
`;

const LIST_COLUMNS_SQL = `
SELECT
  COLUMN_NAME AS column_name,
  ORDINAL_POSITION AS ordinal_position,
  COLUMN_TYPE AS column_type,
  DATA_TYPE AS data_type,
  CHARACTER_MAXIMUM_LENGTH AS char_length,
  NUMERIC_PRECISION AS numeric_precision,
  NUMERIC_SCALE AS numeric_scale,
  IS_NULLABLE AS is_nullable,
  COLUMN_DEFAULT AS column_default,
  EXTRA AS extra
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
ORDER BY ORDINAL_POSITION
`;

const LIST_INDEXES_SQL = `
SELECT
  INDEX_NAME AS index_name,
  NON_UNIQUE AS non_unique,
  COLUMN_NAME AS column_name,
  SEQ_IN_INDEX AS seq_in_index
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
ORDER BY INDEX_NAME, SEQ_IN_INDEX
`;

const LIST_CONSTRAINTS_SQL = `
SELECT
  tc.CONSTRAINT_NAME AS constraint_name,
  tc.CONSTRAINT_TYPE AS constraint_type,
  kcu.COLUMN_NAME AS column_name,
  kcu.ORDINAL_POSITION AS ordinal_position,
  kcu.REFERENCED_TABLE_SCHEMA AS referenced_schema,
  kcu.REFERENCED_TABLE_NAME AS referenced_table,
  kcu.REFERENCED_COLUMN_NAME AS referenced_column
FROM information_schema.TABLE_CONSTRAINTS tc
JOIN information_schema.KEY_COLUMN_USAGE kcu
  ON tc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
 AND tc.TABLE_NAME = kcu.TABLE_NAME
 AND tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
WHERE tc.TABLE_SCHEMA = ?
  AND tc.TABLE_NAME = ?
  AND tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY')
ORDER BY tc.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
`;

function extractRows<TRow>(result: unknown): TRow[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as TRow[];
  }
  return [];
}

/**
 * MySQL source adapter (`mysql2/promise`).
 * Supports validated connect, minimal `SELECT 1` health check, read-only metadata discovery
 * via parameterized `information_schema` queries, sanitized error mapping, and idempotent cleanup.
 */
export class MySQLAdapter implements SourceDatabaseAdapter {
  private readonly rawConfig: MySQLAdapterConfig | undefined;
  private readonly connectionFactory: MySQLConnectionFactory;

  private validatedConfig: ValidatedMySQLConfig | null = null;
  private connection: MySQLConnectionLike | null = null;

  constructor(config?: MySQLAdapterConfig, options?: MySQLAdapterOptions) {
    this.rawConfig = config;
    this.connectionFactory = options?.connectionFactory ?? defaultConnectionFactory;
  }

  isConnected(): boolean {
    return this.connection !== null;
  }

  async connect(): Promise<void> {
    if (this.connection) {
      return;
    }
    if (!this.rawConfig) {
      throw new MySQLAdapterError({
        code: 'CONFIGURATION',
        message: 'MySQLAdapter requires a valid MySQLAdapterConfig before connecting.',
        operation: 'connect',
        retryable: false,
      });
    }

    let config: ValidatedMySQLConfig;
    try {
      config = validateMySQLConfig(this.rawConfig);
    } catch (err) {
      throw new MySQLAdapterError({
        code: 'CONFIGURATION',
        message: err instanceof Error ? err.message : 'Invalid MySQL configuration.',
        operation: 'connect',
        retryable: false,
      });
    }

    const isLocalLoopback =
      config.host === 'localhost' || config.host === '127.0.0.1' || config.host === '::1';

    const connOptions: mysql.ConnectionOptions = {
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      connectTimeout: config.connectTimeoutMillis,
      ...(config.ssl !== false
        ? { ssl: config.ssl }
        : isLocalLoopback
          ? { allowPublicKeyRetrieval: true }
          : {}),
    };

    let candidate: MySQLConnectionLike | null = null;
    try {
      candidate = await this.connectionFactory(connOptions);
      await candidate.query({ sql: 'SELECT 1 AS ok', timeout: config.queryTimeoutMillis });
      this.validatedConfig = config;
      this.connection = candidate;
    } catch (err) {
      if (candidate) {
        await candidate.end().catch(() => {
          // Best-effort cleanup on failed initialization.
        });
      }
      throw classifyMySQLError(err, {
        operation: 'connect',
        host: config.host,
        port: config.port,
        database: config.database,
        secretValues: [config.password],
      });
    }
  }

  async testConnection(): Promise<boolean> {
    const wasConnected = this.connection !== null;
    if (!wasConnected) {
      try {
        await this.connect();
        return true;
      } finally {
        await this.close();
      }
    }

    await this.runQuery('SELECT 1 AS ok', [], 'testConnection');
    return true;
  }

  async discoverSchemas(): Promise<SchemaInfo[]> {
    const config = this.requireConfig('discoverSchemas');
    const rows = await this.runQuery<{ schema_name: string }>(
      LIST_SCHEMAS_SQL,
      [],
      'discoverSchemas',
    );
    return rows.map((row) => ({
      name: row.schema_name,
      isDefault: row.schema_name === config.database,
    }));
  }

  async discoverTables(schema: string): Promise<TableMetadata[]> {
    const rows = await this.runQuery<{
      table_schema: string;
      table_name: string;
      table_rows: number | string | null;
    }>(LIST_TABLES_SQL, [schema], 'discoverTables');

    return rows.map((row) => ({
      schema: row.table_schema,
      name: row.table_name,
      tableType: 'BASE TABLE',
      ...(row.table_rows !== null && row.table_rows !== undefined
        ? { estimatedRows: String(row.table_rows) }
        : {}),
    }));
  }

  async discoverColumns(schema: string, table: string): Promise<ColumnMetadata[]> {
    const rows = await this.runQuery<{
      column_name: string;
      ordinal_position: number;
      column_type: string;
      data_type: string;
      char_length: number | null;
      numeric_precision: number | null;
      numeric_scale: number | null;
      is_nullable: string;
      column_default: string | null;
      extra: string | null;
    }>(LIST_COLUMNS_SQL, [schema, table], 'discoverColumns');

    return rows.map((row) => {
      const extra = (row.extra ?? '').toLowerCase();
      return {
        name: row.column_name,
        ordinalPosition: Number(row.ordinal_position),
        dataType: row.column_type,
        udtName: row.data_type,
        ...(row.char_length !== null ? { length: Number(row.char_length) } : {}),
        ...(row.numeric_precision !== null ? { precision: Number(row.numeric_precision) } : {}),
        ...(row.numeric_scale !== null ? { scale: Number(row.numeric_scale) } : {}),
        nullable: row.is_nullable === 'YES',
        isUnsigned: row.column_type.toLowerCase().includes('unsigned'),
        ...(row.column_default !== null ? { defaultValue: String(row.column_default) } : {}),
        isIdentity: extra.includes('auto_increment'),
        isGenerated: extra.includes('generated'),
      };
    });
  }

  async discoverIndexes(schema: string, table: string): Promise<IndexMetadata[]> {
    const rows = await this.runQuery<{
      index_name: string;
      non_unique: number;
      column_name: string;
    }>(LIST_INDEXES_SQL, [schema, table], 'discoverIndexes');

    const grouped = new Map<string, { columns: string[]; isUnique: boolean; isPrimary: boolean }>();
    for (const row of rows) {
      const current = grouped.get(row.index_name) ?? {
        columns: [],
        isUnique: Number(row.non_unique) === 0,
        isPrimary: row.index_name === 'PRIMARY',
      };
      current.columns.push(row.column_name);
      grouped.set(row.index_name, current);
    }

    return Array.from(grouped.entries()).map(([name, info]) => ({
      name,
      schema,
      table,
      columns: info.columns,
      isUnique: info.isUnique,
      isPrimary: info.isPrimary,
    }));
  }

  async discoverConstraints(schema: string, table: string): Promise<ConstraintMetadata[]> {
    const rows = await this.runQuery<{
      constraint_name: string;
      constraint_type: string;
      column_name: string;
      referenced_schema: string | null;
      referenced_table: string | null;
      referenced_column: string | null;
    }>(LIST_CONSTRAINTS_SQL, [schema, table], 'discoverConstraints');

    const grouped = new Map<
      string,
      {
        type: 'PRIMARY_KEY' | 'UNIQUE' | 'FOREIGN_KEY';
        columns: string[];
        referencedSchema?: string;
        referencedTable?: string;
        referencedColumns: string[];
      }
    >();

    for (const row of rows) {
      const type =
        row.constraint_type === 'PRIMARY KEY'
          ? 'PRIMARY_KEY'
          : row.constraint_type === 'FOREIGN KEY'
            ? 'FOREIGN_KEY'
            : 'UNIQUE';
      const entry = grouped.get(row.constraint_name) ?? {
        type,
        columns: [],
        ...(row.referenced_schema ? { referencedSchema: row.referenced_schema } : {}),
        ...(row.referenced_table ? { referencedTable: row.referenced_table } : {}),
        referencedColumns: [],
      };
      entry.columns.push(row.column_name);
      if (row.referenced_column) {
        entry.referencedColumns.push(row.referenced_column);
      }
      grouped.set(row.constraint_name, entry);
    }

    return Array.from(grouped.entries()).map(([name, info]) => ({
      name,
      schema,
      table,
      type: info.type,
      columns: info.columns,
      ...(info.type === 'FOREIGN_KEY' && info.referencedSchema
        ? { referencedSchema: info.referencedSchema }
        : {}),
      ...(info.type === 'FOREIGN_KEY' && info.referencedTable
        ? { referencedTable: info.referencedTable }
        : {}),
      ...(info.type === 'FOREIGN_KEY' && info.referencedColumns.length > 0
        ? { referencedColumns: info.referencedColumns }
        : {}),
    }));
  }

  // eslint-disable-next-line require-yield
  async *streamRows(_schema: string, _table: string, _options: ReadOptions): AsyncIterable<Row> {
    throw new MySQLAdapterError({
      code: 'DISCOVERY',
      message: 'streamRows is deferred to the data-transfer phase.',
      operation: 'streamRows',
      retryable: false,
    });
  }

  async close(): Promise<void> {
    const active = this.connection;
    this.connection = null;
    this.validatedConfig = null;
    if (!active) {
      return;
    }
    await active.end().catch(() => {
      // Idempotent close; ignore driver teardown errors after disconnecting.
    });
  }

  private requireConfig(operation: string): ValidatedMySQLConfig {
    if (!this.connection || !this.validatedConfig) {
      throw new MySQLAdapterError({
        code: 'CONFIGURATION',
        message: `MySQLAdapter is not connected. Call connect() before ${operation}().`,
        operation,
        retryable: false,
      });
    }
    return this.validatedConfig;
  }

  private async runQuery<TRow>(
    sql: string,
    values: readonly unknown[],
    operation: string,
  ): Promise<TRow[]> {
    const config = this.requireConfig(operation);
    const active = this.connection;
    if (!active) {
      throw new MySQLAdapterError({
        code: 'CONFIGURATION',
        message: `MySQLAdapter is not connected. Call connect() before ${operation}().`,
        operation,
        retryable: false,
      });
    }

    try {
      const result = await active.query(
        { sql, timeout: config.queryTimeoutMillis },
        values.length > 0 ? values : undefined,
      );
      return extractRows<TRow>(result);
    } catch (err) {
      throw classifyMySQLError(err, {
        operation,
        host: config.host,
        port: config.port,
        database: config.database,
        secretValues: [config.password],
      });
    }
  }
}
