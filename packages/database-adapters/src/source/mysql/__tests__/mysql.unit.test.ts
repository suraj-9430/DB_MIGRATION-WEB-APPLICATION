import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MySQLAdapter, type MySQLConnectionLike } from '../mysql.adapter.js';
import {
  MySQLConfigValidationError,
  validateMySQLConfig,
  type MySQLAdapterConfig,
} from '../mysql.config.js';
import {
  MySQLAdapterError,
  classifyMySQLError,
  sanitizeMySQLErrorMessage,
} from '../mysql.errors.js';

const baseConfig: MySQLAdapterConfig = {
  host: 'localhost',
  port: 3306,
  database: 'company_db',
  user: 'root',
  password: 'super-secret-mysql-password',
};

describe('mysql.config', () => {
  it('validates local config and applies defaults', () => {
    const validated = validateMySQLConfig(baseConfig);
    assert.equal(validated.host, 'localhost');
    assert.equal(validated.port, 3306);
    assert.equal(validated.ssl, false);
  });

  it('supports explicit TLS verification', () => {
    const validated = validateMySQLConfig({ ...baseConfig, sslMode: 'verify-full' });
    assert.deepEqual(validated.ssl, { rejectUnauthorized: true });
  });

  it('rejects malformed host, invalid port and empty database', () => {
    assert.throws(
      () => validateMySQLConfig({ ...baseConfig, host: 'mysql://localhost' }),
      MySQLConfigValidationError,
    );
    assert.throws(
      () => validateMySQLConfig({ ...baseConfig, port: 70000 }),
      MySQLConfigValidationError,
    );
    assert.throws(
      () => validateMySQLConfig({ ...baseConfig, database: '' }),
      MySQLConfigValidationError,
    );
  });
});

describe('mysql.errors', () => {
  it('redacts passwords and mysql URIs', () => {
    const safe = sanitizeMySQLErrorMessage(
      'failed mysql://root:myPass@localhost:3306/db password=myPass raw myPass',
      ['myPass'],
    );
    assert.equal(safe.includes('myPass'), false);
    assert.equal(safe.includes('mysql://[REDACTED]'), true);
  });

  it('classifies auth, bad db, network and timeout errors', () => {
    assert.equal(
      classifyMySQLError({ code: 'ER_ACCESS_DENIED_ERROR' }, { operation: 'connect' }).code,
      'AUTHENTICATION',
    );
    assert.equal(
      classifyMySQLError({ code: 'ER_BAD_DB_ERROR' }, { operation: 'connect', database: 'x' }).code,
      'DATABASE_NOT_FOUND',
    );
    assert.equal(
      classifyMySQLError({ code: 'ECONNREFUSED' }, { operation: 'connect', host: 'h', port: 3306 })
        .code,
      'NETWORK',
    );
    assert.equal(
      classifyMySQLError({ code: 'ETIMEDOUT' }, { operation: 'connect', host: 'h', port: 3306 })
        .code,
      'TIMEOUT',
    );
  });
});

describe('MySQLAdapter lifecycle', () => {
  it('connects, runs SELECT 1, and closes cleanly', async () => {
    let queriedSql = '';
    let endCount = 0;
    const fakeConn: MySQLConnectionLike = {
      async query(opts) {
        queriedSql = opts.sql;
        return [[{ ok: 1 }]];
      },
      async end() {
        endCount += 1;
      },
    };

    const adapter = new MySQLAdapter(baseConfig, {
      connectionFactory: async () => fakeConn,
    });

    assert.equal(await adapter.testConnection(), true);
    assert.equal(queriedSql, 'SELECT 1 AS ok');
    assert.equal(endCount, 1);
    assert.equal(adapter.isConnected(), false);
  });

  it('cleans up connection if health query fails', async () => {
    let endCount = 0;
    const failingConn: MySQLConnectionLike = {
      async query() {
        throw Object.assign(new Error('access denied'), { code: 'ER_ACCESS_DENIED_ERROR' });
      },
      async end() {
        endCount += 1;
      },
    };

    const adapter = new MySQLAdapter(baseConfig, {
      connectionFactory: async () => failingConn,
    });

    await assert.rejects(
      () => adapter.connect(),
      (err: unknown) =>
        err instanceof MySQLAdapterError &&
        err.code === 'AUTHENTICATION' &&
        !err.message.includes(baseConfig.password),
    );
    assert.equal(endCount, 1);
  });
});
