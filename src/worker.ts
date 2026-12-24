import { Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { JsonLogger } from './common/json-logger';
import { loadWorkerConfig } from './config';
import { DatabaseService } from './database/database.service';
import { SimulatedProvider } from './notifications/simulated-provider';
import { NotificationWorker } from './notifications/worker';

async function main() {
  Logger.overrideLogger(new JsonLogger());
  const logger = new Logger('Worker');
  const { pollMs, ...options } = loadWorkerConfig();
  const db = new DatabaseService();
  const worker = new NotificationWorker(db, new SimulatedProvider(db), options);

  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => (stopping = true));
  logger.log('Notification worker started');

  while (!stopping) {
    try {
      if (!(await worker.processOne())) await sleep(pollMs);
    } catch (err) {
      // For example the database is down: keep the process alive and try again.
      logger.error(err instanceof Error ? err.stack : String(err));
      await sleep(pollMs);
    }
  }
  await db.onApplicationShutdown();
}
main();
