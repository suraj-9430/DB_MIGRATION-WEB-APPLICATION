import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PostgreSQLConfigValidationError,
  loadPostgreSQLConfigFromEnv,
  sanitizePostgreSQLConfig,
  validatePostgreSQLConfig,
  type PostgreSQLAdapterConfig,
} from '../postgres.config.js';
import {
  PostgreSQLAdapterError,
  classifyPostgreSQLError,
  sanitizeErrorMessage,
} from '../postgres.errors.js';
import {
  mapColumnRow,
  mapConstraintRow,
  mapIndexRow,
  mapSchemaRow,
  mapTableRow,
} from '../postgres.mapper.js';
import {
  PostgreSQLAdapter,
  type PgPoolLike,
  type PostgreSQLAdapterLogEntry,
} from '../postgresql.adapter.js';

const baseConfig: PostgreSQLAdapterConfig = {
  host: 'localhost',
  port: 5432,
  database: 'company_db',
  user: 'databridge_reader',
  password: 'super-secret-password',
};

describe('postgres.config', () => {
  it('validates a local configuration and applies safe defaults', () => {
    const validated = validatePostgreSQLConfig(baseConfig);
    assert.equal(validated.host, 'localhost');
    assert.equal(validated.port, 5432);
    assert.equal(validated.database, 'company_db');
    assert.equal(validated.readOnly, true);
    assert.equal(validated.excludeSystemSchemas, true);
    assert.equal(validated.maxPoolSize, 5);
    assert.equal(validated.ssl, false);
  });

  it('supports explicit TLS without silently disabling verification', () => {
    const sslTrue = validatePostgreSQLConfig({ ...baseConfig, ssl: true });
    assert.deepEqual(sslTrue.ssl, { rejectUnauthorized: true });

    const verifyFull = validatePostgreSQLConfig({
      ...baseConfig,
      ssl: {
        mode: 'verify-full',
        ca: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----',
      },
    });
    assert.deepEqual(verifyFull.ssl, {
      rejectUnauthorized: true,
      ca: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----',
    });
  });

  it('rejects invalid host, port, database, user and timeout values', () => {
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, host: 'postgresql://localhost' }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, host: '   ' }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, port: 0 }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, port: 70000 }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, database: '' }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, user: '' }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, connectionTimeoutMillis: 10 }),
      PostgreSQLConfigValidationError,
    );
    assert.throws(
      () => validatePostgreSQLConfig({ ...baseConfig, ssl: { mode: 'verify-full', ca: '  ' } }),
      PostgreSQLConfigValidationError,
    );
  });

  it('sanitizes config summary without exposing password', () => {
    const validated = validatePostgreSQLConfig(baseConfig);
    const sanitized = sanitizePostgreSQLConfig(validated);
    assert.equal('password' in sanitized, false);
    assert.equal(sanitized.host, 'localhost');
    assert.equal(sanitized.sslMode, 'disable');
  });

  it('loads env config only when all required POSTGRES_* variables are set', () => {
    assert.equal(loadPostgreSQLConfigFromEnv({ POSTGRES_HOST: 'localhost' }), null);
    const loaded = loadPostgreSQLConfigFromEnv({
      POSTGRES_HOST: 'db.internal',
      POSTGRES_PORT: '5433',
      POSTGRES_DATABASE: 'company_db',
      POSTGRES_USER: 'reader',
      POSTGRES_PASSWORD: 'secret',
    });
    assert.deepEqual(loaded, {
      host: 'db.internal',
      port: 5433,
      database: 'company_db',
      user: 'reader',
      password: 'secret',
    });
  });
});

