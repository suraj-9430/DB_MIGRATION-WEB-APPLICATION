# Phase 4.1 — Execution Hardening & Reliability

**Status**: Implemented & Unit-Verified _(live Oracle integration pending an Oracle instance)_  
**Guardrail**: Phase 3 approval remains strictly authorization-only. Phase 4 execution starts only after an explicit **Start Migration** confirmation.

---

## Workstreams Implemented

### Workstream A — Oracle Target Execution (`packages/database-adapters`)

- Extended `src/target/oracle/oracledb.d.ts` with `executeMany`, `commit`, `rollback`, and `ExecuteOptions`.
- Implemented `createTable`, `insertBatch` (parameterized `executeMany` array binding with explicit `commit`/`rollback`), `createIndexes`, `createConstraints`, and `executeDDL` (`autoCommit: true` per statement, accounting for Oracle's implicit DDL commit behavior).
- Automatic Oracle user/schema creation (`createSchema`) is explicitly blocked by policy.
- Added mocked unit tests in `src/target/oracle/__tests__/oracle.unit.test.ts` (`3/3` pass). _Live Oracle integration test is pending an Oracle environment._

### Workstream B — Durable Checkpoint Schema (`prisma/schema.prisma`)

Added metadata models (no customer rows or plaintext passwords):

- `ExecutionStatus` enum (`APPROVED`, `PREFLIGHT`, `QUEUED`, `RUNNING_DDL`, `RUNNING_DATA`, `PAUSING`, `PAUSED`, `RESUMING`, `VALIDATING`, `COMPLETED`, `COMPLETED_WITH_WARNINGS`, `FAILED`, `CANCELLED`).
- `CheckpointCommitState` enum (`PENDING`, `COMMITTED`, `AMBIGUOUS`, `RECONCILED`, `FAILED`).
- Models: `MigrationExecution`, `TableTransfer`, `TransferCheckpoint`, `BatchAttempt`, and `MigrationEvent` with unique constraints and indexes bound to `planFingerprint` and `batchSequence`.

### Workstream C — Crash Recovery & Retry Helpers (`packages/data-transfer`)

- `src/checkpoint/recovery.ts`:
  - `classifyExecutionError()` → `TRANSIENT`, `PERMANENT`, `AMBIGUOUS_COMMIT`, `CONFIG_OR_SECURITY`.
  - `buildBatchIdempotencyKey()` → deterministic per-execution/fingerprint/table/batch key.
  - `computeBackoffDelayMs()` → bounded exponential backoff with jitter.
  - `decideCheckpointRecovery()` → never blindly replays `AMBIGUOUS` commits (`SKIP_ALREADY_COMMITTED` / `SAFE_TO_RETRY` / `REQUIRES_MANUAL_REVIEW`).
- Unit tests in `src/__tests__/recovery.unit.test.ts` (`3/3` pass).

### Workstream D — Pause / Resume & Events (`apps/api`, `apps/agent`, `apps/web`)

- `apps/api/src/services/execution-store.ts`: Added `PAUSING`, `PAUSED`, `RESUMING`, `pauseRequested`, idempotent `requestPause()`, and `requestResume()`.
- `apps/api/src/routes/migrations.routes.ts`: Added `POST /api/v1/migrations/:id/pause`, `POST /api/v1/migrations/:id/resume`, and `GET /api/v1/migrations/:id/events`.
- `apps/api/src/routes/agent-gateway.routes.ts`: Returns `{ pauseRequested, cancelRequested }` on `POST /api/v1/agent-gateway/progress`.
- `packages/database-adapters/src/execution/migration-executor.ts` & `apps/agent/src/index.ts`: Cooperatively pauses at safe batch boundaries, reports `PAUSED`, waits until resumed or cancelled, and continues cleanly from the settled batch.
- `apps/web`: Added **Pause** / **Resume** buttons alongside **Cancel Safely**, tied strictly to server-confirmed state.

---

## Known Limitations / Remaining Verification

- **Live Oracle test**: Not executed because no Oracle instance/credentials are configured on this machine (mocked unit tests pass).
- **Live PostgreSQL metadata DB wiring**: Prisma schema models are defined and ready; repository wiring into `apps/api` and replacing the in-memory `Map` stores requires a running metadata PostgreSQL database and Auth/RBAC setup.
