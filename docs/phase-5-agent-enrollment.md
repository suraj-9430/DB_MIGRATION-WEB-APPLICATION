# DataBridge — Phase 5 (Prompt 2): Agent Identity & Enrollment

Implements project-scoped, short-lived, single-use enrollment tokens, immutable agent identity binding (`agentId`, `clientId`, `projectId`, `role`, `capabilities`), heartbeat tracking, version compatibility checks, credential rotation, and revocation.

> **Scope note:** This step implements control-plane identity and enrollment only. It does **not** alter customer row transfer or introduce dual-agent data-plane relay/streaming.

## API Endpoints (`/api/v1/agents`)

| Method | Path                                        | Purpose                                                                                                                                                                                    |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST` | `/api/v1/agents/enrollment-tokens`          | Creates a short-lived (1–60 min), single-use, project- and role-scoped enrollment token (raw token returned **once** only).                                                                |
| `POST` | `/api/v1/agents/enroll`                     | Atomically consumes a single-use token, validates version compatibility & capabilities, creates immutable `agentId`, and returns a per-agent secret **once** only.                         |
| `GET`  | `/api/v1/agents`                            | Lists sanitized agent identities (optional `?projectId=`). Never exposes secrets or hashes.                                                                                                |
| `GET`  | `/api/v1/agents/:agentId`                   | Returns a single sanitized agent identity.                                                                                                                                                 |
| `POST` | `/api/v1/agents/:agentId/heartbeat`         | Authenticated via `Authorization: Bearer <agentSecret>`. Updates `lastSeenAt`, `version`, `capabilities`, and `health`. Rejects wrong secrets, cross-project requests, and revoked agents. |
| `POST` | `/api/v1/agents/:agentId/rotate-credential` | Rotates the agent's secret (invalidates old secret immediately; returns new secret **once** only). Blocked for revoked agents.                                                             |
| `POST` | `/api/v1/agents/:agentId/revoke`            | Marks the agent `REVOKED` with timestamp & reason. Blocks future authentication, heartbeats, and rotation.                                                                                 |

## Security & Persistence Design

- **MongoDB collections:** `agent_enrollment_tokens` (unique `tokenId`, unique `tokenHash`, indexed `projectId + expiresAt`) and `agents` (unique `agentId`, unique `projectId + name`, indexed `clientId + projectId + status`).
- **Hashing & constant-time comparison:** Enrollment tokens and per-agent secrets are SHA-256 hashed before storage and compared with `timingSafeEqual`. Raw values are never persisted or logged.
- **Atomic single-use consumption:** `findOneAndUpdate({ tokenHash, projectId, usedAt: null, expiresAt: { $gt: now } })` prevents concurrent token replay.
- **Audit trail:** Writes sanitized `AGENT_ENROLLMENT_TOKEN_CREATED`, `AGENT_ENROLLED`, `AGENT_ENROLLMENT_REJECTED`, `AGENT_VERSION_MISMATCH`, `AGENT_CREDENTIAL_ROTATED`, and `AGENT_REVOKED` events to `audit_logs`.
- **Canonical `AgentStatus`:** Reuses `@databridge/shared` `AgentStatus` (`ONLINE`, `OFFLINE`, `REVOKED`, `DISABLED`, `PENDING_ENROLLMENT`).

## Tests

Unit tests live in `apps/api/src/services/__tests__/agent-registry.unit.test.ts` and cover:

- Valid enrollment, role/capability binding, and secret omission in list/get views
- Replayed / reused single-use token rejection (+ audit event)
- Expired enrollment token rejection
- Cross-project enrollment and cross-project heartbeat rejection
- Incompatible semver major version and unauthorized capability rejection
- Credential rotation (old secret rejected, new secret accepted), offline transition, and full revocation blocking
