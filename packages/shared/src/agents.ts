import type { AgentStatus } from './types.js';

export type AgentRole = 'SOURCE' | 'TARGET' | 'BOTH';

export type AgentCapability = 'TEST_CONNECTION' | 'DISCOVER_SCHEMA' | 'EXECUTE_MIGRATION';

export type AgentHealthState = 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY';

export const SUPPORTED_AGENT_MAJOR_VERSION = 0 as const;

export const ALLOWED_AGENT_ROLES: readonly AgentRole[] = ['SOURCE', 'TARGET', 'BOTH'];

export const ALLOWED_AGENT_CAPABILITIES: readonly AgentCapability[] = [
  'TEST_CONNECTION',
  'DISCOVER_SCHEMA',
  'EXECUTE_MIGRATION',
];

export interface AgentVersionCompatibility {
  readonly compatible: boolean;
  readonly agentVersion: string;
  readonly supportedMajor: number;
  readonly reason?: string;
}

export function checkAgentVersionCompatibility(
  agentVersion: string,
  supportedMajor: number = SUPPORTED_AGENT_MAJOR_VERSION,
): AgentVersionCompatibility {
  const trimmed = agentVersion.trim();
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+][A-Za-z0-9.-]+)?$/.exec(trimmed);
  if (!match) {
    return {
      compatible: false,
      agentVersion: trimmed,
      supportedMajor,
      reason: `Agent version "${trimmed}" is not valid semver (expected major.minor.patch).`,
    };
  }
  const major = Number.parseInt(match[1] ?? '-1', 10);
  if (major !== supportedMajor) {
    return {
      compatible: false,
      agentVersion: trimmed,
      supportedMajor,
      reason: `Agent major version ${major} is incompatible with control plane major version ${supportedMajor}.`,
    };
  }
  return {
    compatible: true,
    agentVersion: trimmed,
    supportedMajor,
  };
}

export interface CreateEnrollmentTokenRequest {
  readonly clientId: string;
  readonly projectId: string;
  readonly role: AgentRole;
  readonly allowedCapabilities?: readonly AgentCapability[];
  readonly ttlMinutes?: number;
  readonly label?: string;
}

export interface CreateEnrollmentTokenResponse {
  readonly tokenId: string;
  /** Raw single-use token returned ONCE only; never persisted in plaintext. */
  readonly enrollmentToken: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly role: AgentRole;
  readonly allowedCapabilities: readonly AgentCapability[];
  readonly expiresAt: string;
}

export interface EnrollAgentRequest {
  readonly enrollmentToken: string;
  readonly projectId: string;
  readonly name: string;
  readonly version: string;
  readonly capabilities: readonly AgentCapability[];
}

export interface EnrollAgentResponse {
  readonly agentId: string;
  /** Per-agent credential returned ONCE only; never persisted or logged in plaintext. */
  readonly agentSecret: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly name: string;
  readonly role: AgentRole;
  readonly capabilities: readonly AgentCapability[];
  readonly version: string;
  readonly status: 'ONLINE';
  readonly enrolledAt: string;
  readonly credentialVersion: number;
}

export interface AgentHeartbeatRequest {
  readonly projectId: string;
  readonly version: string;
  readonly capabilities: readonly AgentCapability[];
  readonly health: AgentHealthState;
}

export interface AgentIdentitySummary {
  readonly agentId: string;
  readonly clientId: string;
  readonly projectId: string;
  readonly name: string;
  readonly role: AgentRole;
  readonly capabilities: readonly AgentCapability[];
  readonly version: string;
  readonly versionCompatible: boolean;
  readonly status: AgentStatus;
  readonly health: AgentHealthState;
  readonly lastSeenAt: string | null;
  readonly enrolledAt: string;
  readonly credentialVersion: number;
  readonly credentialRotatedAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
}

export interface RotateAgentCredentialResponse {
  readonly agentId: string;
  /** Rotated per-agent credential returned ONCE only. */
  readonly agentSecret: string;
  readonly credentialVersion: number;
  readonly credentialRotatedAt: string;
}
