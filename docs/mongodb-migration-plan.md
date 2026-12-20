# DataBridge — MongoDB-Only Metadata Database Plan

This document tracks the migration of DataBridge's **application metadata database** from PostgreSQL/Prisma to **MongoDB Atlas** using the official `mongodb` Node.js driver (`apps/api` only).

> **Important boundary:** This change applies **only** to DataBridge's internal platform metadata store. Customer database support (PostgreSQL, MySQL, Oracle) in `packages/database-adapters` is unchanged.

## Security & Architecture Rules

- `mongodb` driver is installed **only** in `apps/api`.
- `apps/web` (Angular) and `apps/agent` (self-hosted agent) **never** receive `MONGODB_URI` or Atlas credentials.
- Customer database table rows and plaintext database passwords are **never** stored in MongoDB.
- Error messages from MongoDB are sanitized via `sanitizeMongoErrorMessage()` so credentials are never leaked in logs or HTTP responses.
- Redis remains responsible for BullMQ job orchestration, queues, and ephemeral coordination.
- Phase 3 approval remains strictly authorization-only (`DRAFT -> APPROVED`); Phase 4 execution requires separate explicit confirmation (`Start Migration`).

---

## Phase A — Repository Inventory

### Platform Metadata Files (Migrate / Eventually Retire)

| File / Config                              | Current Role                                              | Target State                                             |
| ------------------------------------------ | --------------------------------------------------------- | -------------------------------------------------------- |
| `prisma/schema.prisma`                     | PostgreSQL metadata schema + Phase 4.1 checkpoint models  | **Retained temporarily** for rollback until Atlas parity |
| `.env.example` (`DATABASE_URL`)            | Legacy PostgreSQL metadata connection string placeholder  | **Retained temporarily** alongside `MONGODB_URI`         |
| `infrastructure/docker/docker-compose.yml` | Local `metadata-db` PostgreSQL container for platform dev | Retain until team completes MongoDB Atlas cutover        |
| `apps/api/src/services/plan-store.ts`      | In-memory `SchemaPlanStore`                               | Replace with MongoDB repository after `MONGODB_URI` live |
| `apps/api/src/services/execution-store.ts` | In-memory `MigrationExecutionStore`                       | Replace with MongoDB repository after `MONGODB_URI` live |

### Customer Database Adapter Files (MUST Remain)

| File / Package                                                   | Role                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| `packages/database-adapters/src/source/postgres/*`               | Customer PostgreSQL source discovery & health adapter  |
| `packages/database-adapters/src/source/mysql/*`                  | Customer MySQL source discovery & health adapter       |
| `packages/database-adapters/src/target/oracle/*`                 | Customer Oracle target adapter (Thin mode)             |
| `packages/database-adapters/src/execution/migration-executor.ts` | Agent-side 4-stage DDL/transfer/FK/validation executor |
| `packages/schema-converter/*`                                    | Canonical IR & multi-target DDL emitters               |

---

## Phase B & C — Implemented Foundation

1. **Official Driver Installed** (`apps/api/package.json`)
   - Added `mongodb` (`^7.10.1`) exclusively to `@databridge/api`.
2. **Collection Registry & Document Types** (`apps/api/src/db/collections.ts`)
   - Typed `MONGO_COLLECTIONS` for all 16 metadata collections and core document interfaces (`MongoClientOrgDoc`, `MongoProjectDoc`, `MongoConnectionDoc`, `MongoSchemaPlanDoc`, `MongoMigrationCheckpointDoc`, `MongoAuditLogDoc`).
3. **Connection Lifecycle, Health & Indexes** (`apps/api/src/db/mongodb.ts`)
   - `loadMongoConfigFromEnv()`: parses `MONGODB_URI` and `MONGODB_DATABASE` (defaults to `databridge_platform`), returns `null` when unset, rejects invalid protocols and forbidden database characters.
   - `sanitizeMongoErrorMessage()`: redacts `mongodb://` and `mongodb+srv://` URIs from error strings.
   - `connectMongo()`: connects with pooling and timeouts, pings server, and runs idempotent `ensureMongoIndexes()`.
   - `checkMongoHealth()`: reports sanitized `{ provider, connected, database, latencyMs }` (never returns the URI).
   - `closeMongo()`: graceful client shutdown.
4. **API Startup, Shutdown, Env Loading & Health Endpoint**
   - `apps/api/src/config.ts`: Loads the monorepo root `.env` explicitly (`resolve(currentDir, '../../../.env')`) before `dotenv.config()` so `pnpm dev:api` picks up root environment variables without overriding existing shell vars.
   - `apps/api/src/index.ts`: connects to MongoDB at startup when `MONGODB_URI` is set (exits safely with sanitized error if unreachable); logs in-memory dev fallback when unset; closes MongoDB on `SIGINT`/`SIGTERM`.
   - `apps/api/src/app.ts`: `GET /health` includes `metadataStore` status from `checkMongoHealth()`.
5. **Unit Tests** (`apps/api/src/db/__tests__/mongodb.unit.test.ts`)
   - Covers unset/blank URI, valid `mongodb://` and `mongodb+srv://` parsing, invalid protocol rejection, forbidden DB name rejection, and credential redaction.

---

## How to Configure MongoDB Atlas (Next Steps)

1. In MongoDB Atlas, create a cluster and database user scoped strictly to `databridge_platform`.
2. Add your local IP (or cloud API egress IP) to the Atlas Network Access allowlist.
3. Copy `.env.example` to `.env` (never commit `.env`) and set:
   ```env
   MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net/databridge_platform?retryWrites=true&w=majority
   MONGODB_DATABASE=databridge_platform
   ```
4. Start the API (`pnpm dev:api`) and verify `GET http://localhost:3000/health` returns:
   ```json
   "metadataStore": { "provider": "mongodb", "connected": true, "database": "databridge_platform", "latencyMs": 12 }
   ```

## Verification Status

| Check                                   | Result                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pnpm --filter @databridge/api build`   | Passed                                                                                                |
| `pnpm typecheck` (all 10 projects)      | Passed                                                                                                |
| `pnpm --filter @databridge/api test`    | Passed (`15/15`, including 5 MongoDB config/sanitization unit tests)                                  |
| `pnpm lint` & `pnpm format:check`       | Passed                                                                                                |
| Live `GET http://localhost:3000/health` | Passed — `provider: "mongodb"`, `connected: true`, `database: "databridge_platform"`, `latencyMs: 18` |

Index bootstrap (`ensureMongoIndexes()`) ran automatically as part of the verified live startup connection.

## Remaining Work

1. Implement MongoDB-backed repositories replacing the in-memory `SchemaPlanStore` and `MigrationExecutionStore` (keeping in-memory fallback when `MONGODB_URI` is unset for unit tests).
2. Add MongoDB integration tests (guarded by `MONGODB_URI`) and verify end-to-end persistence across API restarts.
3. Once parity is verified, archive/remove `prisma/schema.prisma` and legacy `DATABASE_URL` references.
