# Phase 3 — Reusable Multi-Target Schema Conversion & Plan Approval

**Status**: Complete & Verified  
**Safety Boundary**: Preview, planning, and immutable approval **only**. Phase 3 does **not** execute DDL, create target objects, enqueue worker jobs, or transfer customer rows.

---

## 1. Architecture Decision

Rather than writing separate pair-wise converters (`MySQL→PG`, `MySQL→Oracle`, `PG→Oracle`, etc.), Phase 3 uses a single reusable pipeline:

```text
DiscoveredTableSummary[] (from agent)
  → Source Normalizer (packages/schema-converter/src/normalization/normalizer.ts)
  → Canonical Schema IR v1.0.0 (packages/schema-converter/src/ir/schema-ir.ts)
  → Target Capability Profile (packages/schema-converter/src/capabilities/profiles.ts)
  → Deterministic Type Mapping Rules (packages/schema-converter/src/rules/type-mapper.ts)
  → FK Dependency Resolver & Cycle Detection (packages/schema-converter/src/planner/dependency-resolver.ts)
  → Read-Only Target DDL Emitters (packages/schema-converter/src/ddl/emitters.ts)
  → Plan Builder + Canonical SHA-256 Fingerprint (packages/schema-converter/src/planner/plan-builder.ts)
  → Authoritative Server-Side Approval (apps/api/src/services/plan-store.ts)
```

Adding a new database dialect requires only a normalizer/emitter and capability profile—not a new converter for every source/target pair.

---

## 2. Key Modules

### `packages/schema-converter`

| File                                          | Responsibility                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/ir/schema-ir.ts`                         | Versioned IR (`IR_VERSION = '1.0.0'`, `CONVERTER_VERSION = '1.0.0'`, `RULE_SET_VERSION = '1.0.0'`), `CanonicalTypeFamily`, `CanonicalColumn`, `CanonicalTable`, `ConversionWarning` (`INFO` / `REVIEW` / `LOSSY` / `BLOCKER`), `MappingDecision`, `DependencyResolutionResult`, `DdlStatement`, `SchemaConversionPlan`. |
| `src/normalization/normalizer.ts`             | Normalizes discovered metadata into deterministic IR while preserving raw vendor type names, length, precision, scale, signedness, nullability, PKs, and FKs. Unrecognized types remain `UNKNOWN` (never coerced to `TEXT`).                                                                                            |
| `src/capabilities/profiles.ts`                | Version-aware capability descriptors for `postgresql`, `mysql`, and `oracle` (max identifier length, max numeric precision, identifier quoting, native JSON/UUID/BOOLEAN/TIMESTAMPTZ support).                                                                                                                          |
| `src/rules/type-mapper.ts`                    | Deterministic mapping rules with stable `ruleId`s, risk levels (`SAFE` / `REVIEW_REQUIRED` / `LOSSY` / `UNSUPPORTED`), and actionable warnings (e.g., unsigned `BIGINT`, Oracle decimal precision > 38, MySQL `ENUM`/`TIMESTAMPTZ`, `JSON` → `CLOB` on Oracle < 21, `ARRAY`/`UNKNOWN` blockers).                        |
| `src/planner/dependency-resolver.ts`          | Deterministic Kahn's topological sort (parent-before-child), self-referencing FK handling, circular FK cycle detection, and unselected-parent `REVIEW` warnings (never auto-selects tables).                                                                                                                            |
| `src/ddl/emitters.ts`                         | Read-only dialect-quoted SQL preview emitters for **PostgreSQL**, **MySQL**, and **Oracle** grouped by stage (`CREATE_TABLE`, `ADD_FOREIGN_KEY`). Skips unselected-parent FKs with an explicit `-- SKIPPED` comment.                                                                                                    |
| `src/planner/plan-builder.ts`                 | `buildSchemaConversionPlan()` and shared `computePlanFingerprint()` (SHA-256 over canonical plan content—never hashes mutable approval fields).                                                                                                                                                                         |
| `src/__tests__/schema-converter.unit.test.ts` | Unit and golden SQL tests covering ordering, fingerprint determinism, Oracle/MySQL/PG rules, blockers, unselected parents, and cycles.                                                                                                                                                                                  |

### `apps/api`

| File                                             | Responsibility                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/services/plan-store.ts`                     | Authoritative `SchemaPlanStore` storing `DRAFT` revisions (`migrationId`, `planVersion`), recomputing SHA-256 fingerprints with `timingSafeEqual`, enforcing `BLOCKER` rejection and `REVIEW`/`LOSSY` acknowledgement, supporting idempotent retries, and recording `PLAN_APPROVED` audit events. |
| `src/routes/schema-plan.routes.ts`               | `POST /api/v1/schema-plan/preview`, `GET /api/v1/schema-plan/:migrationId`, `POST /api/v1/schema-plan/approve`. Derives `actorId` from server context (never trusts client `approvedBy`).                                                                                                         |
| `src/services/__tests__/plan-store.unit.test.ts` | Unit tests for valid approval, missing acknowledgement, blocker rejection, fingerprint mismatch, and idempotent retry.                                                                                                                                                                            |

