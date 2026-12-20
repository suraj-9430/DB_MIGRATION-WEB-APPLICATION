import mysql from 'mysql2/promise';
import pg from 'pg';

export interface ExecutionDbEndpoint {
  readonly databaseType: 'mysql' | 'postgresql';
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly username: string;
  readonly password: string;
  readonly sslMode: 'disable' | 'require' | 'verify-full';
}

export interface ExecutionDdlStatement {
  readonly stage: 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';
  readonly tableId: string;
  readonly sql: string;
}

export interface ExecutorDdlOutcome {
  readonly stage: 'CREATE_TABLE' | 'ADD_FOREIGN_KEY';
  readonly tableId: string;
  readonly status: 'PENDING' | 'APPLIED' | 'SKIPPED' | 'FAILED';
  readonly message?: string;
}

export interface ExecutorTableMetrics {
  readonly tableId: string;
  readonly status: 'WAITING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly rowsSource: number;
  readonly rowsInserted: number;
  readonly rowsFailed: number;
  readonly errorMessage?: string;
}

export interface ExecutorValidationResult {
  readonly tableId: string;
  readonly sourceCount: number;
  readonly targetCount: number;
  readonly status: 'PASSED' | 'MISMATCH' | 'SKIPPED';
}

export type ExecutorState =
  | 'RUNNING_DDL'
  | 'RUNNING_DATA'
  | 'PAUSED'
  | 'VALIDATING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'FAILED'
  | 'CANCELLED';

export interface MigrationExecutorCallbacks {
  readonly onProgress: (update: {
    state: ExecutorState;
    ddlOutcomes: readonly ExecutorDdlOutcome[];
    tables: readonly ExecutorTableMetrics[];
    validationResults: readonly ExecutorValidationResult[];
    event?: { level: 'INFO' | 'WARNING' | 'ERROR'; stage: ExecutorState; message: string };
    errorMessage?: string | null;
    completed?: boolean;
  }) => Promise<{ pauseRequested?: boolean; cancelRequested: boolean }>;
}

function quotePg(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function quoteMySql(identifier: string): string {
  return `\`${identifier.replaceAll('`', '``')}\``;
}

function splitTableId(tableId: string): { schema: string; table: string } {
  const idx = tableId.indexOf('.');
  if (idx === -1) return { schema: '', table: tableId };
  return { schema: tableId.slice(0, idx), table: tableId.slice(idx + 1) };
}

function sslConfig(mode: ExecutionDbEndpoint['sslMode']) {
  if (mode === 'disable') return false as const;
  return { rejectUnauthorized: mode === 'verify-full' };
}

function normalizeValueForPg(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value) || value instanceof Date) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

/**
 * Executes an APPROVED migration plan strictly inside the self-hosted agent.
 * Customer rows flow directly: Source DB -> bounded batch in agent RAM -> Target PostgreSQL.
 * Zero customer row payloads are emitted in callbacks or logs.
 */
