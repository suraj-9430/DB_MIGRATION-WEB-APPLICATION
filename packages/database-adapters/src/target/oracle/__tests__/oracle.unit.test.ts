import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Connection } from 'oracledb';
import { OracleAdapter } from '../oracle.adapter.js';
import {
  OracleAdapterError,
  buildOracleConnectString,
  validateOracleConfig,
} from '../oracle.config.js';

describe('OracleAdapter (unit / mocked driver)', () => {
  it('builds explicit SERVICE_NAME and SID connect descriptors', () => {
    const svc = buildOracleConnectString(
      'db.internal',
      1521,
      'SERVICE_NAME',
      'FREEPDB1',
      'verify-full',
    );
    assert.ok(svc.includes('PROTOCOL=TCPS'));
    assert.ok(svc.includes('(SERVICE_NAME=FREEPDB1)'));

    const sid = buildOracleConnectString('localhost', 1521, 'SID', 'XE', 'disable');
    assert.ok(sid.includes('PROTOCOL=TCP'));
    assert.ok(sid.includes('(SID=XE)'));
  });

  it('rejects invalid Oracle identifier characters', () => {
    assert.throws(
      () =>
        validateOracleConfig({
          host: 'localhost',
          port: 1521,
          connectBy: 'SERVICE_NAME',
          identifier: 'BAD)(DESC',
          user: 'u',
          password: 'p',
        }),
      OracleAdapterError,
    );
  });

  it('executes DDL and executeMany array binding with commit and safe close', async () => {
    const executedSql: string[] = [];
    let commitCount = 0;
    let closed = false;
    let manyCount = 0;

    const fakeConn: Connection = {
      async execute(sql) {
        executedSql.push(sql);
        return {};
      },
      async executeMany(sql, binds) {
        executedSql.push(sql);
        manyCount = binds.length;
        return { rowsAffected: binds.length };
      },
      async commit() {
        commitCount += 1;
      },
      async rollback() {},
      async close() {
        closed = true;
      },
    };

    const adapter = new OracleAdapter(
      {
        host: 'localhost',
        port: 1521,
        connectBy: 'SERVICE_NAME',
        identifier: 'FREEPDB1',
        user: 'migration_user',
        password: 'secret',
        sslMode: 'disable',
      },
      { connectionFactory: async () => fakeConn },
    );

    await adapter.connect();
    await adapter.createTable({
      schema: 'MIG',
      name: 'users',
      columns: [
        { name: 'id', dataType: 'NUMBER(19,0)', nullable: false },
        { name: 'email', dataType: 'VARCHAR2(200 CHAR)', nullable: false },
      ],
    });
    const inserted = await adapter.insertBatch('users', [
      { id: 1, email: 'a@example.com' },
      { id: 2, email: 'b@example.com' },
    ]);
    await adapter.close();

    assert.equal(inserted, 2);
    assert.equal(manyCount, 2);
    assert.equal(commitCount, 1);
    assert.equal(closed, true);
    assert.ok(executedSql.some((s) => s.includes('CREATE TABLE "users"')));
    assert.ok(executedSql.some((s) => s.includes('INSERT INTO "users"')));
  });
});
