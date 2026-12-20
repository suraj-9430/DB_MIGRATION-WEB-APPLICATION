import 'dotenv/config';

export interface AgentConfig {
  readonly controlPlaneUrl: string;
  readonly agentId: string;
  readonly projectId: string;
  readonly sharedToken: string;
  readonly pollIntervalMs: number;
  readonly allowedHosts: readonly string[];
}

export function loadAgentConfig(): AgentConfig {
  const nodeEnv = process.env['NODE_ENV'] ?? 'development';
  const configuredToken = process.env['AGENT_SHARED_TOKEN']?.trim();
  if (!configuredToken && nodeEnv === 'production') {
    throw new Error('AGENT_SHARED_TOKEN must be configured in production.');
  }

  const rawInterval = Number.parseInt(process.env['AGENT_POLL_INTERVAL_MS'] ?? '750', 10);
  const pollIntervalMs =
    Number.isInteger(rawInterval) && rawInterval >= 200 && rawInterval <= 30_000
      ? rawInterval
      : 750;

  const rawAllowedHosts = process.env['AGENT_ALLOWED_HOSTS']?.trim();
  const allowedHosts = rawAllowedHosts
    ? rawAllowedHosts
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter((h) => h.length > 0)
    : [];

  return {
    controlPlaneUrl: (process.env['AGENT_CONTROL_PLANE_URL'] ?? 'http://localhost:3000').replace(
      /\/+$/,
      '',
    ),
    agentId: process.env['AGENT_ID']?.trim() || 'local-agent',
    projectId: process.env['AGENT_PROJECT_ID']?.trim() || 'local-project',
    sharedToken: configuredToken || 'databridge-local-dev-agent-token',
    pollIntervalMs,
    allowedHosts,
  };
}
