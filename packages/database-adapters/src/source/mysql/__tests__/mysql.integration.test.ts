import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MySQLAdapter } from '../mysql.adapter.js';
import { loadMySQLConfigFromEnv } from '../mysql.config.js';
import { MySQLAdapterError } from '../mysql.errors.js';

const envConfig = loadMySQLConfigFromEnv();

if (!envConfig) {
  console.log(
    '[mysql.integration.test] SKIPPED: Set MYSQL_HOST, MYSQL_PORT, MYSQL_DATABASE, MYSQL_USER, MYSQL_PASSWORD to run live MySQL integration tests.',
  );
}

describe('MySQLAdapter integration (opt-in)', { skip: !envConfig }, () => {
  if (!envConfig) {
    return;
  }

  it('connects and passes SELECT 1 health check', async () => {
    const adapter = new MySQLAdapter(envConfig);
    try {
      assert.equal(await adapter.testConnection(), true);
    } finally {
      await adapter.close();
    }
  });

  it('fails cleanly with AUTHENTICATION error on wrong password', async () => {
    const badPassword = `invalid-${Date.now()}`;
    const adapter = new MySQLAdapter({
      ...envConfig,
      password: badPassword,
      connectTimeoutMillis: 3000,
    });
    try {
      await assert.rejects(
        () => adapter.connect(),
        (err: unknown) =>
          err instanceof MySQLAdapterError &&
          err.code === 'AUTHENTICATION' &&
          !err.message.includes(badPassword),
      );
    } finally {
      await adapter.close();
    }
  });

  it('fails cleanly with DATABASE_NOT_FOUND on invalid database name', async () => {
    const adapter = new MySQLAdapter({
      ...envConfig,
      database: `nonexistent_db_${Date.now()}`,
      connectTimeoutMillis: 3000,
    });
    try {
      await assert.rejects(
        () => adapter.connect(),
        (err: unknown) => err instanceof MySQLAdapterError && err.code === 'DATABASE_NOT_FOUND',
      );
    } finally {
      await adapter.close();
    }
  });

  it('fails cleanly on unreachable host within timeout', async () => {
    const adapter = new MySQLAdapter({
      ...envConfig,
      host: 'nonexistent.invalid.databridge.local',
      connectTimeoutMillis: 1500,
    });
    try {
      await assert.rejects(
        () => adapter.connect(),
        (err: unknown) =>
          err instanceof MySQLAdapterError && (err.code === 'NETWORK' || err.code === 'TIMEOUT'),
      );
    } finally {
      await adapter.close();
    }
  });
});
