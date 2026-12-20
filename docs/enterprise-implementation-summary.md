# DataBridge — Enterprise Backend Foundation & Angular Management Console

Summary of the end-to-end delivery across backend foundation, MongoDB-backed domain APIs, agent execution hardening, and live Angular 21 pages.

## Backend (`apps/api`)

| Component                    | File(s)                                                                     | Behavior                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Pagination & Sort Allowlists | `src/utils/pagination.ts`                                                   | Bounded `pageSize` (max 100), allowlisted sort fields, email normalization.                            |
| Structured Redacted Logger   | `src/middleware/request-logger.ts`                                          | JSON request logs with `correlationId`, status, duration; never logs headers/bodies/passwords.         |
| Auth & RBAC Middleware       | `src/middleware/auth.ts`, `src/middleware/rbac.ts`                          | Opaque SHA-256 session tokens (`dbses_...`), `requireAuth()`, `requireRole()`.                         |
| Auth Service & Routes        | `src/services/auth-service.ts`, `src/routes/auth.routes.ts`                 | `/api/v1/auth/{register,login,logout,me}` using `node:crypto` `scrypt` + `timingSafeEqual`.            |
| Readiness Endpoint           | `src/app.ts`                                                                | `GET /api/v1/health/ready` reports MongoDB connectivity without exposing URI.                          |
| Clients, Members & Projects  | `src/services/tenant-service.ts`, `src/routes/{clients,projects}.routes.ts` | Tenant-scoped CRUD, memberships, project archive, append-only audit logs.                              |
| Saved Connections Registry   | `src/services/connection-registry.ts`, `src/routes/connections.routes.ts`   | `GET/POST /api/v1/connections` storing metadata + opaque `secretRef` ONLY (never plaintext passwords). |
| Audit Events Query           | `src/routes/audit.routes.ts`                                                | `GET /api/v1/audit-events` with action filter & tenant scope.                                          |

## Agent Hardening (`apps/agent`)

- `apps/agent/src/index.ts`: `handleExecuteMigration` now rejects expired commands (`expiresAt <= Date.now()`) before opening database connections or running DDL.

## Angular Console (`apps/web`)

- `src/app/core/platform-api.service.ts`: Typed `HttpClient` service for all new APIs.
- `/dashboard`: Live KPI counts from `/health`, `/api/v1/clients`, `/api/v1/projects`, `/api/v1/connections`, `/api/v1/agents`.
- `/agents`: Single-use enrollment token generator (shown once with Copy button), live agent list, credential rotation (shown once), and revoke action.
- `/clients`: Create & list tenant client organizations.
- `/projects`: Create, list & archive migration projects.
- `/audit-settings`: Searchable append-only audit log table with correlation IDs.

## Security & Remaining Scope

- **Zero plaintext secrets:** Passwords use `scrypt`, session/enrollment/agent tokens are SHA-256 hashed, and saved connections store opaque `secretRef` strings only.
- **Customer row path unchanged:** Zero customer rows pass through Express API, MongoDB Atlas, or Redis.
- **Deferred (not claimed complete):** Dual-agent Mode B mTLS/relay data plane, durable per-batch MongoDB checkpoints inside `migration-executor.ts`, Oracle target live execution, BullMQ worker wiring, and dedicated Angular Login screen / HTTP auth interceptor.
