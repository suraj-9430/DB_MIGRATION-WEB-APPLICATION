# DataBridge — Step 3 Live Verification & Step 4 Implementation Summary

Tracks the live persistence verification for Step 3 and the completed Step 4 Connections & Agents implementation.

## Step 3 — Live MongoDB Persistence Verification (`databridge_step3_verify`)

Executed against a dedicated disposable MongoDB database (dropped after verification; dev `databridge_platform` was **not** modified).

| Verification Area                            | Result                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| Live `GET /health`                           | Passed (`connected: true`, `database: "databridge_step3_verify"`)               |
| `POST /api/v1/auth/register` (Users A & B)   | Passed (`201`; no plaintext password or `passwordHash` exposed)                 |
| Client update + optimistic concurrency       | Passed (`200` `version: 2`, stale `version: 1` returned `409 VERSION_CONFLICT`) |
| Last-active-OWNER protection                 | Passed (`409 LAST_ADMIN_PROTECTION`)                                            |
| Membership add / duplicate / role change     | Passed (`201`, `409`, `200 ENGINEER -> ADMIN`)                                  |
| Cross-tenant isolation (IDOR)                | Passed (`403 FORBIDDEN` on User B -> Client A & Project A)                      |
| Project create / update / soft-archive       | Passed (`201`, `200`, `200 ARCHIVED`)                                           |
| API restart durability (`SIGTERM` + restart) | Passed — clients, memberships, projects, and all audit events persisted         |
| `schema_plans` write persistence             | Passed (`status: "APPROVED"` confirmed directly in MongoDB after restart)       |
| Index verification                           | All 12 collections' indexes active (including unique constraints)               |

## Step 4 — Connections & Agents Implementation

### Pre-Step Gate: Restart-Safe MongoDB Read Paths

- `apps/api/src/services/plan-store.ts`: Added `getPlanAsync(migrationId)` to hydrate from `schema_plans` after API restart (stores full non-row plan metadata including `ddlStatements`, `mappings`, `dependencies`, `warnings`, `summary`). Wired into `GET /api/v1/schema-plan/:migrationId`.
- `apps/api/src/services/execution-store.ts`: Added `getByMigrationIdAsync(migrationId)` to hydrate from `migration_executions` after API restart (persists `events`). Wired into `GET /progress` and `GET /events`.

### Connections CRUD, Secret Rotation & Archive

- `apps/api/src/services/connection-registry.ts` & `apps/api/src/routes/connections.routes.ts`:
  - `GET /api/v1/connections/:id` (cross-tenant checked)
  - `PATCH /api/v1/connections/:id` (optimistic concurrency `version` check)
  - `POST /api/v1/connections/:id/rotate-secret` (rotates opaque `secretRef` version — never stores or returns plaintext passwords)
  - `POST /api/v1/connections/:id/archive` (soft-disables `status: "DISABLED"`)
  - Emits `CONNECTION_CREATED`, `CONNECTION_UPDATED`, `CONNECTION_SECRET_ROTATED`, and `CONNECTION_ARCHIVED` audit events.

### Durable Versioned Agent Command Ledger (`agent_commands`)

- `apps/api/src/db/collections.ts` & `apps/api/src/db/mongodb.ts`: Added `agent_commands` collection, `MongoAgentCommandDoc`, and indexes (`commandId` unique, `agentId + status + createdAt`, `expiresAt`).
- `apps/api/src/services/agent-command-ledger.ts` & `apps/api/src/routes/agents.routes.ts`:
  - Strict command allowlist (`protocolVersion: "1.0"`), SHA-256 hashed nonce, expiry enforcement, agent/project scope binding, and idempotent acknowledgements.
  - `GET /api/v1/agents/:agentId/commands`
  - `POST /api/v1/agents/:agentId/commands/:commandId/ack` (authenticated with per-agent Bearer secret)

### Two-Agent Data-Plane ADR

- See [adr-two-agent-data-plane.md](./adr-two-agent-data-plane.md) (design only; compares Direct mTLS vs. Dedicated Encrypted Streaming Relay).

## Verification Results

| Command                               | Result                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm --filter @databridge/api build` | Passed                                                                                              |
| `pnpm --filter @databridge/web build` | Passed                                                                                              |
| `pnpm typecheck` (all 10 projects)    | Passed                                                                                              |
| `pnpm --filter @databridge/api test`  | Passed (**30/30** — MongoDB 5, AgentRegistry 6, ExecutionStore 5, PlanStore 5, Platform 6, Step4 3) |
| `pnpm lint`                           | Passed                                                                                              |
| `pnpm format:check`                   | Passed                                                                                              |

## Explicitly Remaining (Not Yet Implemented)

- Live Oracle target execution inside `migration-executor.ts` (PG target execution is implemented; Oracle test connection exists).
- Dual-agent Mode B streaming relay / direct mTLS data plane.
- BullMQ/Redis worker processors in `apps/worker`.
- Dedicated Angular Login screen & `HttpInterceptor` for attaching user session tokens.
