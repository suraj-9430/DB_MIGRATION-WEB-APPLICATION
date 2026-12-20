import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBatchIdempotencyKey,
  classifyExecutionError,
  computeBackoffDelayMs,
  decideCheckpointRecovery,
  type DurableCheckpoint,
} from '../checkpoint/recovery.js';

function makeCheckpoint(commitState: DurableCheckpoint['commitState']): DurableCheckpoint {
  return {
    executionId: 'exec-1',
    migrationId: 'mig-1',
    planFingerprint: 'abc123def4567890fedcba0987654321',
    tableId: 'public.users',
    batchSequence: 2,
    lastCommittedKey: { id: 1000 },
    rowCount: 500,
    commitState,
    idempotencyKey: buildBatchIdempotencyKey(
      'exec-1',
      'abc123def4567890fedcba0987654321',
      'public.users',
      2,
    ),
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
}

describe('data-transfer recovery & retry', () => {
  it('classifies transient, ambiguous-commit, config/security and permanent errors', () => {
    assert.equal(
      classifyExecutionError({ code: '40P01', message: 'deadlock detected' }),
      'TRANSIENT',
    );
    assert.equal(
      classifyExecutionError({ code: 'ETIMEDOUT', message: 'commit timeout' }),
      'AMBIGUOUS_COMMIT',
    );
    assert.equal(
      classifyExecutionError({ code: '28P01', message: 'password failed' }),
      'CONFIG_OR_SECURITY',
    );
    assert.equal(classifyExecutionError(new Error('invalid input syntax')), 'PERMANENT');
  });

  it('computes bounded exponential backoff with jitter', () => {
    const d1 = computeBackoffDelayMs(1, { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 500 }, 0);
    const d2 = computeBackoffDelayMs(2, { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 500 }, 1);
    const d10 = computeBackoffDelayMs(10, { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 500 }, 1);
    assert.equal(d1, 100);
    assert.equal(d2, 250);
    assert.equal(d10, 500);
  });

  it('never blindly replays ambiguous commits during crash recovery', () => {
    assert.equal(
      decideCheckpointRecovery(makeCheckpoint('COMMITTED'), 1000, 1000),
      'SKIP_ALREADY_COMMITTED',
    );
    assert.equal(decideCheckpointRecovery(makeCheckpoint('PENDING'), 500, 1000), 'SAFE_TO_RETRY');
    assert.equal(
      decideCheckpointRecovery(makeCheckpoint('AMBIGUOUS'), 1000, 1000),
      'SKIP_ALREADY_COMMITTED',
    );
    assert.equal(
      decideCheckpointRecovery(makeCheckpoint('AMBIGUOUS'), 600, 1000),
      'REQUIRES_MANUAL_REVIEW',
    );
  });
});
