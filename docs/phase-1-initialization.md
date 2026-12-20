# Phase 1 — Project Initialization

**Status**: Complete & Verified  
**Date**: 19 December 2026  
**Scope**: Monorepo foundation, strict TypeScript configuration, tooling, app shells, core package contracts, and local dev infrastructure.

---

## 1. Objective

Establish a clean, maintainable, strictly typed `pnpm` monorepo foundation for **DataBridge**—an enterprise database migration platform with:

- **Cloud Control Plane**: Angular frontend, Express REST API, BullMQ worker, PostgreSQL + Prisma metadata store, Redis.
- **Client-Side Data Plane**: Self-hosted migration agent running inside the client's private network.
- **Initial Migration Paths**: `PostgreSQL → Oracle` and `MySQL → Oracle`.
- **Default Data Residency**: Customer database records flow directly from source to target and never pass through the cloud control plane.

---

## 2. Environment & Toolchain

| Tool       | Version    | Notes                                                    |
| ---------- | ---------- | -------------------------------------------------------- |
| Node.js    | `v20.19.6` | Satisfies Angular 21 and monorepo `>= 20.19.0` engine    |
| pnpm       | `12.30.1`  | Installed globally via npm; locked in `packageManager`   |
| Angular    | `21.1.x`   | Standalone components, Material, Tailwind CSS v4         |
| TypeScript | `~5.9.2`   | Strict mode enabled across all apps and packages         |
| ESLint     | `^9.25.0`  | Flat config with `typescript-eslint` strict rules        |
| Prettier   | `^3.5.3`   | Single config at root, with Angular HTML parser override |
| Git        | `2.52.0`   | Windows x64 environment                                  |

Approved pnpm build scripts:

- `esbuild` (Angular bundler & `tsx`)
- `@parcel/watcher` (Angular watch mode)
- `lmdb` (Angular CLI build cache)
- `msgpackr-extract` (optional fast binary used by `bullmq` / `lmdb`)
- `oracledb` (`6.10.0`, installed in **Thin mode** — no Oracle Instant Client required for basic JS operation)

---

## 3. Repository Structure Created

```text
.
├── apps/
│   ├── agent/                       # Self-hosted migration agent shell
│   │   ├── src/index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── api/                         # Express 5 REST API shell
│   │   ├── src/
│   │   │   ├── middleware/
│   │   │   │   ├── correlation-id.ts
│   │   │   │   └── error-handler.ts
│   │   │   ├── app.ts
│   │   │   ├── config.ts
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── web/                         # Angular 21 standalone frontend
│   │   ├── public/favicon.ico
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── features/dashboard/dashboard.component.ts
│   │   │   │   ├── layout/shell.component.ts
│   │   │   │   ├── shared/components/feature-placeholder.component.ts
│   │   │   │   ├── app.config.ts
│   │   │   │   ├── app.routes.ts
│   │   │   │   └── app.ts
│   │   │   ├── index.html
│   │   │   ├── main.ts
│   │   │   └── styles.css
│   │   ├── .postcssrc.json
│   │   ├── angular.json
│   │   ├── package.json
│   │   ├── tsconfig.app.json
│   │   └── tsconfig.json
│   └── worker/                      # BullMQ / Redis worker shell
│       ├── src/index.ts
│       ├── package.json
│       └── tsconfig.json
├── docs/
│   ├── architecture-notes.md
│   └── phase-1-initialization.md
├── infrastructure/
│   └── docker/
│       └── docker-compose.yml       # Local metadata PostgreSQL 16 + Redis 7
├── packages/
│   ├── data-transfer/               # Streaming, batching & checkpoint contracts
│   │   ├── src/index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── database-adapters/           # Static registry + isolated DB driver deps
│   │   ├── src/
│   │   │   ├── source/mysql/mysql.adapter.ts
│   │   │   ├── source/postgres/postgresql.adapter.ts
│   │   │   ├── target/oracle/oracle.adapter.ts
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── migration-core/              # Core adapter & state-machine contracts
│   │   ├── src/
│   │   │   ├── interfaces/database-adapter.ts
│   │   │   ├── state-machine/types.ts
│   │   │   └── index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── schema-converter/            # Type mapping policy & warning contracts
│   │   ├── src/index.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── shared/                      # Shared types, API envelopes & constants
│   │   ├── src/
│   │   │   ├── constants.ts
│   │   │   ├── index.ts
│   │   │   └── types.ts
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── validation-engine/           # Multi-layer validation contracts
│       ├── src/index.ts
│       ├── package.json
│       └── tsconfig.json
├── prisma/
│   └── schema.prisma                # Platform metadata DB scaffold
├── .editorconfig
├── .env.example
├── .gitignore
├── .prettierignore
├── .prettierrc
├── eslint.config.mjs
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── README.md
└── tsconfig.base.json
```

---

## 4. What Was Built in Each Layer

### Root Configuration & Tooling

