import { createApp } from './app.js';
import { loadApiConfig } from './config.js';
import {
  closeMongo,
  connectMongo,
  loadMongoConfigFromEnv,
  sanitizeMongoErrorMessage,
} from './db/mongodb.js';

async function bootstrap(): Promise<void> {
  const config = loadApiConfig();
  const mongoConfig = loadMongoConfigFromEnv();

  if (mongoConfig) {
    await connectMongo(mongoConfig);
    console.log(`[databridge-api] Connected to MongoDB database "${mongoConfig.database}".`);
  } else {
    console.log(
      '[databridge-api] MONGODB_URI is not set; metadata stores are running in-memory for local development.',
    );
  }

  const app = createApp(config);
  const server = app.listen(config.port, config.host, () => {
    console.log(`[databridge-api] Listening on http://${config.host}:${config.port}`);
  });

  function shutdown(signal: string): void {
    console.log(`[databridge-api] Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      void closeMongo().finally(() => {
        process.exit(0);
      });
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err: unknown) => {
  console.error(`[databridge-api] Failed to start: ${sanitizeMongoErrorMessage(err)}`);
  process.exit(1);
});
