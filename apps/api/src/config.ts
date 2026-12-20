import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
// Support running from apps/api (pnpm dev:api) while reading the monorepo root .env.
dotenv.config({ path: resolve(currentDir, '../../../.env') });
dotenv.config();

export interface ApiConfig {
  readonly nodeEnv: string;
  readonly port: number;
  readonly host: string;
  readonly corsOrigin: string;
  readonly agentSharedToken: string;
  readonly agentCommandTimeoutMs: number;
  readonly agentHeartbeatTtlMs: number;
}

export function loadApiConfig(): ApiConfig {
  const nodeEnv = process.env['NODE_ENV'] ?? 'development';
  const parsedPort = Number.parseInt(process.env['API_PORT'] ?? '3000', 10);
  if (Number.isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid API_PORT value: ${process.env['API_PORT']}`);
  }

  const configuredToken = process.env['AGENT_SHARED_TOKEN']?.trim();
  if (!configuredToken && nodeEnv === 'production') {
    throw new Error('AGENT_SHARED_TOKEN must be configured in production.');
  }

  return {
    nodeEnv,
    port: parsedPort,
    host: process.env['API_HOST'] ?? '0.0.0.0',
    corsOrigin: process.env['CORS_ORIGIN'] ?? 'http://localhost:4200',
    agentSharedToken: configuredToken || 'databridge-local-dev-agent-token',
    agentCommandTimeoutMs: 15_000,
    agentHeartbeatTtlMs: 15_000,
  };
}
