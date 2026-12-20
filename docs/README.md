# DataBridge Documentation

Central index for project setup and phase-by-phase engineering documentation.

| Document                                                                                 | Phase / Topic                                                                                    | Status                                |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------- |
| [getting-started.md](./getting-started.md)                                               | How to install, build, start, and verify locally                                                 | Complete                              |
| [architecture-notes.md](./architecture-notes.md)                                         | Core package build conventions                                                                   | Complete                              |
| [phase-1-initialization.md](./phase-1-initialization.md)                                 | Phase 1 — Monorepo foundation, tooling, app shells & shared contracts                            | Complete & Verified                   |
| [phase-2-postgresql-adapter.md](./phase-2-postgresql-adapter.md)                         | Phase 2.1 — PostgreSQL source adapter & discovery                                                | Complete (Unit Verified)              |
| [phase-2-ui-connection-plan.md](./phase-2-ui-connection-plan.md)                         | Phase 2 — UI-based connection management, MySQL/PG/Oracle testing, discovery & wizard            | Complete & Live-Verified (MySQL & PG) |
| [phase-3-schema-conversion-and-approval.md](./phase-3-schema-conversion-and-approval.md) | Phase 3 — Canonical IR, multi-target type rules, read-only DDL preview & immutable plan approval | Complete & Verified                   |
| [phase-4-execution-and-validation.md](./phase-4-execution-and-validation.md)             | Phase 4 — Controlled DDL execution, bounded batched data transfer & row-count validation         | Complete (PG Target Slice)            |
| [mongodb-migration-plan.md](./mongodb-migration-plan.md)                                 | MongoDB-only metadata database plan, inventory & Atlas setup                                     | Connected & Live-Verified             |
| [phase-5-agent-enrollment.md](./phase-5-agent-enrollment.md)                             | Phase 5 (Prompt 2) — Agent identity, single-use enrollment, heartbeat, rotation & revocation     | Complete (Unit Verified)              |
| [enterprise-implementation-summary.md](./enterprise-implementation-summary.md)           | Enterprise backend foundation, tenant/auth/audit APIs & live Angular console                     | Complete & Verified                   |
| [adr-two-agent-data-plane.md](./adr-two-agent-data-plane.md)                             | ADR-001 — Two-agent cross-network data-plane design decision (Direct mTLS vs. Dedicated Relay)   | Proposed (Design Only)                |
| [step-3-and-step-4-verification.md](./step-3-and-step-4-verification.md)                 | Step 3 live MongoDB verification & Step 4 Connections/Agents implementation summary              | Complete & Verified                   |

## End-to-End Architecture Rule

```text
Angular UI (apps/web)
  │  HTTPS (metadata, plans, status; no direct browser -> DB access)
  ▼
Express REST API (apps/api)
  │  Validation, authorization, canonical fingerprint verification, encrypted transient dispatch
  ▼
Self-Hosted Migration Agent (apps/agent)
  │  All database connectivity, discovery, DDL execution, row transfer & validation
  ▼
Source DB (MySQL / PostgreSQL) ──[bounded batches in agent RAM]──▶ Target DB (PostgreSQL / Oracle)
```

Customer table rows never pass through the cloud control plane. Plaintext customer database passwords are never persisted or logged.