- **`pnpm-workspace.yaml`**: Registers `apps/*` and `packages/*`.
- **`package.json`**: Defines root scripts (`dev`, `dev:web`, `dev:api`, `dev:worker`, `dev:agent`, `build`, `build:packages`, `build:apps`, `typecheck`, `lint`, `lint:fix`, `format`, `format:check`, `clean`).
- **`tsconfig.base.json`**: Enforces strict ESM (`NodeNext`) builds with `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `isolatedModules`, and `.d.ts` declaration emit.
- **`eslint.config.mjs`**: Flat config using `@eslint/js` + `typescript-eslint` strict rules + `eslint-config-prettier`, with `consistent-type-imports` enforced and browser globals scoped to `apps/web`.
- **`.prettierrc` / `.prettierignore`**: Single source of truth for formatting, including Angular HTML parser override for `apps/web/**/*.html`.
- **`.editorconfig` / `.gitignore` / `.env.example`**: Consistent editor rules, secret/build exclusions, and environment variable template without real credentials.

### Applications (`apps/`)

| App           | Package Name         | Phase 1 Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`    | `@databridge/web`    | Angular 21 standalone app with `@angular/material` (`azure-blue` prebuilt theme), Tailwind CSS v4 (`.postcssrc.json`), responsive sidebar shell (`ShellComponent`), `DashboardComponent` consuming `@databridge/shared`, and lazy-loaded routes for `/dashboard`, `/clients`, `/projects`, `/connections`, `/agents`, `/migrations`, `/reports`, `/audit-settings`. Duplicate Angular config files (`.editorconfig`, `.gitignore`, `tsconfig.spec.json`, `README.md`, `.vscode/`) were removed so root configs remain authoritative. |
| `apps/api`    | `@databridge/api`    | Express 5 + TypeScript server with `loadApiConfig()`, `helmet`, `cors`, `x-correlation-id` middleware, typed JSON error handler, `GET /health`, `GET /api/v1` metadata response, 404 envelope, and graceful `SIGINT`/`SIGTERM` shutdown.                                                                                                                                                                                                                                                                                             |
| `apps/worker` | `@databridge/worker` | Worker entrypoint declaring `bullmq` and `ioredis` dependencies with Redis config loader (`loadWorkerConfig()`). No queues or job processors are started in Phase 1.                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/agent`  | `@databridge/agent`  | Self-hosted agent entrypoint referencing all 5 migration packages plus `@databridge/shared`, with control-plane config loader (`loadAgentConfig()`). No enrollment, outbound gateway, or DB connections are wired in Phase 1.                                                                                                                                                                                                                                                                                                        |

### Core Packages (`packages/`)

All internal packages emit **ESM** (`"type": "module"`, `"module": "NodeNext"`) so they work natively in Node 20 and bundle cleanly into Angular 21 with zero CommonJS warnings.

| Package                         | Exports & Responsibilities                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@databridge/shared`            | `API_BASE_PATH`, `SUPPORTED_SOURCE_DATABASES`, `SUPPORTED_TARGET_DATABASES`, `ALLOWED_MIGRATION_TRANSITIONS`, `PLATFORM_NAME`, `PLATFORM_VERSION`, `MigrationJobStatus`, `ErrorPolicy`, `ClientRole`, `AgentStatus`, `SecretReference`, `ConnectionMetadata`, `MigrationJobConfiguration`, `ApiResponse`, `ApiErrorResponse`, `PaginationMeta`. |
| `@databridge/migration-core`    | `SourceDatabaseAdapter`, `TargetDatabaseAdapter`, `Row`, `SchemaInfo`, `TableMetadata`, `ColumnMetadata`, `IndexMetadata`, `ConstraintType`, `ConstraintMetadata`, `ReadOptions`, `TargetSchema`, `TargetColumn`, `TargetTable`, `StateTransitionContext`, `StateTransitionEvent`, `MigrationPlanSummary`.                                      |
| `@databridge/database-adapters` | Static allowlisted `sourceAdapters` (`postgresql`, `mysql`) and `targetAdapters` (`oracle`) registries plus `PostgreSQLAdapter`, `MySQLAdapter`, and `OracleAdapter` Phase 1 stubs (all methods throw a Phase 1 scaffold error). **Sole package containing `pg`, `mysql2`, and `oracledb`.**                                                    |
| `@databridge/schema-converter`  | `ConversionPolicyStatus` (`AUTOMATIC`, `REVIEW_REQUIRED`, `UNSUPPORTED`), `ConversionWarning`, `TypeMappingResult`.                                                                                                                                                                                                                             |
| `@databridge/data-transfer`     | `TransferBatchConfig`, `CheckpointRecord`, `TableTransferProgress`.                                                                                                                                                                                                                                                                             |
| `@databridge/validation-engine` | `ValidationLayer`, `ValidationStatus`, `ValidationCheckResult`, `ValidationSummary`.                                                                                                                                                                                                                                                            |

### Infrastructure & Metadata Scaffold

