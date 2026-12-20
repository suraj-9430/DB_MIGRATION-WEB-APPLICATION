import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateMigrationPreflight } from '../../routes/migrations.routes.js';
import { AgentDispatcher } from '../agent-dispatcher.js';

describe('Step 5B — Preflight evaluation & fail-closed production dispatcher', () => {
  it('blocks preflight when plan is DRAFT, fingerprint mismatches, or target is unsupported', () => {
    const draft = evaluateMigrationPreflight({
      migrationId: 'mig-1',
      planVersion: 1,
      status: 'DRAFT',
      planFingerprint: 'abc123',
      targetDialect: 'postgresql',
      summary: { tables: 2, blockerWarnings: 0, reviewWarnings: 1, lossyWarnings: 0 },
    });
    assert.equal(draft.ready, false);
    assert.ok(draft.blockers.some((b) => b.includes('not APPROVED')));
    assert.equal(draft.warnings.length, 1);

    const mismatch = evaluateMigrationPreflight(
      {
        migrationId: 'mig-1',
        planVersion: 1,
        status: 'APPROVED',
        planFingerprint: 'abc123',
        targetDialect: 'postgresql',
        summary: { tables: 2, blockerWarnings: 0, reviewWarnings: 0, lossyWarnings: 0 },
      },
      'wrong-fp',
    );
    assert.equal(mismatch.ready, false);
    assert.ok(mismatch.blockers.some((b) => b.includes('fingerprint')));

    const oracle = evaluateMigrationPreflight({
      migrationId: 'mig-1',
      planVersion: 1,
      status: 'APPROVED',
      planFingerprint: 'abc123',
      targetDialect: 'oracle',
      summary: { tables: 2, blockerWarnings: 0, reviewWarnings: 0, lossyWarnings: 0 },
    });
    assert.equal(oracle.ready, false);
    assert.ok(oracle.blockers.some((b) => b.includes('oracle')));
  });

  it('passes preflight for a valid APPROVED PostgreSQL plan with matching fingerprint', () => {
    const ok = evaluateMigrationPreflight(
      {
        migrationId: 'mig-2',
        planVersion: 3,
        status: 'APPROVED',
        planFingerprint: 'sha256-exact',
        targetDialect: 'postgresql',
        summary: { tables: 4, blockerWarnings: 0, reviewWarnings: 2, lossyWarnings: 1 },
      },
      'sha256-exact',
    );
    assert.equal(ok.ready, true);
    assert.equal(ok.blockers.length, 0);
    assert.equal(ok.warnings.length, 2);
  });

  it('fails closed when AgentDispatcher is constructed without commandLedger in production', () => {
    const previous = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      assert.throws(
        () => new AgentDispatcher('prod-secret', 15_000, 10_000),
        /AgentCommandLedger is required/,
      );
    } finally {
      process.env['NODE_ENV'] = previous;
    }
  });
});