### `apps/web`

Updated `apps/web/src/app/features/connections/connections.component.ts` and `connections-api.service.ts`:

- **Generate Schema & DDL Preview** button on Step 4 (`Review Draft`).
- **Plan Summary**: version, truncated/full fingerprint, IR/rules versions, table/column/warning/blocker counts, approval readiness badge.
- **Dependency Creation Order** chips (`parent → child`).
- **Warnings Panel** filterable by `ALL` / `BLOCKER` / `LOSSY` / `REVIEW` / `INFO` with message, impact, and resolution.
- **Type Mapping Review** table showing raw source type beside proposed target type, risk, and rule ID.
- **Read-Only DDL Preview** viewer grouped by stage (`CREATE_TABLE` / `ADD_FOREIGN_KEY`).
- **Approval Flow**:
  - Required acknowledgement checkbox for `REVIEW` / `LOSSY` warnings.
  - **Approve Plan** button disabled when blockers exist, acknowledgement is missing, plan is not `DRAFT`, or request is pending.
  - Confirmation box showing **Plan Version** and **full 64-char SHA-256 fingerprint** with **Copy** button.
  - Never optimistically marks `APPROVED`—refetches `GET /api/v1/schema-plan/:migrationId` after server confirmation.

---

## 3. API Contracts

### `POST /api/v1/schema-plan/preview`

- **Request**: `{ sourceDialect, sourceVersion?, targetDialect, targetVersion?, tables }`
- **Response (`200`)**: `ApiResponse<StoredSchemaPlan>` (includes `migrationId`, `planVersion`, `status: 'DRAFT'`, `planFingerprint`, `approvalAllowed`, `summary`, `mappings`, `dependencies`, `warnings`, `ddlStatements`).

### `GET /api/v1/schema-plan/:migrationId`

- **Response (`200`)**: Authoritative `ApiResponse<StoredSchemaPlan>`.

### `POST /api/v1/schema-plan/approve`

- **Request**: `{ migrationId, planFingerprint, acknowledgeWarnings }`
- **Success (`200`)**: `{ migrationId, planVersion, status: 'APPROVED', planFingerprint, warningsAcknowledged, approvedAt, approvedBy, auditEventId }`
- **Errors**: `400 VALIDATION_ERROR`, `404 PLAN_NOT_FOUND`, `409 PLAN_FINGERPRINT_MISMATCH`, `409 PLAN_STALE`, `422 PLAN_HAS_BLOCKERS`, `422 APPROVAL_ACKNOWLEDGEMENT_REQUIRED`.

---

## 4. Verification Summary

- `pnpm build` — **PASS** (all 6 packages + 4 apps)
- `pnpm typecheck` — **PASS** (all 10 projects)
- `@databridge/schema-converter` unit tests — **PASS (`6 / 6`)**
- `@databridge/api` approval unit tests — **PASS (`5 / 5`)**
- `pnpm lint` & `pnpm format:check` — **PASS**

---

## 5. Limitations & Notes

- `SchemaPlanStore` is currently in-memory until Prisma metadata DB persistence and Auth/RBAC middleware are wired.
- Live-verified against `suraj_trade_iam` (4 tables, 140 columns, 8 `ENUM_REQUIRES_REVIEW` warnings, 0 blockers).
