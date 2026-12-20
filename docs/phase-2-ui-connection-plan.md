# Phase 2 — Updated Plan: UI-Based Database Connection Management

> **Product Decision**: End users configure database connections through the **Angular web UI**, not by editing `.env` files. Environment variables (`POSTGRES_HOST`, `POSTGRES_PASSWORD`, etc.) are reserved strictly for local development and automated integration test fixtures.

**Core Architecture Rule**:  
The browser **never** connects directly to PostgreSQL, MySQL, or Oracle.  
`Angular UI → Express API → Self-Hosted Agent → Customer Database`

---

## Current Baseline (Already Done)

- **Phase 1 — Project Initialization**: Complete & verified (`pnpm` monorepo, Angular 21, Express 5, BullMQ worker shell, agent shell, 6 core packages, ESLint/Prettier, Docker Compose base). See `docs/phase-1-initialization.md`.
- **Phase 2.1 — PostgreSQL Source Adapter**: Implemented & unit-tested (`14/14` unit tests passing) inside `packages/database-adapters/src/source/postgres/`. Live integration test suite is opt-in and ready to run once a local PostgreSQL instance is configured. See `docs/phase-2-postgresql-adapter.md`.

---

## End-to-End Request Flow

```text
Angular Browser (apps/web)
  │  HTTPS (password sent transiently on create/rotate only; never stored in browser)
  ▼
Express REST API (apps/api)
  │  Validates payload, RBAC/project scope, agent eligibility
  │  Saves non-secret metadata + opaque secretRef in Metadata PostgreSQL (Prisma)
  │  Dispatches typed allowlisted command (TEST_CONNECTION / DISCOVER_SCHEMA)
  ▼
Self-Hosted Agent (apps/agent)
  │  Validates command schema, project scope & destination allowlist (SSRF protection)
  │  Resolves opaque secretRef via approved local secret provider
  │  Invokes static PostgreSQLAdapter (read-only session, bounded pool)
  │  Closes resources even on error; returns sanitized status/metadata ONLY
  ▼
Customer PostgreSQL (local or remote — reachable from agent network)
```

---

## Phase 2 Sub-Tasks & Delivery Order

Build a **thin vertical slice first** (`Angular form → API → Agent → PostgreSQL test → safe UI result`), then expand to full CRUD and schema discovery.

| Task    | Description                                                                                        | Current Status                               | Acceptance Criteria                                                                                                                                                       |
| ------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **2.1** | PostgreSQL source adapter (`pg`, config, errors, queries, mapper, unit + opt-in integration tests) | **Done (unit tested)**; live DB test pending | Local PG integration test passes                                                                                                                                          |
| **2.2** | **Shared Contracts & Metadata Model** (`packages/shared` + `prisma/schema.prisma`)                 | Pending                                      | Request/response DTOs (`role`, `sslMode`, `status`, `secretConfigured: boolean`, **no password in responses**); Prisma connection metadata model with indexes & migration |
| **2.3** | **Secret Provider Abstraction**                                                                    | Pending                                      | Opaque `secretRef` contract; local dev secret store / vault abstraction; zero plaintext passwords in DB, logs, or browser storage                                         |
| **2.4** | **Typed Agent Command Layer** (`apps/agent`)                                                       | Pending                                      | Allowlisted `TEST_CONNECTION` and `DISCOVER_SCHEMA` commands with schema validation, destination allowlist/SSRF checks, and `PostgreSQLAdapter` invocation                |
| **2.5** | **Express Connection API** (`apps/api`)                                                            | Pending                                      | `POST/GET/PATCH/DELETE /api/v1/connections`, `POST /:id/test`, `POST /:id/discover`; validation, audit events, rate limiting, project/agent scope checks                  |
| **2.6** | **Angular Connections Feature** (`apps/web`)                                                       | Pending                                      | List, Create/Edit (typed Reactive Forms), Details, Test trigger with live status, Delete confirmation; masked password cleared on submit; no browser persistence          |
| **2.7** | **Schema Discovery UI Flow** (`apps/web` + `apps/api` + `apps/agent`)                              | Pending                                      | Read-only schema/table/column/key/index discovery routed through agent and displayed in Angular; zero table rows transferred                                              |
| **2.8** | **Hardening & Verification**                                                                       | Pending                                      | Audit events, rate limits, secret redaction tests, SSRF tests, full `pnpm build`, `typecheck`, `lint`, `format:check`, unit + integration tests                           |

