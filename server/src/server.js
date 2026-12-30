import { env } from './config/env.js';
import { initDb, closeDb } from './models/index.js';
import { createApp } from './app.js';
import { startExpirationJob } from './jobs/expirationJob.js';

await initDb();
const stopJob = startExpirationJob({ intervalMs: env.expirationSweepMs });

const server = createApp().listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port} (${env.nodeEnv})`);
});

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  stopJob();
  server.close(async () => {
    await closeDb();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
