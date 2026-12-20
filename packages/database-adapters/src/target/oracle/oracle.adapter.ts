import type {
  ConstraintMetadata,
  IndexMetadata,
  Row,
  TargetDatabaseAdapter,
  TargetSchema,
  TargetTable,
} from '@databridge/migration-core';
import oracledb, { type Connection as OracleConnection } from 'oracledb';
import {
  OracleAdapterError,
  type OracleAdapterConfig,
  type ValidatedOracleConfig,
  classifyOracleError,
  validateOracleConfig,
} from './oracle.config.js';

export type OracleConnectionFactory = (options: {
  user: string;
  password: string;
  connectString: string;
  connectTimeout?: number;
}) => Promise<OracleConnection>;

const defaultOracleConnectionFactory: OracleConnectionFactory = (options) =>
  oracledb.getConnection(options);

function quoteOracle(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

/**
 * Oracle target adapter using `node-oracledb` in Thin mode.
 * Supports validated connect, `SELECT 1 FROM DUAL` health check, approved DDL execution,
 * parameterized `executeMany` bulk batch writes with explicit commit/rollback,
 * sanitized error mapping, and guaranteed cleanup.
 */
export class OracleAdapter implements TargetDatabaseAdapter {
  private readonly rawConfig: OracleAdapterConfig | undefined;
  private readonly connectionFactory: OracleConnectionFactory;
  private validatedConfig: ValidatedOracleConfig | null = null;
  private connection: OracleConnection | null = null;

  constructor(
    config?: OracleAdapterConfig,
    options?: { connectionFactory?: OracleConnectionFactory },
  ) {
    this.rawConfig = config;
    this.connectionFactory = options?.connectionFactory ?? defaultOracleConnectionFactory;
  }

  async connect(): Promise<void> {
    if (this.connection) {
      return;
    }
    if (!this.rawConfig) {
      throw new OracleAdapterError({
        code: 'CONFIGURATION',
        message: 'OracleAdapter requires a valid OracleAdapterConfig before connecting.',
        operation: 'connect',
        retryable: false,
      });
    }

    const config = validateOracleConfig(this.rawConfig);
    let candidate: OracleConnection | null = null;
    try {
      candidate = await this.connectionFactory({
        user: config.user,
        password: config.password,
        connectString: config.connectString,
        connectTimeout: config.connectTimeoutSeconds,
      });
      await candidate.execute('SELECT 1 FROM DUAL');
      this.validatedConfig = config;
      this.connection = candidate;
    } catch (err) {
      if (candidate) {
        await candidate.close().catch(() => {
          // Best-effort cleanup on failed init.
        });
      }
      throw classifyOracleError(err, {
        operation: 'connect',
        host: config.host,
        port: config.port,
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
    await this.connection?.execute('SELECT 1 FROM DUAL');
    return true;
  }

  async createSchema(_schema: TargetSchema): Promise<void> {
    throw new OracleAdapterError({
      code: 'CONFIGURATION',
      message:
        'Automatic Oracle user/schema creation is disabled by policy. Pre-create target schema.',
      operation: 'createSchema',
      retryable: false,
    });
  }

  async createTable(table: TargetTable): Promise<void> {
    const cols = table.columns.map(
      (c) => `${quoteOracle(c.name)} ${c.dataType}${c.nullable ? '' : ' NOT NULL'}`,
    );
    const sql = `CREATE TABLE ${quoteOracle(table.name)} (\n  ${cols.join(',\n  ')}\n)`;
    await this.executeDDL(sql);
  }

  async insertBatch(table: string, rows: Row[]): Promise<number> {
    if (rows.length === 0) {
      return 0;
    }
    const conn = this.requireConnection('insertBatch');
    const firstRow = rows[0];
    if (!firstRow) {
      return 0;
    }
    const columns = Object.keys(firstRow);
    const colList = columns.map(quoteOracle).join(', ');
    const bindList = columns.map((_, idx) => `:b${idx + 1}`).join(', ');
    const sql = `INSERT INTO ${quoteOracle(table)} (${colList}) VALUES (${bindList})`;

    const binds = rows.map((row) => {
      const bindObj: Record<string, unknown> = {};
      columns.forEach((col, idx) => {
        const value = row[col];
        bindObj[`b${idx + 1}`] =
          value === undefined ? null : typeof value === 'bigint' ? value.toString() : value;
      });
      return bindObj;
    });

    try {
      const result = await conn.executeMany(sql, binds, { autoCommit: false });
      await conn.commit();
      return result.rowsAffected ?? rows.length;
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw classifyOracleError(err, {
        operation: 'insertBatch',
        ...(this.validatedConfig
          ? { host: this.validatedConfig.host, port: this.validatedConfig.port }
          : {}),
        ...(this.validatedConfig ? { secretValues: [this.validatedConfig.password] } : {}),
      });
    }
  }

  async createIndexes(indexes: IndexMetadata[]): Promise<void> {
    for (const idx of indexes) {
      if (idx.isPrimary) continue;
      const unique = idx.isUnique ? 'UNIQUE ' : '';
      const cols = idx.columns.map(quoteOracle).join(', ');
      await this.executeDDL(
        `CREATE ${unique}INDEX ${quoteOracle(idx.name)} ON ${quoteOracle(idx.table)} (${cols})`,
      );
    }
  }

  async createConstraints(items: ConstraintMetadata[]): Promise<void> {
    for (const item of items) {
      const cols = item.columns.map(quoteOracle).join(', ');
      if (item.type === 'PRIMARY_KEY') {
        await this.executeDDL(
          `ALTER TABLE ${quoteOracle(item.table)} ADD CONSTRAINT ${quoteOracle(item.name)} PRIMARY KEY (${cols})`,
        );
      } else if (item.type === 'UNIQUE') {
        await this.executeDDL(
          `ALTER TABLE ${quoteOracle(item.table)} ADD CONSTRAINT ${quoteOracle(item.name)} UNIQUE (${cols})`,
        );
      } else if (item.type === 'FOREIGN_KEY' && item.referencedTable && item.referencedColumns) {
        const refCols = item.referencedColumns.map(quoteOracle).join(', ');
        await this.executeDDL(
          `ALTER TABLE ${quoteOracle(item.table)} ADD CONSTRAINT ${quoteOracle(item.name)} FOREIGN KEY (${cols}) REFERENCES ${quoteOracle(item.referencedTable)} (${refCols})`,
        );
      }
    }
  }

  async executeDDL(sql: string): Promise<void> {
    const conn = this.requireConnection('executeDDL');
    try {
      // Oracle DDL implicitly commits per statement.
      await conn.execute(sql, undefined, { autoCommit: true });
    } catch (err) {
      throw classifyOracleError(err, {
        operation: 'executeDDL',
        ...(this.validatedConfig
          ? { host: this.validatedConfig.host, port: this.validatedConfig.port }
          : {}),
        ...(this.validatedConfig ? { secretValues: [this.validatedConfig.password] } : {}),
      });
    }
  }

  async close(): Promise<void> {
    const active = this.connection;
    this.connection = null;
    this.validatedConfig = null;
    if (!active) {
      return;
    }
    await active.close().catch(() => {
      // Idempotent close.
    });
  }

  getValidatedConfig(): ValidatedOracleConfig | null {
    return this.validatedConfig;
  }

  private requireConnection(operation: string): OracleConnection {
    if (!this.connection) {
      throw new OracleAdapterError({
        code: 'CONFIGURATION',
        message: `OracleAdapter is not connected. Call connect() before ${operation}().`,
        operation,
        retryable: false,
      });
    }
    return this.connection;
  }
}
