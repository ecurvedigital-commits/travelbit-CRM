import http from 'http';
import { env, splitList } from './config/env';
import { createApp } from './app';
import { initSocket } from './lib/socket';
import { logger } from './lib/logger';
import { prisma } from './lib/prisma';
import { startJobs, stopJobs } from './jobs';
import { seedAutomationDefaults } from './services/automation';

const app = createApp();
const server = http.createServer(app);
initSocket(server, splitList(env.CORS_ORIGINS));

server.listen(env.PORT, () => {
  logger.info(`TravelBit CRM API listening on :${env.PORT}  (docs: ${env.API_URL}/api/docs)`);
  // Built-in automation rules + templates: create-only, never overwrites edits made in the CRM.
  seedAutomationDefaults()
    .then((r) => (r.rules || r.templates ? logger.info(r, 'automation defaults seeded') : undefined))
    .catch((e) => logger.error({ err: e }, 'automation defaults seed failed'))
    .finally(() => {
      if (env.JOBS_ENABLED) startJobs();
    });
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  stopJobs();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
