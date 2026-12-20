import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSchemaConversionPlan } from '@databridge/schema-converter';
import type { Db } from 'mongodb';
import { AgentCommandError, AgentCommandLedger } from '../agent-command-ledger.js';
import { ConnectionRegistryError, ConnectionRegistryService } from '../connection-registry.js';
import { MigrationExecutionStore } from '../execution-store.js';
import { SchemaPlanStore } from '../plan-store.js';

describe('Step 4 — Connections CRUD, AgentCommandLedger & MongoDB read-path hydration', () => {
  it('supports Connection CRUD, version conflict, secret rotation and archive without exposing secrets', async () => {
    const registry = new ConnectionRegistryService({ getDb: () => null });
    const created = await registry.createConnection(
      {
        name: 'Orders PG',
        projectId: 'proj-1',
        agentId: 'agt-1',
        databaseType: 'postgresql',
        role: 'SOURCE',
        config: {
          host: 'db.internal',
          port: 5432,
          databaseName: 'orders',
          username: 'readonly',
          sslMode: 'require',
        },
        secret: { password: 'NeverLeakThisPassword!' },
      },
      'client-1',
      'user-1',
      'corr-1',
    );

    assert.equal(created.secretConfigured, true);
    assert.equal(JSON.stringify(created).includes('NeverLeakThisPassword!'), false);

    // Cross-tenant denial
    await assert.rejects(
      () => registry.getConnection(created.id, 'client-other'),
      (err: unknown) => err instanceof ConnectionRegistryError && err.statusCode === 403,
    );

    // Update + stale version conflict
    const updated = await registry.updateConnection(
      created.id,
      { name: 'Orders PG Primary', expectedVersion: 1 },
      'client-1',
      'user-1',
      'corr-2',
    );
    assert.equal(updated.name, 'Orders PG Primary');

    await assert.rejects(
      () =>
        registry.updateConnection(
          created.id,
          { name: 'Stale', expectedVersion: 1 },
          'client-1',
          'user-1',
          'corr-3',
        ),
      (err: unknown) => err instanceof ConnectionRegistryError && err.code === 'VERSION_CONFLICT',
    );

    // Secret rotation returns metadata only
    const rotated = await registry.rotateSecret(created.id, 'client-1', 'user-1', 'corr-4');
    assert.equal(rotated.secretVersion, 2);

    // Soft-archive disables connection
    const archived = await registry.archiveConnection(created.id, 'client-1', 'user-1', 'corr-5');
    assert.equal(archived.status, 'DISABLED');
  });

  it('tracks versioned agent commands with allowlist, scope, expiry and idempotent ack', async () => {
    let nowMs = Date.parse('2026-12-20T10:00:00.000Z');
    const ledger = new AgentCommandLedger({ getDb: () => null, now: () => new Date(nowMs) });

    await assert.rejects(
      () =>
        ledger.createCommand({
          commandType: 'RUN_ARBITRARY_SHELL',
          agentId: 'agt-1',
          clientId: 'cli-1',
          projectId: 'proj-1',
          correlationId: 'corr-1',
        }),
      (err: unknown) => err instanceof AgentCommandError && err.code === 'VALIDATION_ERROR',
    );

    const cmd = await ledger.createCommand({
      commandType: 'TEST_CONNECTION',
      agentId: 'agt-1',
      clientId: 'cli-1',
      projectId: 'proj-1',
      correlationId: 'corr-2',
      ttlMs: 30_000,
    });
    assert.equal(cmd.status, 'CREATED');
    assert.equal(cmd.protocolVersion, '1.0');

    // Wrong project rejected
    await assert.rejects(
      () => ledger.acknowledgeCommand(cmd.commandId, 'agt-1', 'proj-other', 'RECEIVED'),
      (err: unknown) => err instanceof AgentCommandError && err.code === 'COMMAND_SCOPE_MISMATCH',
    );

    // Idempotent lifecycle progression
    const rec = await ledger.acknowledgeCommand(cmd.commandId, 'agt-1', 'proj-1', 'RECEIVED');
    assert.equal(rec.status, 'RECEIVED');
    const ok = await ledger.acknowledgeCommand(cmd.commandId, 'agt-1', 'proj-1', 'SUCCEEDED', {
      code: 'OK',
      message: 'Connected in 24ms',
    });
    assert.equal(ok.status, 'SUCCEEDED');
    // Duplicate ack after terminal state is idempotent
    const dup = await ledger.acknowledgeCommand(cmd.commandId, 'agt-1', 'proj-1', 'FAILED');
    assert.equal(dup.status, 'SUCCEEDED');

    // Expiry check on unacknowledged command
    const expiring = await ledger.createCommand({
      commandType: 'DISCOVER_SCHEMA',
      agentId: 'agt-1',
      clientId: 'cli-1',
      projectId: 'proj-1',
      correlationId: 'corr-3',
      ttlMs: 5_000,
    });
    nowMs += 10_000;
    await assert.rejects(
      () => ledger.acknowledgeCommand(expiring.commandId, 'agt-1', 'proj-1', 'RECEIVED'),
      (err: unknown) => err instanceof AgentCommandError && err.code === 'COMMAND_EXPIRED',
    );
  });

  it('hydrates schema_plans and migration_executions from MongoDB after simulated restart', async () => {
    const planDocs = new Map<string, Record<string, unknown>>();
    const execDocs = new Map<string, Record<string, unknown>>();

    const fakeDb = {
      collection(name: string) {
        if (name === 'schema_plans') {
          return {
            async updateOne(
              filter: { migrationId: string },
              update: { $set: Record<string, unknown> },
            ) {
              planDocs.set(filter.migrationId, { ...filter, ...update.$set });
            },
            async findOne(filter: { migrationId: string }) {
              return planDocs.get(filter.migrationId) ?? null;
            },
          };
        }
        if (name === 'migration_executions') {
          return {
            async updateOne(
              filter: { executionId: string },
              update: { $set: Record<string, unknown>; $setOnInsert?: Record<string, unknown> },
            ) {
              const id = String(update.$set['migrationId'] ?? filter.executionId);
              execDocs.set(id, { ...filter, ...update.$setOnInsert, ...update.$set });
            },
            async findOne(filter: { migrationId: string }) {
              return execDocs.get(filter.migrationId) ?? null;
            },
          };
        }
        return {
          async insertOne() {},
          async updateOne() {},
        };
      },
    } as unknown as Db;

    // Store #1 writes plan & approves it
    const store1 = new SchemaPlanStore({ getDb: () => fakeDb });
    const draft = store1.saveDraft(
      buildSchemaConversionPlan({
        sourceDialect: 'mysql',
        sourceVersion: '8.0',
        targetDialect: 'postgresql',
        tables: [
          {
            schema: 'app',
            name: 'users',
            columns: [{ name: 'id', dataType: 'int', nullable: false, isPrimaryKey: true }],
            primaryKeys: ['id'],
            foreignKeys: [],
          },
        ],
      }),
    );
    store1.approvePlan({
      migrationId: draft.migrationId,
      planFingerprint: draft.planFingerprint,
      acknowledgeWarnings: true,
      actorId: 'admin-1',
      correlationId: 'corr-plan',
    });

    const execStore1 = new MigrationExecutionStore({ getDb: () => fakeDb });
    const approvedPlan = store1.getPlan(draft.migrationId);
    assert.ok(approvedPlan);
    execStore1.startExecution({
      plan: approvedPlan,
      submittedFingerprint: approvedPlan.planFingerprint,
      confirmTargetWrites: true,
      agentId: 'agt-1',
      projectId: 'proj-1',
      startedBy: 'admin-1',
      batchSize: 100,
    });

    await new Promise((r) => setTimeout(r, 10));

    // Store #2 simulates fresh process after API restart (empty in-memory maps!)
    const store2 = new SchemaPlanStore({ getDb: () => fakeDb });
    const hydratedPlan = await store2.getPlanAsync(draft.migrationId);
    assert.ok(hydratedPlan);
    assert.equal(hydratedPlan.status, 'APPROVED');
    assert.equal(hydratedPlan.planFingerprint, draft.planFingerprint);

    const execStore2 = new MigrationExecutionStore({ getDb: () => fakeDb });
    const hydratedExec = await execStore2.getByMigrationIdAsync(draft.migrationId);
    assert.ok(hydratedExec);
    assert.equal(hydratedExec.state, 'QUEUED');
    assert.equal(hydratedExec.planFingerprint, draft.planFingerprint);
  });
});
