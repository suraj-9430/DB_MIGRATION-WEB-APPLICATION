import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { loadPostgreSQLConfigFromEnv } from '../postgres.config.js';
import { PostgreSQLAdapterError } from '../postgres.errors.js';
import { PostgreSQLAdapter } from '../postgresql.adapter.js';

const envConfig = loadPostgreSQLConfigFromEnv();

if (!envConfig) {
  console.log(
    '[postgres.integration.test] SKIPPED: Set POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DATABASE, POSTGRES_USER, POSTGRES_PASSWORD to run live PostgreSQL integration tests.',
  );
}

describe('PostgreSQLAdapter integration (opt-in)', { skip: !envConfig }, () => {
  if (!envConfig) {
    return;
  }

  const adapter = new PostgreSQLAdapter(envConfig);

  before(async () => {
    await adapter.connect();
  });

  after(async () => {
    await adapter.close();
  });

  it('connects and passes health check', async () => {
    assert.equal(await adapter.testConnection(), true);
  });

  it('discovers schemas, tables, columns, constraints and indexes', async () => {
    const schemas = await adapter.discoverSchemas();
    assert.ok(schemas.length > 0, 'Expected at least one non-system schema');

    const fallbackSchema = schemas[0];
    assert.ok(fallbackSchema, 'Expected first schema to be defined');
    const targetSchema = schemas.find((s) => s.name === 'public')?.name ?? fallbackSchema.name;
    const tables = await adapter.discoverTables(targetSchema);
    assert.ok(Array.isArray(tables));

    const firstTable = tables[0];
    if (firstTable) {
      const columns = await adapter.discoverColumns(targetSchema, firstTable.name);
      assert.ok(columns.length > 0, `Expected columns on ${targetSchema}.${firstTable.name}`);

      const indexes = await adapter.discoverIndexes(targetSchema, firstTable.name);
      assert.ok(Array.isArray(indexes));

      const constraints = await adapter.discoverConstraints(targetSchema, firstTable.name);
      assert.ok(Array.isArray(constraints));
    }
  });

  it('fails cleanly with sanitized AUTHENTICATION error on wrong password', async () => {
    const badPassword = `invalid-${Date.now()}`;
    const badAdapter = new PostgreSQLAdapter({
      ...envConfig,
      password: badPassword,
      connectionTimeoutMillis: 3000,
    });
    try {
      await assert.rejects(
        () => badAdapter.connect(),
        (err: unknown) =>
          err instanceof PostgreSQLAdapterError &&
          err.code === 'AUTHENTICATION' &&
          !err.message.includes(badPassword),
      );
    } finally {
      await badAdapter.close();
    }
  });

  it('fails cleanly on unreachable/invalid host within timeout', async () => {
    const badHostAdapter = new PostgreSQLAdapter({
      ...envConfig,
      host: 'nonexistent.invalid.databridge.local',
      connectionTimeoutMillis: 1500,
    });
    try {
      await assert.rejects(
        () => badHostAdapter.connect(),
        (err: unknown) =>
          err instanceof PostgreSQLAdapterError &&
          (err.code === 'NETWORK' || err.code === 'TIMEOUT'),
      );
    } finally {
      await badHostAdapter.close();
    }
  });
});