---

## Planned API Contracts (`/api/v1/connections`)

| Method / Route                          | Purpose                         | Security Rule                                                                                      |
| --------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `POST /api/v1/connections`              | Create connection               | Accept secret transiently; store `secretRef` only; return safe metadata + `secretConfigured: true` |
| `GET /api/v1/connections`               | List connections                | Filter by authorized project/client; no secrets                                                    |
| `GET /api/v1/connections/:id`           | Get connection details          | Non-secret config, status, `lastTestedAt`, `lastErrorCode`, `secretConfigured`                     |
| `PATCH /api/v1/connections/:id`         | Update metadata / rotate secret | Password optional (explicit rotation only); never return current value                             |
| `POST /api/v1/connections/:id/test`     | Test connection                 | Dispatch `TEST_CONNECTION` to assigned agent; return sanitized status/job ID                       |
| `POST /api/v1/connections/:id/discover` | Discover metadata               | Dispatch `DISCOVER_SCHEMA` to assigned agent; return metadata only (no row data)                   |
| `DELETE /api/v1/connections/:id`        | Delete connection               | Block if active migrations depend on it; revoke secret reference; write audit event                |

**Connection Status Lifecycle**:  
`NOT_TESTED` → `TESTING` → `CONNECTED` | `FAILED` | `DISABLED`  
_(A successful test is point-in-time; connections are re-tested when a migration starts.)_

---

## Angular UI Specification (`apps/web/src/app/features/connections/`)

- **Connections List**: Name, DB type, role (`SOURCE`/`TARGET`), project, host summary, status badge, last tested timestamp, assigned agent, and actions (View, Test, Edit, Delete).
- **Create / Edit Form** (typed Reactive Forms):
  - Fields: `name`, `databaseType` (PostgreSQL enabled initially), `role`, `projectId`, `agentId`, `host`, `port` (1–65535, default `5432`), `database`, `username`, `password` (required on create, optional on edit for rotation, masked, cleared on submit), `sslMode` (`disable` / `require` / `verify-full`).
  - UX rules: disable Test until form + agent are valid; prevent duplicate test submissions; show sanitized errors only (never stack traces or secrets); never store password in `localStorage`, `sessionStorage`, or `IndexedDB`.
- **Connection Details & Discovery View**: Safe metadata, last test result, and read-only schema/table/column explorer (after `2.7`).

---

## Security Controls Required

1. **No direct browser → database connectivity.**
2. **No plaintext passwords** in PostgreSQL metadata DB, logs, responses, audit payloads, or browser storage.
3. **Explicit SSL policy** (do not silently disable certificate verification; allow `disable` only when explicitly chosen for local dev).
4. **Typed allowlisted agent commands** only (`TEST_CONNECTION`, `DISCOVER_SCHEMA`)—no arbitrary SQL or shell commands from the cloud.
5. **Destination allowlist / SSRF controls** in the agent (block disallowed address ranges & cloud metadata endpoints where appropriate).
6. **Least-privilege DB accounts** for source discovery.
7. **Rate limiting & audit events** for create, update, rotate, test, discover, and delete operations.

---

## Out of Scope for Phase 2

- Oracle target adapter implementation (next phase after this vertical slice is accepted)
- MySQL connectivity
- Bulk data transfer & Oracle DDL generation
- CDC / live synchronization & AI SQL generation
- Full production multi-tenant deployment hardening beyond foundational controls

---

## Exit Gate Checklist

- [ ] User can enter and submit PostgreSQL connection details from the Angular UI
- [ ] API validates request and checks project/agent scope
- [ ] Password is absent from metadata DB, logs, responses, and browser storage
- [ ] Authorized agent receives typed `TEST_CONNECTION` command with `secretRef`
- [ ] Local PostgreSQL test succeeds through the agent (and live adapter integration test passes)
- [ ] Bad credentials / unreachable host / timeout produce sanitized UI diagnostics
- [ ] Saved connection metadata and status appear in Angular Connections list
- [ ] Read-only schema/table discovery works end-to-end with zero table rows transferred
- [ ] Create / update / test / delete actions emit audit events
- [ ] `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and tests pass (skipped tests reported explicitly)
