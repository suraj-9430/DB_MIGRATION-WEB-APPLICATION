# ADR-001: Two-Agent Cross-Network Data-Plane Architecture

- **Status:** Proposed (Design Only — Not Implemented)
- **Date:** 2026-12-20
- **Scope:** Future dual-agent migration mode when source and target databases reside on separate private networks.

## Context

In single-agent mode (Mode A), one self-hosted agent reaches both source and target databases and streams bounded batches in memory directly from source to target. When source and target sit inside separate private networks or organizations, neither agent can assume inbound firewall access.

## Non-Negotiable Guardrail

Customer table row payloads **must never** pass through:

- MongoDB Atlas (`databridge_platform`)
- Redis / BullMQ queues
- Ordinary Express REST API endpoints or WebSockets
- Application logs, audit logs, or telemetry

## Option Comparison

| Criterion                     | Option 1: Direct mTLS Agent-to-Agent   | Option 2: Dedicated Encrypted Streaming Relay                     |
| ----------------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| **Inbound Firewall Needed?**  | Yes on target network (or VPN/peering) | No — both agents dial outbound TLS                                |
| **Cloud Infrastructure Cost** | Minimal                                | Dedicated stateless relay service                                 |
| **Zero Cloud Data Transit**   | Strictly true                          | Encrypted in transit through relay RAM only (no disk persistence) |
| **Operational Complexity**    | Higher per-customer networking         | Lower for multi-org SaaS onboarding                               |
| **Backpressure & Resume**     | Direct TCP/mTLS flow control           | Relay must enforce bounded ring buffers + backpressure            |

## Decision

1. **Default production path today:** Mode A (Single-Agent).
2. **Preferred future Mode B architecture:** Support **Option 2 (Dedicated Encrypted Streaming Relay)** as a separately deployed, stateless data-plane service for outbound-only customer firewalls, with **Option 1 (Direct mTLS)** allowed where private peering/VPN exists.
3. **Never** silently fall back to routing customer rows through ordinary control-plane APIs, Redis, or MongoDB.

## Required Security & Protocol Controls (Before Implementation)

- **Trust model:** Mutual agent identity bound to `clientId`, `projectId`, `migrationId`, `planVersion`, and full SHA-256 `planFingerprint`; short-lived per-session credentials with rotation/revocation.
- **Batch framing:** `sessionId`, `tableId`, `batchSequence`, `encodingVersion`, SHA-256 batch checksum, and explicit end-of-batch marker.
- **Backpressure:** Bounded memory buffer ceiling; source reader pauses when target ack window is full.
- **Durable checkpoints & commit evidence:** Source cursor progress and target commit evidence are recorded separately in `migration_checkpoints`. Recovery reconciles ambiguous batches before replay — never blind replay.
- **Observability:** Emit sanitized metrics (throughput, latency, ack lag, retry count) with zero row values or column samples.
