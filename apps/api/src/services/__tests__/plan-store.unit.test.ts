import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSchemaConversionPlan } from '@databridge/schema-converter';
import { PlanApprovalError, SchemaPlanStore } from '../plan-store.js';

function createSampleDraft(withBlocker = false) {
  return buildSchemaConversionPlan({
    sourceDialect: 'mysql',
    sourceVersion: '8.0',
    targetDialect: 'postgresql',
    targetVersion: '16',
    tables: [
      {
        schema: 'suraj_trade_iam',
        name: 'branch_info',
        columns: [
          { name: 'id', dataType: 'int', nullable: false, isPrimaryKey: true },
          {
            name: 'status',
            dataType: withBlocker ? 'geometry' : "enum('ACTIVE','INACTIVE')",
            nullable: false,
            isPrimaryKey: false,
          },
        ],
        primaryKeys: ['id'],
        foreignKeys: [],
      },
    ],
  });
}

describe('SchemaPlanStore approval lifecycle', () => {
  it('approves a valid DRAFT plan with acknowledgement and records PLAN_APPROVED audit event', () => {
    const store = new SchemaPlanStore();
    const draft = store.saveDraft(createSampleDraft(false));
    assert.equal(draft.status, 'DRAFT');

    const result = store.approvePlan({
      migrationId: draft.migrationId,
      planFingerprint: draft.planFingerprint,
      acknowledgeWarnings: true,
      actorId: 'engineer-1',
      correlationId: 'corr-1',
    });

    assert.equal(result.status, 'APPROVED');
    assert.equal(result.approvedBy, 'engineer-1');
    assert.equal(result.planFingerprint, draft.planFingerprint);
    assert.equal(store.getAuditEvents(draft.migrationId).length, 1);
  });

  it('rejects approval when REVIEW/LOSSY warnings are not acknowledged', () => {
    const store = new SchemaPlanStore();
    const draft = store.saveDraft(createSampleDraft(false));

    assert.throws(
      () =>
        store.approvePlan({
          migrationId: draft.migrationId,
          planFingerprint: draft.planFingerprint,
          acknowledgeWarnings: false,
          actorId: 'engineer-1',
          correlationId: 'corr-2',
        }),
      (err: unknown) =>
        err instanceof PlanApprovalError && err.code === 'APPROVAL_ACKNOWLEDGEMENT_REQUIRED',
    );
    assert.equal(store.getPlan(draft.migrationId)?.status, 'DRAFT');
  });

  it('rejects approval when BLOCKER warning exists even if acknowledged', () => {
    const store = new SchemaPlanStore();
    const draft = store.saveDraft(createSampleDraft(true));

    assert.throws(
      () =>
        store.approvePlan({
          migrationId: draft.migrationId,
          planFingerprint: draft.planFingerprint,
          acknowledgeWarnings: true,
          actorId: 'engineer-1',
          correlationId: 'corr-3',
        }),
      (err: unknown) => err instanceof PlanApprovalError && err.code === 'PLAN_HAS_BLOCKERS',
    );
  });

  it('rejects approval on fingerprint mismatch', () => {
    const store = new SchemaPlanStore();
    const draft = store.saveDraft(createSampleDraft(false));

    assert.throws(
      () =>
        store.approvePlan({
          migrationId: draft.migrationId,
          planFingerprint: '0'.repeat(64),
          acknowledgeWarnings: true,
          actorId: 'engineer-1',
          correlationId: 'corr-4',
        }),
      (err: unknown) =>
        err instanceof PlanApprovalError && err.code === 'PLAN_FINGERPRINT_MISMATCH',
    );
  });

  it('is idempotent on duplicate approval retry without duplicating audit events', () => {
    const store = new SchemaPlanStore();
    const draft = store.saveDraft(createSampleDraft(false));

    const first = store.approvePlan({
      migrationId: draft.migrationId,
      planFingerprint: draft.planFingerprint,
      acknowledgeWarnings: true,
      actorId: 'engineer-1',
      correlationId: 'corr-5',
    });
    const second = store.approvePlan({
      migrationId: draft.migrationId,
      planFingerprint: draft.planFingerprint,
      acknowledgeWarnings: true,
      actorId: 'engineer-2',
      correlationId: 'corr-6',
    });

    assert.equal(first.auditEventId, second.auditEventId);
    assert.equal(first.approvedBy, second.approvedBy);
    assert.equal(store.getAuditEvents(draft.migrationId).length, 1);
  });
});
