export type ValidationLayer =
  | 'OBJECT_EXISTENCE'
  | 'ROW_COUNT'
  | 'CHECKSUM'
  | 'SAMPLING'
  | 'NULL_AND_RANGE'
  | 'REFERENTIAL_INTEGRITY'
  | 'SEQUENCE_ALIGNMENT';

export type ValidationStatus = 'PASSED' | 'WARNING' | 'FAILED' | 'SKIPPED';

export interface ValidationCheckResult {
  readonly layer: ValidationLayer;
  readonly tableTaskId: string;
  readonly status: ValidationStatus;
  readonly sourceCount?: string;
  readonly targetCount?: string;
  readonly details?: Record<string, unknown>;
}

export interface ValidationSummary {
  readonly jobId: string;
  readonly overallStatus: ValidationStatus;
  readonly checksPassed: number;
  readonly checksWithWarnings: number;
  readonly checksFailed: number;
}