export async function runApprovedMigration(input: {
  executionId?: string;
  source: ExecutionDbEndpoint;
  target: ExecutionDbEndpoint;
  orderedTableIds: readonly string[];
  tableColumns: Readonly<Record<string, readonly string[]>>;
  ddlStatements: readonly ExecutionDdlStatement[];
  batchSize: number;
  callbacks: MigrationExecutorCallbacks;
}): Promise<ExecutorState> {
  const executionId = input.executionId ?? `exec-${Date.now()}`;
  const ddlOutcomes: ExecutorDdlOutcome[] = input.ddlStatements.map((s) => ({
    stage: s.stage,
    tableId: s.tableId,
    status: s.sql.startsWith('-- SKIPPED') ? 'SKIPPED' : 'PENDING',
  }));
  const tables: ExecutorTableMetrics[] = input.orderedTableIds.map((tableId) => ({
    tableId,
    status: 'WAITING',
    rowsSource: 0,
    rowsInserted: 0,
    rowsFailed: 0,
  }));
  const validationResults: ExecutorValidationResult[] = [];
  let hasWarnings = ddlOutcomes.some((d) => d.status === 'SKIPPED');

  const isLocalMySql =
    input.source.host === 'localhost' ||
    input.source.host === '127.0.0.1' ||
    input.source.host === '::1';

  let mysqlConn: mysql.Connection | null = null;
  let pgSourcePool: pg.Pool | null = null;
  let pgTargetPool: pg.Pool | null = null;

  try {
    // Open target PostgreSQL connection (read/write for approved execution only).
    pgTargetPool = new pg.Pool({
      host: input.target.host,
      port: input.target.port,
      database: input.target.databaseName,
      user: input.target.username,
      password: input.target.password,
      ssl: sslConfig(input.target.sslMode),
      max: 2,
      connectionTimeoutMillis: 10_000,
    });
    await pgTargetPool.query('SELECT 1');

    // Minimal metadata-only target commit evidence table (zero customer row values).
    await pgTargetPool.query(`
      CREATE TABLE IF NOT EXISTS _databridge_batch_evidence (
        idempotency_key TEXT PRIMARY KEY,
        execution_id TEXT NOT NULL,
        table_id TEXT NOT NULL,
        batch_sequence INTEGER NOT NULL,
        row_count INTEGER NOT NULL,
        committed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // Open source connection.
    if (input.source.databaseType === 'mysql') {
      mysqlConn = await mysql.createConnection({
        host: input.source.host,
        port: input.source.port,
        database: input.source.databaseName,
        user: input.source.username,
        password: input.source.password,
        connectTimeout: 10_000,
        ...(input.source.sslMode !== 'disable'
          ? { ssl: { rejectUnauthorized: input.source.sslMode === 'verify-full' } }
          : isLocalMySql
            ? { allowPublicKeyRetrieval: true }
            : {}),
      });
    } else {
      pgSourcePool = new pg.Pool({
        host: input.source.host,
        port: input.source.port,
        database: input.source.databaseName,
        user: input.source.username,
        password: input.source.password,
        ssl: sslConfig(input.source.sslMode),
        max: 2,
        connectionTimeoutMillis: 10_000,
        options: '-c default_transaction_read_only=on',
      });
      await pgSourcePool.query('SELECT 1');
    }

    // Helper: count rows on source
    const countSourceRows = async (tableId: string): Promise<number> => {
      const { schema, table } = splitTableId(tableId);
      if (mysqlConn) {
        const qualified = schema ? `${quoteMySql(schema)}.${quoteMySql(table)}` : quoteMySql(table);
        const [rows] = await mysqlConn.query(`SELECT COUNT(*) AS cnt FROM ${qualified}`);
        const first = Array.isArray(rows)
          ? (rows[0] as { cnt?: number | string } | undefined)
          : undefined;
        return Number(first?.cnt ?? 0);
      }
      if (pgSourcePool) {
        const qualified = schema ? `${quotePg(schema)}.${quotePg(table)}` : quotePg(table);
        const res = await pgSourcePool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${qualified}`,
        );
        return Number(res.rows[0]?.cnt ?? 0);
      }
      return 0;
    };

    // Helper: read one bounded batch from source
    const readSourceBatch = async (
      tableId: string,
      columns: readonly string[],
      limit: number,
      offset: number,
    ): Promise<Record<string, unknown>[]> => {
      const { schema, table } = splitTableId(tableId);
      if (mysqlConn) {
        const colSql = columns.map(quoteMySql).join(', ');
        const qualified = schema ? `${quoteMySql(schema)}.${quoteMySql(table)}` : quoteMySql(table);
        const [rows] = await mysqlConn.query(
          `SELECT ${colSql} FROM ${qualified} LIMIT ? OFFSET ?`,
          [limit, offset],
        );
        return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      }
      if (pgSourcePool) {
        const colSql = columns.map(quotePg).join(', ');
        const qualified = schema ? `${quotePg(schema)}.${quotePg(table)}` : quotePg(table);
        const res = await pgSourcePool.query<Record<string, unknown>>(
          `SELECT ${colSql} FROM ${qualified} LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
        return res.rows;
      }
      return [];
    };

    // Stage 1: CREATE_TABLE DDL (parent-before-child topological order)
    await input.callbacks.onProgress({
      state: 'RUNNING_DDL',
      ddlOutcomes: [...ddlOutcomes],
      tables: [...tables],
      validationResults,
      event: {
        level: 'INFO',
        stage: 'RUNNING_DDL',
        message: 'Executing approved CREATE_TABLE statements on target PostgreSQL.',
      },
    });

    for (let i = 0; i < input.ddlStatements.length; i += 1) {
      const stmt = input.ddlStatements[i];
      if (!stmt || stmt.stage !== 'CREATE_TABLE') continue;
      try {
        await pgTargetPool.query(stmt.sql);
        ddlOutcomes[i] = { ...stmt, status: 'APPLIED' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'DDL execution failed';
        ddlOutcomes[i] = {
          stage: stmt.stage,
          tableId: stmt.tableId,
          status: 'FAILED',
          message: msg,
        };
        await input.callbacks.onProgress({
          state: 'FAILED',
          ddlOutcomes: [...ddlOutcomes],
          tables: [...tables],
          validationResults,
          errorMessage: `CREATE_TABLE failed for ${stmt.tableId}: ${msg}`,
          event: {
            level: 'ERROR',
            stage: 'FAILED',
            message: `CREATE_TABLE failed for ${stmt.tableId}: ${msg}`,
          },
          completed: true,
        });
        return 'FAILED';
      }
    }

    // Stage 2: Bounded batched data transfer inside agent
    await input.callbacks.onProgress({
      state: 'RUNNING_DATA',
      ddlOutcomes: [...ddlOutcomes],
      tables: [...tables],
      validationResults,
      event: {
        level: 'INFO',
        stage: 'RUNNING_DATA',
        message: `Starting bounded batch transfer (batchSize=${input.batchSize}).`,
      },
    });

    for (let tIdx = 0; tIdx < input.orderedTableIds.length; tIdx += 1) {
      const tableId = input.orderedTableIds[tIdx];
      if (!tableId) continue;
      const { table } = splitTableId(tableId);
      const columns = input.tableColumns[tableId] ?? [];

      const totalSourceRows = await countSourceRows(tableId);
      tables[tIdx] = {
        tableId,
        status: 'RUNNING',
        rowsSource: totalSourceRows,
        rowsInserted: 0,
        rowsFailed: 0,
      };
      const startAck = await input.callbacks.onProgress({
        state: 'RUNNING_DATA',
        ddlOutcomes: [...ddlOutcomes],
        tables: [...tables],
        validationResults,
        event: {
          level: 'INFO',
          stage: 'RUNNING_DATA',
          message: `Transferring ${tableId} (${totalSourceRows} rows).`,
        },
      });
      if (startAck.cancelRequested) {
        tables[tIdx] = {
          tableId,
          status: 'CANCELLED',
          rowsSource: totalSourceRows,
          rowsInserted: 0,
          rowsFailed: 0,
        };
        await input.callbacks.onProgress({
          state: 'CANCELLED',
          ddlOutcomes: [...ddlOutcomes],
          tables: [...tables],
          validationResults,
          event: { level: 'WARNING', stage: 'CANCELLED', message: 'Migration cancelled safely.' },
          completed: true,
        });
        return 'CANCELLED';
      }

      let offset = 0;
      let inserted = 0;
      let batchSequence = 0;

      while (offset < totalSourceRows) {
        const batch = await readSourceBatch(tableId, columns, input.batchSize, offset);
        if (batch.length === 0) break;
        batchSequence += 1;
        const idempotencyKey = `${executionId}:${tableId}:${batchSequence}`;

        const client = await pgTargetPool.connect();
        try {
          await client.query('BEGIN');
          const values: unknown[] = [];
          const rowPlaceholders: string[] = [];
          let paramIdx = 1;

          for (const row of batch) {
            const colsPlaceholders: string[] = [];
            for (const col of columns) {
              values.push(normalizeValueForPg(row[col]));
              colsPlaceholders.push(`$${paramIdx}`);
              paramIdx += 1;
            }
            rowPlaceholders.push(`(${colsPlaceholders.join(', ')})`);
          }

          const insertSql = `INSERT INTO ${quotePg(table)} (${columns.map(quotePg).join(', ')}) VALUES ${rowPlaceholders.join(', ')}`;
          await client.query(insertSql, values);
          // Write atomic target commit evidence in the same transaction as batch rows.
          await client.query(
            `INSERT INTO _databridge_batch_evidence (idempotency_key, execution_id, table_id, batch_sequence, row_count)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [idempotencyKey, executionId, tableId, batchSequence, batch.length],
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          const msg = err instanceof Error ? err.message : 'Batch insert failed';
          tables[tIdx] = {
            tableId,
            status: 'FAILED',
            rowsSource: totalSourceRows,
            rowsInserted: inserted,
            rowsFailed: batch.length,
            errorMessage: msg,
          };
          await input.callbacks.onProgress({
            state: 'FAILED',
            ddlOutcomes: [...ddlOutcomes],
            tables: [...tables],
            validationResults,
            errorMessage: `Insert failed on ${tableId}: ${msg}`,
            event: {
              level: 'ERROR',
              stage: 'FAILED',
              message: `Insert failed on ${tableId}: ${msg}`,
            },
            completed: true,
          });
          return 'FAILED';
        } finally {
          client.release();
        }

        inserted += batch.length;
        offset += batch.length;
        tables[tIdx] = {
          tableId,
          status: 'RUNNING',
          rowsSource: totalSourceRows,
          rowsInserted: inserted,
          rowsFailed: 0,
        };

        const batchAck = await input.callbacks.onProgress({
          state: 'RUNNING_DATA',
          ddlOutcomes: [...ddlOutcomes],
          tables: [...tables],
          validationResults,
        });
        if (batchAck.pauseRequested) {
          let ack = await input.callbacks.onProgress({
            state: 'PAUSED',
            ddlOutcomes: [...ddlOutcomes],
            tables: [...tables],
            validationResults,
            event: {
              level: 'INFO',
              stage: 'PAUSED',
              message: `Paused safely on ${tableId} at ${inserted}/${totalSourceRows} rows.`,
            },
          });
          while (ack.pauseRequested && !ack.cancelRequested) {
            await new Promise((resolve) => setTimeout(resolve, 750));
            ack = await input.callbacks.onProgress({
              state: 'PAUSED',
              ddlOutcomes: [...ddlOutcomes],
              tables: [...tables],
              validationResults,
            });
          }
          if (ack.cancelRequested) {
            tables[tIdx] = {
              tableId,
              status: 'CANCELLED',
              rowsSource: totalSourceRows,
              rowsInserted: inserted,
              rowsFailed: 0,
            };
            await input.callbacks.onProgress({
              state: 'CANCELLED',
              ddlOutcomes: [...ddlOutcomes],
              tables: [...tables],
              validationResults,
              event: {
                level: 'WARNING',
                stage: 'CANCELLED',
                message: 'Migration cancelled safely from paused state.',
              },
              completed: true,
            });
            return 'CANCELLED';
          }
        }
        if (batchAck.cancelRequested) {
          tables[tIdx] = {
            tableId,
            status: 'CANCELLED',
            rowsSource: totalSourceRows,
            rowsInserted: inserted,
            rowsFailed: 0,
          };
          await input.callbacks.onProgress({
            state: 'CANCELLED',
            ddlOutcomes: [...ddlOutcomes],
            tables: [...tables],
            validationResults,
            event: { level: 'WARNING', stage: 'CANCELLED', message: 'Migration cancelled safely.' },
            completed: true,
          });
          return 'CANCELLED';
        }
      }

      tables[tIdx] = {
        tableId,
        status: 'COMPLETED',
        rowsSource: totalSourceRows,
        rowsInserted: inserted,
        rowsFailed: 0,
      };
    }

    // Stage 3: ADD_FOREIGN_KEY constraints (after data is loaded!)
    for (let i = 0; i < input.ddlStatements.length; i += 1) {
      const stmt = input.ddlStatements[i];
      if (!stmt || stmt.stage !== 'ADD_FOREIGN_KEY') continue;
      if (stmt.sql.startsWith('-- SKIPPED')) {
        ddlOutcomes[i] = {
          stage: stmt.stage,
          tableId: stmt.tableId,
          status: 'SKIPPED',
          message: stmt.sql,
        };
        hasWarnings = true;
        continue;
      }
      try {
        await pgTargetPool.query(stmt.sql);
        ddlOutcomes[i] = { stage: stmt.stage, tableId: stmt.tableId, status: 'APPLIED' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'FK constraint creation failed';
        ddlOutcomes[i] = {
          stage: stmt.stage,
          tableId: stmt.tableId,
          status: 'FAILED',
          message: msg,
        };
        hasWarnings = true;
      }
    }

    // Stage 4: Post-migration row-count validation
    await input.callbacks.onProgress({
      state: 'VALIDATING',
      ddlOutcomes: [...ddlOutcomes],
      tables: [...tables],
      validationResults,
      event: {
        level: 'INFO',
        stage: 'VALIDATING',
        message: 'Validating source vs. target row counts.',
      },
    });

    let allCountsMatched = true;
    for (const tableId of input.orderedTableIds) {
      const { table } = splitTableId(tableId);
      const srcCount = await countSourceRows(tableId);
      const tgtRes = await pgTargetPool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM ${quotePg(table)}`,
      );
      const tgtCount = Number(tgtRes.rows[0]?.cnt ?? 0);
      const passed = srcCount === tgtCount;
      if (!passed) allCountsMatched = false;
      validationResults.push({
        tableId,
        sourceCount: srcCount,
        targetCount: tgtCount,
        status: passed ? 'PASSED' : 'MISMATCH',
      });
    }

    const finalState: ExecutorState = !allCountsMatched
      ? 'FAILED'
      : hasWarnings
        ? 'COMPLETED_WITH_WARNINGS'
        : 'COMPLETED';

    await input.callbacks.onProgress({
      state: finalState,
      ddlOutcomes: [...ddlOutcomes],
      tables: [...tables],
      validationResults: [...validationResults],
      event: {
        level: finalState === 'FAILED' ? 'ERROR' : hasWarnings ? 'WARNING' : 'INFO',
        stage: finalState,
        message:
          finalState === 'COMPLETED'
            ? 'Migration and row-count validation completed successfully.'
            : finalState === 'COMPLETED_WITH_WARNINGS'
              ? 'Migration completed with warnings (review skipped/failed FK constraints).'
              : 'Row-count validation detected a mismatch.',
      },
      completed: true,
    });

    return finalState;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unexpected migration error';
    await input.callbacks.onProgress({
      state: 'FAILED',
      ddlOutcomes: [...ddlOutcomes],
      tables: [...tables],
      validationResults: [...validationResults],
      errorMessage: msg,
      event: { level: 'ERROR', stage: 'FAILED', message: msg },
      completed: true,
    });
    return 'FAILED';
  } finally {
    await mysqlConn?.end().catch(() => {});
    await pgSourcePool?.end().catch(() => {});
    await pgTargetPool?.end().catch(() => {});
  }
}
