import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSchemaConversionPlan } from '@databridge/schema-converter';
import { ExecutionGateError, MigrationExecutionStore } from '../execution-store.js';
import { SchemaPlanStore } from '../plan-store.js';

function makeApprovedPlan() {
  const planStore = new SchemaPlanStore();
  const built = buildSchemaConversionPlan({
    sourceDialect: 'mysql',
    sourceVersion: '8.0',
    targetDialect: 'postgresql',
    targetVersion: '16',
    tables: [
      {
        schema: 'suraj_trade_iam',
        name: 'organizations',
        columns: [
          { name: 'id', dataType: 'int', nullable: false, isPrimaryKey: true },
          { name: 'name', dataType: 'varchar(120)', nullable: false, isPrimaryKey: false },
        ],
        primaryKeys: ['id'],
        foreignKeys: [],
      },
    ],
  });
  const draft = planStore.saveDraft(built);
  planStore.approvePlan({
    migrationId: draft.migrationId,
    planFingerprint: draft.planFingerprint,
    acknowledgeWarnings: true,
    actorId: 'engineer-1',
    correlationId: 'corr-1',
  });
  const approved = planStore.getPlan(draft.migrationId);
  assert.ok(approved);
  return { draft, approved };
}

describe('MigrationExecutionStore execution gate', () => {
  it('blocks execution for DRAFT (unapproved) plans', () => {
    const store = new MigrationExecutionStore();
    const { draft } = makeApprovedPlan();
    assert.throws(
      () =>
        store.startExecution({
          plan: draft,
          submittedFingerprint: draft.planFingerprint,
          confirmTargetWrites: true,
          agentId: 'local-agent',
          projectId: 'local-project',
          startedBy: 'engineer-1',
          batchSize: 500,
        }),
      (err: unknown) => err instanceof ExecutionGateError && err.code === 'PLAN_NOT_APPROVED',
    );
  });

  it('blocks execution without explicit target-write confirmation', () => {
    const store = new MigrationExecutionStore();
    const { approved } = makeApprovedPlan();
    assert.throws(
      () =>
        store.startExecution({
          plan: approved,
          submittedFingerprint: approved.planFingerprint,
          confirmTargetWrites: false,
          agentId: 'local-agent',
          projectId: 'local-project',
          startedBy: 'engineer-1',
          batchSize: 500,
        }),
      (err: unknown) => err instanceof ExecutionGateError && err.code === 'CONFIRMATION_REQUIRED',
    );
  });

  it('blocks execution on fingerprint mismatch', () => {
    const store = new MigrationExecutionStore();
    const { approved } = makeApprovedPlan();
    assert.throws(
      () =>
        store.startExecution({
          plan: approved,
          submittedFingerprint: 'f'.repeat(64),
          confirmTargetWrites: true,
          agentId: 'local-agent',
          projectId: 'local-project',
          startedBy: 'engineer-1',
          batchSize: 500,
        }),
      (err: unknown) =>
        err instanceof ExecutionGateError && err.code === 'PLAN_FINGERPRINT_MISMATCH',
    );
  });

  it('queues valid approved execution and supports cooperative cancel', () => {
    const store = new MigrationExecutionStore();
    const { approved } = makeApprovedPlan();
    const record = store.startExecution({
      plan: approved,
      submittedFingerprint: approved.planFingerprint,
      confirmTargetWrites: true,
      agentId: 'local-agent',
      projectId: 'local-project',
      startedBy: 'engineer-1',
      batchSize: 500,
    });
    assert.equal(record.state, 'QUEUED');
    assert.equal(record.tables.length, 1);

    const cancelled = store.requestCancel(approved.migrationId);
    assert.equal(cancelled.cancelRequested, true);
  });

  it('handles idempotent cooperative pause and resume transitions', () => {
    const store = new MigrationExecutionStore();
    const { approved } = makeApprovedPlan();
    store.startExecution({
      plan: approved,
      submittedFingerprint: approved.planFingerprint,
      confirmTargetWrites: true,
      agentId: 'local-agent',
      projectId: 'local-project',
      startedBy: 'engineer-1',
      batchSize: 500,
    });

    const pausing = store.requestPause(approved.migrationId);
    assert.equal(pausing.state, 'PAUSING');
    assert.equal(pausing.pauseRequested, true);

    // Duplicate pause is idempotent
    const pausingAgain = store.requestPause(approved.migrationId);
    assert.equal(pausingAgain.events.length, pausing.events.length);

    const resuming = store.requestResume(approved.migrationId);
    assert.equal(resuming.state, 'RESUMING');
    assert.equal(resuming.pauseRequested, false);
  });
});
