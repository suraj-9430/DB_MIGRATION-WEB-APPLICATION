import 'dotenv/config';
import { PLATFORM_NAME, PLATFORM_VERSION } from '@databridge/shared';

export interface WorkerConfig {
  readonly redisHost: string;
  readonly redisPort: number;
  readonly queuePrefix: string;
}

export function loadWorkerConfig(): WorkerConfig {
  const parsedPort = Number.parseInt(process.env['REDIS_PORT'] ?? '6379', 10);
  if (Number.isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid REDIS_PORT value: ${process.env['REDIS_PORT']}`);
  }

  return {
    redisHost: process.env['REDIS_HOST'] ?? 'localhost',
    redisPort: parsedPort,
    queuePrefix: 'databridge',
  };
}

function main(): void {
  const config = loadWorkerConfig();
  console.log(
    `[databridge-worker] ${PLATFORM_NAME} v${PLATFORM_VERSION} worker shell initialized ` +
      `(target Redis ${config.redisHost}:${config.redisPort}, prefix "${config.queuePrefix}").`,
  );
  console.log(
    '[databridge-worker] Phase 1 scaffold: BullMQ queues and job processors are not yet wired.',
  );
}

main();
