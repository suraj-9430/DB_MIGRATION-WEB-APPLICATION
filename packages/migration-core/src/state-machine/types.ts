import type { MigrationJobStatus } from '@databridge/shared';

export interface StateTransitionContext {
  readonly actorId: string;
  readonly timestamp: string;
  readonly reason: string;
  readonly correlationId: string;
}

export interface StateTransitionEvent {
  readonly jobId: string;
  readonly from: MigrationJobStatus;
  readonly to: MigrationJobStatus;
  readonly context: StateTransitionContext;
}

export interface MigrationPlanSummary {
  readonly jobId: string;
  readonly planFingerprint: string;
  readonly tableOrder: readonly string[];
  readonly hasCircularDependencies: boolean;
  readonly warningCount: number;
}
