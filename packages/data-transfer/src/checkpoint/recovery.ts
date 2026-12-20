export type ExecutionErrorClass =
  'TRANSIENT' | 'PERMANENT' | 'AMBIGUOUS_COMMIT' | 'CONFIG_OR_SECURITY';

export type CheckpointCommitState = 'PENDING' | 'COMMITTED' | 'AMBIGUOUS' | 'RECONCILED' | 'FAILED';

export interface DurableCheckpoint {
  readonly executionId: string;
  readonly migrationId: string;
  readonly planFingerprint: string;
  readonly tableId: string;
  readonly batchSequence: number;
  readonly lastCommittedKey: Record<string, unknown> | null;
  readonly rowCount: number;
  readonly commitState: CheckpointCommitState;
  readonly idempotencyKey: string;
  readonly updatedAt: string;
}

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 4,
  baseDelayMs: 250,
  maxDelayMs: 5_000,
};

export function buildBatchIdempotencyKey(
  executionId: string,
  planFingerprint: string,
  tableId: string,
  batchSequence: number,
): string {
  return `${executionId}:${planFingerprint.slice(0, 16)}:${tableId}:${batchSequence}`;
}

export function computeBackoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  randomValue = Math.random(),
): number {
  const safeAttempt = Math.max(1, attempt);
  const exponential = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (safeAttempt - 1));
  const jitter = Math.floor(exponential * 0.25 * Math.max(0, Math.min(1, randomValue)));
  return Math.min(policy.maxDelayMs, exponential + jitter);
}

export function classifyExecutionError(err: unknown): ExecutionErrorClass {
  const raw =
    typeof err === 'object' && err !== null ? (err as { code?: unknown; message?: unknown }) : {};
  const code = typeof raw.code === 'string' ? raw.code.toUpperCase() : '';
  const message = (typeof raw.message === 'string' ? raw.message : String(err)).toLowerCase();

  if (
    code === '28P01' ||
    code === '42501' ||
    code === 'ER_ACCESS_DENIED_ERROR' ||
    message.includes('ora-01017') ||
    message.includes('fingerprint') ||
    message.includes('unauthorized') ||
    message.includes('permission denied')
  ) {
    return 'CONFIG_OR_SECURITY';
  }

  if (
    code === '08006' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    message.includes('commit timeout') ||
    message.includes('connection terminated unexpectedly') ||
    message.includes('lost connection during commit')
  ) {
    return 'AMBIGUOUS_COMMIT';
  }

  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === '40001' ||
    code === '40P01' ||
    code === 'ER_LOCK_DEADLOCK' ||
    code === '57P03' ||
    message.includes('deadlock') ||
    message.includes('temporarily unavailable')
  ) {
    return 'TRANSIENT';
  }

  return 'PERMANENT';
}

export type ReconciliationDecision =
  'SKIP_ALREADY_COMMITTED' | 'SAFE_TO_RETRY' | 'REQUIRES_MANUAL_REVIEW';

/**
 * Determines the safe recovery action for an incomplete/ambiguous checkpoint
 * on agent restart. Never blindly replays an ambiguous commit.
 */
export function decideCheckpointRecovery(
  checkpoint: DurableCheckpoint,
  targetRowCountForTable: number,
  expectedCumulativeRowsAfterBatch: number,
): ReconciliationDecision {
  if (checkpoint.commitState === 'COMMITTED' || checkpoint.commitState === 'RECONCILED') {
    return 'SKIP_ALREADY_COMMITTED';
  }
  if (checkpoint.commitState === 'PENDING' || checkpoint.commitState === 'FAILED') {
    return 'SAFE_TO_RETRY';
  }
  // AMBIGUOUS: use target-side evidence before retrying.
  if (targetRowCountForTable >= expectedCumulativeRowsAfterBatch) {
    return 'SKIP_ALREADY_COMMITTED';
  }
  return 'REQUIRES_MANUAL_REVIEW';
}
