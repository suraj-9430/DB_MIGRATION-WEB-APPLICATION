# Getting Started — How to Run DataBridge

Quick reference guide to install, start, build, and verify the DataBridge monorepo locally.

---

## Prerequisites

- **Node.js** `>= 20.19.0`
- **pnpm** `>= 9.0.0` (workspace uses `pnpm@12.30.1`)
- **Docker** _(optional in Phase 1 — only needed for local metadata PostgreSQL + Redis)_

---

## 1. Install Dependencies

```powershell
pnpm install
```

_(Optional)_ Create a local `.env` file from the template:

```powershell
cp .env.example .env
```

> Never commit `.env` files or store plaintext customer database passwords.

---

## 2. Build Packages (First Time)

Apps depend on compiled exports from `packages/*`. Build them once before starting `pnpm dev` (or whenever package contracts change):

```powershell
pnpm build:packages
```

---

## 3. Start the Project

### Start all apps in parallel (`web`, `api`, `worker`, `agent`)

```powershell
pnpm dev
```

### Or start apps individually

```powershell
pnpm dev:web       # Angular dev server -> http://localhost:4200
pnpm dev:api       # Express API        -> http://localhost:3000
pnpm dev:worker    # BullMQ worker shell
pnpm dev:agent     # Self-hosted agent shell
```

### Verify running endpoints

- **Web UI**: `http://localhost:4200`
- **API health check**: `http://localhost:3000/health`
- **API metadata**: `http://localhost:3000/api/v1`

---

## 4. Build, Typecheck, Lint & Format

```powershell
pnpm build         # Builds packages/* first, then apps/*
pnpm typecheck     # Strict tsc --noEmit across all 10 projects
pnpm lint          # ESLint flat config
pnpm lint:fix      # ESLint with auto-fix
pnpm format        # Format all files with Prettier
pnpm format:check  # Prettier check (including Angular HTML override)
pnpm clean         # Removes dist/ and .angular/ outputs
```

---

## 5. Optional Local Infrastructure (Docker)

Starts the platform metadata PostgreSQL (`5432`) and Redis (`6379`):

```powershell
# Start in background
docker compose -f infrastructure/docker/docker-compose.yml up -d

# Check status
docker compose -f infrastructure/docker/docker-compose.yml ps

# Stop services
docker compose -f infrastructure/docker/docker-compose.yml down
```