describe('postgres.errors', () => {
  it('redacts passwords and connection URIs from error messages', () => {
    const msg =
      'connect failed for postgresql://admin:mySecret!@host:5432/db password=mySecret! raw mySecret!';
    const safe = sanitizeErrorMessage(msg, ['mySecret!']);
    assert.equal(safe.includes('mySecret!'), false);
    assert.equal(safe.includes('postgresql://[REDACTED]'), true);
  });

  it('classifies authentication, network, timeout, permission and cancellation errors', () => {
    const auth = classifyPostgreSQLError(
      { code: '28P01', message: 'password authentication failed for super-secret-password' },
      { operation: 'connect', secretValues: ['super-secret-password'] },
    );
    assert.equal(auth.code, 'AUTHENTICATION');
    assert.equal(auth.retryable, false);
    assert.equal(auth.message.includes('super-secret-password'), false);

    const network = classifyPostgreSQLError(
      { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND bad-host' },
      { operation: 'connect', host: 'bad-host', port: 5432 },
    );
    assert.equal(network.code, 'NETWORK');
    assert.equal(network.retryable, true);

    const timeout = classifyPostgreSQLError(
      new Error('Connection terminated due to connection timeout'),
      { operation: 'connect', host: 'localhost', port: 5432 },
    );
    assert.equal(timeout.code, 'TIMEOUT');
    assert.equal(timeout.retryable, true);

    const perm = classifyPostgreSQLError(
      { code: '42501', message: 'permission denied for table secrets' },
      { operation: 'discoverTables' },
    );
    assert.equal(perm.code, 'PERMISSION');

    const cancelled = classifyPostgreSQLError(
      { code: '57014', message: 'canceling statement due to user request' },
      { operation: 'discoverColumns' },
    );
    assert.equal(cancelled.code, 'CANCELLED');

    const missingDb = classifyPostgreSQLError(
      { code: '3D000', message: 'database "missing" does not exist' },
      { operation: 'connect', database: 'missing' },
    );
    assert.equal(missingDb.code, 'CONFIGURATION');
  });
});

describe('postgres.mapper', () => {
  it('maps schemas and tables accurately', () => {
    assert.deepEqual(mapSchemaRow({ schema_name: 'public' }), {
      name: 'public',
      isDefault: true,
    });
    assert.deepEqual(
      mapTableRow({
        schema_name: 'public',
        table_name: 'events',
        relation_kind: 'p',
        estimated_rows: '1200',
      }),
      {
        schema: 'public',
        name: 'events',
        tableType: 'PARTITIONED TABLE',
        estimatedRows: '1200',
      },
    );
  });

  it('maps columns preserving length, precision, scale, nullability, defaults and flags', () => {
    const col = mapColumnRow({
      column_name: 'salary',
      ordinal_position: 4,
      data_type: 'numeric(12,2)',
      udt_name: 'numeric',
      char_length: null,
      numeric_precision: 12,
      numeric_scale: 2,
      is_nullable: false,
      column_default: '0.00',
      is_identity: false,
      is_generated: false,
    });
    assert.deepEqual(col, {
      name: 'salary',
      ordinalPosition: 4,
      dataType: 'numeric(12,2)',
      udtName: 'numeric',
      precision: 12,
      scale: 2,
      nullable: false,
      defaultValue: '0.00',
      isIdentity: false,
      isGenerated: false,
    });
  });

  it('maps composite indexes and constraints preserving column ordering', () => {
    const idx = mapIndexRow({
      index_name: 'idx_emp_dept_email',
      schema_name: 'public',
      table_name: 'employees',
      is_unique: true,
      is_primary: false,
      access_method: 'btree',
      predicate: '(active = true)',
      columns: ['department_id', 'email'],
    });
    assert.deepEqual(idx.columns, ['department_id', 'email']);
    assert.equal(idx.isUnique, true);
    assert.equal(idx.accessMethod, 'btree');
    assert.equal(idx.predicate, '(active = true)');

    const fk = mapConstraintRow({
      constraint_name: 'fk_emp_dept',
      schema_name: 'public',
      table_name: 'employees',
      constraint_type: 'f',
      columns: ['tenant_id', 'department_id'],
      referenced_schema: 'public',
      referenced_table: 'departments',
      referenced_columns: ['tenant_id', 'id'],
      on_update_code: 'a',
      on_delete_code: 'c',
      check_expression: null,
    });
    assert.deepEqual(fk, {
      name: 'fk_emp_dept',
      schema: 'public',
      table: 'employees',
      type: 'FOREIGN_KEY',
      columns: ['tenant_id', 'department_id'],
      referencedSchema: 'public',
      referencedTable: 'departments',
      referencedColumns: ['tenant_id', 'id'],
      onUpdate: 'NO ACTION',
      onDelete: 'CASCADE',
    });
  });
});

describe('PostgreSQLAdapter lifecycle & discovery', () => {
  it('connects, executes parameterized discovery queries, logs safely and closes idempotently', async () => {
    const calls: Array<{ text: string; values?: readonly unknown[] }> = [];
    const logs: PostgreSQLAdapterLogEntry[] = [];
    let endCount = 0;

    const fakePool: PgPoolLike = {
      async query(text, values) {
        calls.push({ text, ...(values ? { values } : {}) });
        if (text.includes('FROM pg_namespace')) {
          return { rows: [{ schema_name: 'public' }] as never };
        }
        if (text.includes('relkind IN')) {
          return {
            rows: [
              {
                schema_name: 'public',
                table_name: 'employees',
                relation_kind: 'r',
                estimated_rows: '10',
              },
            ] as never,
          };
        }
        return { rows: [{ ok: 1 }] as never };
      },
      async end() {
        endCount += 1;
      },
    };

    const adapter = new PostgreSQLAdapter(baseConfig, {
      poolFactory: () => fakePool,
      logger: (entry) => logs.push(entry),
    });

    await adapter.connect();
    assert.equal(adapter.isConnected(), true);
    assert.equal(await adapter.testConnection(), true);

    const schemas = await adapter.discoverSchemas();
    assert.deepEqual(schemas, [{ name: 'public', isDefault: true }]);

    const tables = await adapter.discoverTables('public');
    assert.equal(tables[0]?.name, 'employees');
    assert.deepEqual(calls.at(-1)?.values, ['public']);

    // Idempotent close
    await adapter.close();
    await adapter.close();
    assert.equal(adapter.isConnected(), false);
    assert.equal(endCount, 1);

    // Ensure password never appears in structured logs
    assert.equal(JSON.stringify(logs).includes(baseConfig.password), false);
  });

  it('cleans up partial pool if initial health check fails', async () => {
    let endCount = 0;
    const failingPool: PgPoolLike = {
      async query() {
        throw Object.assign(new Error('password authentication failed'), { code: '28P01' });
      },
      async end() {
        endCount += 1;
      },
    };

    const adapter = new PostgreSQLAdapter(baseConfig, {
      poolFactory: () => failingPool,
    });

    await assert.rejects(
      () => adapter.connect(),
      (err: unknown) =>
        err instanceof PostgreSQLAdapterError &&
        err.code === 'AUTHENTICATION' &&
        !err.message.includes(baseConfig.password),
    );
    assert.equal(endCount, 1);
    assert.equal(adapter.isConnected(), false);
  });

  it('rejects discovery before connect and rejects streamRows in Phase 2.1', async () => {
    const adapter = new PostgreSQLAdapter(baseConfig);
    await assert.rejects(
      () => adapter.discoverSchemas(),
      (err: unknown) => err instanceof PostgreSQLAdapterError && err.code === 'CONFIGURATION',
    );
    await assert.rejects(
      async () => {
        for await (const _row of adapter.streamRows('public', 'employees', { batchSize: 100 })) {
          // unreachable
        }
      },
      (err: unknown) => err instanceof PostgreSQLAdapterError,
    );
  });

  it('rejects empty schema/table identifiers', async () => {
    const fakePool: PgPoolLike = {
      async query() {
        return { rows: [{ ok: 1 }] as never };
      },
      async end() {},
    };
    const adapter = new PostgreSQLAdapter(baseConfig, { poolFactory: () => fakePool });
    await adapter.connect();
    await assert.rejects(
      () => adapter.discoverTables('  '),
      (err: unknown) => err instanceof PostgreSQLAdapterError && err.code === 'CONFIGURATION',
    );
    await assert.rejects(
      () => adapter.discoverColumns('public', ''),
      (err: unknown) => err instanceof PostgreSQLAdapterError && err.code === 'CONFIGURATION',
    );
    await adapter.close();
  });
});