- **`prisma/schema.prisma`**: Minimal valid PostgreSQL datasource + `prisma-client-js` generator scaffold with explicit notes that it stores platform metadata only (no customer rows, no plaintext passwords).
- **`infrastructure/docker/docker-compose.yml`**: Local development stack for `metadata-db` (`postgres:16-alpine`) and `redis` (`redis:7-alpine`) with healthchecks and named volumes.

---

## 5. Architecture & Security Rules Enforced

1. **Strict TypeScript** across every app and package (including Angular `strictTemplates`).
2. **Angular standalone components** with feature-based lazy routing (replacing React from the PDF blueprint).
3. **Framework independence** — core packages have zero dependency on Angular or Express.
4. **Driver isolation** — `pg`, `mysql2`, and `oracledb` live exclusively inside `@databridge/database-adapters`.
5. **Static adapter allowlist** — no dynamic module loading or user-supplied driver names.
6. **Secret references only** — `ConnectionMetadata` references `SecretReference` instead of plaintext passwords.
7. **Prisma strictly for metadata** — customer databases use native drivers inside the migration agent.
8. **Zero duplicate configs** — centralized root ESLint, Prettier, EditorConfig, Git ignore, and TS base config.

---

## 6. Intentionally Deferred (Not Implemented in Phase 1)

- Live PostgreSQL, MySQL, and Oracle database connections
- Schema discovery and metadata snapshot persistence
- Type conversion rules and Oracle DDL generation
- Dependency graph resolution, planning, and plan fingerprinting
- Data transfer streaming, `executeMany`, batching, checkpointing, and retries
- Validation checks and downloadable reports
- Prisma metadata models, migrations, authentication, and RBAC workflows
- Self-hosted agent enrollment tokens, mTLS/WebSocket gateway, and signed commands
- AI-assisted features
- CDC / continuous live synchronization

---

## 7. Verification Results

| Check               | Command                               | Result                                                                                                   |
| ------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Dependency install  | `pnpm install`                        | Passed (`553` packages, lockfile passes supply-chain policies; `oracledb` 6.10.0 installed in Thin mode) |
| Full monorepo build | `pnpm build`                          | Passed (`0` errors, `0` warnings across all 6 packages and 4 apps)                                       |
| Angular prod bundle | `pnpm --filter @databridge/web build` | Passed (`317.70 kB` raw / `83.70 kB` estimated transfer size)                                            |
| Strict typecheck    | `pnpm typecheck`                      | Passed across all 10 workspace projects                                                                  |
| ESLint              | `pnpm lint`                           | Passed (`0` errors, `0` warnings)                                                                        |
| Prettier            | `pnpm format:check`                   | Passed (all matched files formatted cleanly)                                                             |

### Issues Found & Fixed During Phase 1

1. **`pnpm` not installed globally** — installed `pnpm@12.30.1` via `npm install -g pnpm` and updated root `packageManager`.
2. **pnpm 12 ignored build scripts** — explicitly approved `esbuild`, `@parcel/watcher`, `lmdb`, `msgpackr-extract`, and `oracledb` via `pnpm approve-builds`.
3. **1 ESLint error in `apps/web/src/app/app.config.ts`** — switched `ApplicationConfig` to `import type` via `pnpm lint:fix`.
4. **Formatting drift in 11 generated/config files** — resolved with `pnpm format`, then re-verified with `pnpm lint`, `pnpm format:check`, and `@databridge/web` build + typecheck.

### Known Non-Blocking Notices

- `pnpm install` reported 4 deprecated transitive packages (`cron-parser@4.9.0`, `eslint@9.39.5`, `glob@13.0.7`, and 1 transitive dependency). None block build, lint, or typecheck.
- `oracledb` Thick mode requires Oracle Instant Client libraries separately if ever needed; Thin mode works out of the box.

---

## 8. Useful Commands

```powershell
pnpm install              # Install all workspace dependencies
pnpm dev                  # Run web, api, worker, and agent in parallel
pnpm dev:web              # Angular frontend -> http://localhost:4200
pnpm dev:api              # Express API      -> http://localhost:3000
pnpm dev:worker           # Worker shell
pnpm dev:agent            # Agent shell
pnpm build                # Build packages/* then apps/*
pnpm typecheck            # Run tsc --noEmit across all projects
pnpm lint                 # Check ESLint rules
pnpm format               # Format code with Prettier
pnpm format:check         # Verify Prettier formatting
pnpm clean                # Remove dist/ and .angular/ outputs

# Optional local metadata PostgreSQL + Redis
docker compose -f infrastructure/docker/docker-compose.yml up -d
```

---

## 9. Next Step (Phase 2 Preview)

Before starting Phase 2, confirm:

1. Target PostgreSQL, MySQL, and Oracle versions (on-prem, VM, or managed).
2. Whether source databases are read-only during migrations or receive concurrent writes.
3. Whether target Oracle schemas are empty, pre-created, or shared.
4. Priority order for Phase 2: **Prisma metadata schema & Auth/RBAC** vs. **PostgreSQL/Oracle native adapter skeletons & connection tests**.
