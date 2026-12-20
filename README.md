# DataBridge

Enterprise-grade database migration platform for internal engineering teams.

- **Deployment model**: Cloud control plane + self-hosted migration agent (client private network)
- **Initial migration paths**: `PostgreSQL → Oracle` and `MySQL → Oracle`
- **Data residency default**: Customer database records flow directly from source to target inside the client network and **do not** pass through the cloud control plane.
- **Current status**: **Phase 1 — Project initialization only** (monorepo, strict TypeScript, shells, shared contracts, tooling).

---

## Architecture Overview

- **Cloud Control Plane**:
  - `apps/web` — Angular 21 standalone dashboard (Angular Material, Tailwind CSS, RxJS, Reactive Forms)
  - `apps/api` — Express.js + TypeScript REST API (`/api/v1`)
  - `apps/worker` — Background orchestration worker (BullMQ + Redis)
  - `prisma/` — Platform metadata PostgreSQL schema (metadata only; never customer table rows)
- **Client-Side Data Plane**:
  - `apps/agent` — Self-hosted migration agent hosting the core engine and communicating outbound with the control plane
- **Core Packages** (framework-independent):
  - `packages/shared` — Shared TypeScript types, API envelopes, migration lifecycle state constants, secret-reference contracts
  - `packages/migration-core` — `SourceDatabaseAdapter` / `TargetDatabaseAdapter` interfaces, normalized metadata models, state machine types
  - `packages/database-adapters` — Static allowlisted adapter registry and isolated native drivers (`pg`, `mysql2`, `oracledb`)
  - `packages/schema-converter` — Type/default/constraint mapping and Oracle DDL generator contracts
  - `packages/data-transfer` — Streaming, batching, transaction, and checkpoint contracts
  - `packages/validation-engine` — Object, row count, checksum, sampling, null/range, FK, and sequence validation contracts

---

## Repository Structure

```text
.
├── apps/
│   ├── web/                       # Angular 21 standalone frontend
│   ├── api/                       # Express.js REST API
│   ├── worker/                    # BullMQ background worker
│   └── agent/                     # Self-hosted migration agent
├── packages/
│   ├── shared/                    # Shared types, envelopes & constants
│   ├── migration-core/            # Adapter interfaces & workflow contracts
│   ├── database-adapters/         # Static registry + pg / mysql2 / oracledb drivers
│   ├── schema-converter/          # Schema & type conversion contracts
│   ├── data-transfer/             # Streaming, batching & checkpoint contracts
│   └── validation-engine/         # Multi-layer validation contracts
├── prisma/
│   └── schema.prisma              # Platform metadata PostgreSQL scaffold
├── infrastructure/
│   └── docker/
│       └── docker-compose.yml     # Local metadata PostgreSQL & Redis
├── docs/
│   └── architecture-notes.md
├── .editorconfig
├── .env.example
├── .gitignore
├── .prettierignore
├── .prettierrc
├── eslint.config.mjs
├── package.json
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

---

## Prerequisites

- **Node.js** `>= 20.19.0` (verified with `v20.19.6`)
- **pnpm** `>= 9.0.0` (workspace uses `pnpm@12.30.1`)
- **Docker** (optional for Phase 1; used to run local metadata PostgreSQL + Redis)

---

## Installation

```bash
pnpm install
```

Copy the environment template if you plan to configure local services:

```bash
cp .env.example .env
```

_(Never commit `.env` files or store plaintext customer database passwords.)_

---

## Development Commands

| Command               | Description                                                 |
| --------------------- | ----------------------------------------------------------- |
| `pnpm dev`            | Run `web`, `api`, `worker`, and `agent` in parallel         |
| `pnpm dev:web`        | Start Angular dev server (`http://localhost:4200`)          |
| `pnpm dev:api`        | Start Express API with watch mode (`http://localhost:3000`) |
| `pnpm dev:worker`     | Start BullMQ worker shell in watch mode                     |
| `pnpm dev:agent`      | Start self-hosted agent shell in watch mode                 |
| `pnpm build`          | Build all packages first, then all applications             |
| `pnpm build:packages` | Build only `packages/*`                                     |
| `pnpm build:apps`     | Build only `apps/*`                                         |
| `pnpm typecheck`      | Run strict TypeScript checks across all workspace projects  |
| `pnpm lint`           | Run ESLint across the monorepo                              |
| `pnpm lint:fix`       | Run ESLint with auto-fix                                    |
| `pnpm format`         | Format all files with Prettier                              |
| `pnpm format:check`   | Verify Prettier formatting                                  |
| `pnpm clean`          | Remove build outputs (`dist`, `.angular`)                   |

Optional local infrastructure (metadata PostgreSQL + Redis):

```bash
docker compose -f infrastructure/docker/docker-compose.yml up -d
```

---

## Architecture & Security Rules

1. **Strict TypeScript** across all apps and packages (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noUnusedLocals`, `noUnusedParameters`, `strictTemplates` in Angular).
2. **Angular standalone components** with feature-based routing (`dashboard`, `clients`, `projects`, `connections`, `agents`, `migrations`, `reports`, `audit-settings`).
3. **Framework independence** — migration logic stays decoupled from Angular and Express.
4. **Driver isolation** — `pg`, `mysql2`, and `oracledb` live exclusively in `packages/database-adapters`.
5. **No plaintext credentials** — connection metadata stores `SecretReference` records resolved locally by the agent (or KMS envelope encryption if cloud-managed).
6. **Zero cloud data transit by default** — customer table rows move directly between source and target inside the client network.
7. **Prisma strictly for metadata** — never use Prisma to access customer databases.

---

## Phase 1 Restrictions (Not Implemented Yet)

This phase establishes the verified monorepo foundation only. The following are intentionally deferred:

- Database connections & adapter driver wiring
- Schema discovery
- Data migration execution, checkpointing & DDL generation
- Authentication & RBAC workflows
- Agent enrollment & outbound WebSocket/mTLS gateway
- AI features
- CDC / continuous live synchronization

---

## Delivery Roadmap

1. **Phase 1 (Current)** — Monorepo initialization, strict TS, tooling, app shells, shared contracts
2. **Phase 2** — Platform metadata Prisma schema, Auth/RBAC, native DB adapters & connection tests
3. **Phase 3** — Schema discovery & Angular schema explorer
4. **Phase 4** — Version-aware type/default/constraint converter & Oracle DDL generator
5. **Phase 5** — Dependency graph planner, approval gates & plan fingerprint
6. **Phase 6** — Streaming data transfer, Oracle `executeMany`, checkpoints & retries
7. **Phase 7** — Self-hosted agent enrollment, signed commands & outbound gateway
8. **Phase 8** — Validation engine & sanitized report generation
9. **Phase 9** — Five-step Angular migration wizard & live monitor
10. **Phase 10** — Security hardening, load/recovery testing & deployment runbooks

# DB_MIGRATION-WEB-APPLICATION
