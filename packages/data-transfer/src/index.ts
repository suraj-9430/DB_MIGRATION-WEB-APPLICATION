export * from './checkpoint/recovery.js';

import type { ErrorPolicy } from '@databridge/shared';

export interface TransferBatchConfig {
  readonly batchSize: number;
  readonly parallelTables: number;
  readonly maxRetries: number;
  readonly onError: ErrorPolicy;
}

export interface CheckpointRecord {
  readonly jobId: string;
  readonly tableTaskId: string;
  readonly lastCommittedKey: Record<string, unknown> | null;
  readonly rowsCommitted: string;
  readonly updatedAt: string;
}

export interface TableTransferProgress {
  readonly tableTaskId: string;
  readonly sourceTable: string;
  readonly targetTable: string;
  readonly rowsRead: string;
  readonly rowsWritten: string;
  readonly status: 'WAITING' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
}
