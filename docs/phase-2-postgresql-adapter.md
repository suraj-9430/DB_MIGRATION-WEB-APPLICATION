# Phase 2.1 — PostgreSQL Source Database Adapter

Implemented inside `packages/database-adapters/src/source/postgres/`.

## Module Layout

| File                                     | Responsibility                                                                                                                                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres.config.ts`                     | Typed configuration, validation (host, port, database, user, password, timeouts, pool size, explicit TLS), secret sanitization, and `loadPostgreSQLConfigFromEnv()`.                                                                                           |
| `postgres.errors.ts`                     | `PostgreSQLAdapterError`, error taxonomy (`CONFIGURATION`, `AUTHENTICATION`, `NETWORK`, `TIMEOUT`, `PERMISSION`, `DISCOVERY`, `CANCELLED`), and message redaction (strips passwords and `postgresql://` URIs).                                                 |
| `postgres.queries.ts`                    | Static, read-only PostgreSQL catalog queries (`pg_namespace`, `pg_class`, `pg_attribute`, `pg_attrdef`, `pg_index`, `pg_constraint`) using parameterized filters only.                                                                                         |
| `postgres.mapper.ts`                     | Pure mapping from catalog rows to `@databridge/migration-core` shared metadata contracts (preserving composite key ordering, length/precision/scale, nullability, defaults, identity/generated flags, FK actions, index access method and partial predicates). |
| `postgresql.adapter.ts`                  | `PostgreSQLAdapter` implementing `SourceDatabaseAdapter` with a single bounded `pg.Pool`, read-only session enforcement (`default_transaction_read_only=on`), idempotent `close()`, partial pool cleanup, and optional structured logger (no secrets).         |
| `__tests__/postgres.unit.test.ts`        | Unit tests covering config validation, error sanitization, mapping, and mocked lifecycle/query behavior (no live DB required).                                                                                                                                 |
| `__tests__/postgres.integration.test.ts` | Opt-in integration tests against a real PostgreSQL database (skips with a clear log when `POSTGRES_*` env vars are absent).                                                                                                                                    |

---

## Connecting a Local PostgreSQL Instance

### Option A: Local PostgreSQL installed on your machine

Use `localhost:5432` when running DataBridge directly on the host machine.

_(If running inside a Docker container, `localhost` refers to the container itself—use the Compose service name or `host.docker.internal` / host-gateway instead.)_

### Option B: Disposable PostgreSQL container via Docker

```powershell
docker run --name databridge-pg-test `
  -e POSTGRES_DB=company_db `
  -e POSTGRES_USER=postgres `
  -e POSTGRES_PASSWORD=local_dev_secret `
  -p 5432:5432 -d postgres:16-alpine
```

### Recommended least-privilege read-only role

```sql
CREATE ROLE databridge_reader WITH LOGIN PASSWORD 'local_dev_secret';
GRANT CONNECT ON DATABASE company_db TO databridge_reader;
GRANT USAGE ON SCHEMA public TO databridge_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO databridge_reader;
```

### Recommended synthetic test schema

```sql
CREATE TABLE departments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code VARCHAR(20) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL
);

CREATE TABLE employees (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  email VARCHAR(200) NOT NULL UNIQUE,
  salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  metadata JSONB,
  active BOOLEAN NOT NULL DEFAULT true,
  hired_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_employees_active_dept
  ON employees (department_id, email)
  WHERE active = true;

CREATE TABLE project_assignments (
  project_id INTEGER NOT NULL,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, employee_id)
);
```

---

## Running Unit & Integration Tests

### Unit tests (no database required)

```powershell
pnpm --filter @databridge/database-adapters test:unit
```

### Integration tests (opt-in)

```powershell
$env:POSTGRES_HOST = "localhost"
$env:POSTGRES_PORT = "5432"
$env:POSTGRES_DATABASE = "company_db"
$env:POSTGRES_USER = "databridge_reader"
$env:POSTGRES_PASSWORD = "local_dev_secret"

pnpm --filter @databridge/database-adapters test:integration
```

When `POSTGRES_*` variables are unset, `test:integration` skips with an explicit notice instead of silently pretending to pass.

---

## Known Limitations & Boundaries (Phase 2.1)

- Requires PostgreSQL **11+** for `pg_index.indnkeyatts` (standard supported versions).
- `streamRows()` intentionally throws in Phase 2.1 — data transfer is deferred to a later phase.
- Does not discover stored procedures, functions, triggers, views, or materialized views yet.
- Missing column defaults are represented as omitted (`undefined`) in `ColumnMetadata.defaultValue` to preserve the existing `migration-core` interface.
- Only `PostgreSQLAdapter` is implemented; `MySQLAdapter` and `OracleAdapter` remain Phase 1 stubs.
