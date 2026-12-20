# Phase 4 — Controlled DDL Execution & Batched Data Migration

**Status**: Complete (End-to-End Vertical Slice for `MySQL / PostgreSQL → PostgreSQL` Targets)  
**Non-Negotiable Safety Rule**: Phase 3 approval **never** automatically starts execution. A separate, explicit **Start Migration** confirmation action is required.

---

## 1. Execution Architecture & Data Path

```text
Source DB (MySQL / PostgreSQL)
  │  Bounded batches (LIMIT / OFFSET inside agent memory)
  ▼
Self-Hosted Migration Agent (apps/agent)
  │  Executes approved DDL -> transfers batches -> adds FKs -> validates row counts
  │  Uses @databridge/database-adapters (drivers stay isolated there)
  ▼
Target PostgreSQL DB
```

- **Cloud API (`apps/api`)** handles only plan verification, encrypted transient credential dispatch (AES-256-GCM, strictly in memory), state tracking, cancellation flags, sanitized events, and validation summaries.
- **Zero customer rows** ever transit the cloud API or browser.

---

## 2. Execution State Machine

`APPROVED` → `QUEUED` → `RUNNING_DDL` → `RUNNING_DATA` → `VALIDATING` → `COMPLETED` | `COMPLETED_WITH_WARNINGS` | `FAILED` | `CANCELLED`

- `COMPLETED` is reached **only** after post-migration `SELECT COUNT(*)` validation matches on every selected table with zero skipped/failed FK constraints.
- `COMPLETED_WITH_WARNINGS` is used when all row counts match but skipped/deferred FK warnings exist.
- Cancellation is cooperative—stops safely at the next batch boundary without interrupting an in-flight transaction.

---

## 3. Modules Built

### `apps/api`

| File                                                  | Responsibility                                                                                                                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/services/execution-store.ts`                     | Execution gate verifying `status === 'APPROVED'`, explicit `confirmTargetWrites === true`, and recomputed SHA-256 `planFingerprint` (`timingSafeEqual`). Tracks DDL outcomes, per-table metrics, validation results, sanitized events, and cooperative `cancelRequested`. |
| `src/routes/migrations.routes.ts`                     | `POST /api/v1/migrations/:id/start` (`202 Accepted`), `GET /api/v1/migrations/:id/progress`, `POST /api/v1/migrations/:id/cancel`.                                                                                                                                        |
| `src/services/agent-dispatcher.ts`                    | Enqueues typed `EXECUTE_MIGRATION` commands with AES-256-GCM encrypted transient credentials for the authorized online agent.                                                                                                                                             |
| `src/routes/agent-gateway.routes.ts`                  | Added authenticated `POST /api/v1/agent-gateway/progress` for live telemetry updates and cooperative cancellation acknowledgement.                                                                                                                                        |
| `src/services/__tests__/execution-store.unit.test.ts` | Unit tests verifying DRAFT block, missing confirmation block, fingerprint mismatch block, valid queueing, and cooperative cancel.                                                                                                                                         |

### `packages/database-adapters` & `apps/agent`

| File                                                             | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database-adapters/src/execution/migration-executor.ts` | `runApprovedMigration()` keeps `mysql2` and `pg` isolated inside `database-adapters`. Runs 4 stages: (1) `CREATE_TABLE` DDL in topological order, (2) bounded batched parameterized `INSERT` inside `BEGIN`/`COMMIT`/`ROLLBACK` transactions, (3) `ADD_FOREIGN_KEY` DDL after data load (respecting `-- SKIPPED`), (4) `SELECT COUNT(*)` validation on both source and target. Always closes connections in `finally`. |
| `apps/agent/src/index.ts`                                        | Handles `EXECUTE_MIGRATION` commands, enforces agent/project scope and destination host allowlist, decrypts transient credentials strictly in memory, invokes `runApprovedMigration()`, and streams progress updates back to the API.                                                                                                                                                                                  |

### `apps/web`

Updated `apps/web/src/app/features/connections/connections.component.ts` and `connections-api.service.ts`:

- **Phase 4 Execution Panel** appears **only after** `plan.status === 'APPROVED'` (for PostgreSQL targets).
- Displays explicit warning that target objects and data will be modified and partial commits may remain on failure/cancellation.
- Collects transient source & target passwords (cleared from signals immediately on submit, never stored) + batch size (default `500`) + confirmation checkbox.
- Polls `GET /api/v1/migrations/:id/progress` every `1s` displaying state badge, per-table `rowsInserted / rowsSource`, **Cancel Safely** button, and final **Row-Count Validation Report**.

---

## 4. API Contracts

| Endpoint                              | Purpose                                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/migrations/:id/start`   | Verifies approved plan, fingerprint, explicit confirmation, and agent eligibility; dispatches `EXECUTE_MIGRATION` (`202 Accepted`). |
| `GET /api/v1/migrations/:id/progress` | Returns live state, DDL outcomes, per-table metrics, validation results, and sanitized events.                                      |
| `POST /api/v1/migrations/:id/cancel`  | Sets cooperative cancellation flag checked between batches.                                                                         |
| `POST /api/v1/agent-gateway/progress` | Agent-authenticated telemetry push (zero customer rows).                                                                            |

---

## 5. Verification Summary

- `pnpm build` — **PASS** (all 6 packages + 4 apps)
- `pnpm typecheck` — **PASS** (all 10 projects)
- `@databridge/api` tests — **PASS (`9 / 9` — approval + execution gate)**
- `@databridge/schema-converter` tests — **PASS (`6 / 6`)**
- `@databridge/database-adapters` unit tests — **PASS (`21 / 21`)**
- `pnpm lint` & `pnpm format:check` — **PASS**

---

## 6. How to Run Live (`MySQL → PostgreSQL`)

Ensure `pnpm dev:api`, `pnpm dev:agent`, and `pnpm dev:web` are running (restart `pnpm dev:agent` after pulling/building Phase 4 changes):

1. Open `http://localhost:4200/connections`.
2. **Step 1 (Source)**: Test MySQL (`suraj_trade_iam`) → auto-discovers tables.
3. **Step 2 (Select Tables)**: Check the tables to migrate (include parent tables to avoid skipped FKs).
4. **Step 3 (Target DB)**: Choose **PostgreSQL**, enter `new_db` details, and click **Test Target Connection**.
5. **Step 4 (Review Draft)**: Click **Generate Schema & DDL Preview** → check warning acknowledgement → **Approve Plan** → **Confirm Approval**.
6. In **Phase 4 · Execute Approved Migration**, enter transient source/target passwords, check the confirmation box, and click **Start Migration**.

---

## 7. Remaining Hardening Items

- Oracle target execution (`oracledb` `executeMany` array binding + LOB handling).
- Durable database-persisted execution state & per-batch checkpoints (resuming across agent crashes).
- Cooperative **Pause / Resume** UI buttons.
- Deterministic row-level checksums and identity/sequence alignment checks.
- Persistent Prisma metadata storage + Auth/RBAC middleware.
