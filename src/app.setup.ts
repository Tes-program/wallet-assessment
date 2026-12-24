import { INestApplication, ValidationPipe } from '@nestjs/common';
import { raw } from 'express';
import { AllExceptionsFilter } from './common/all-exceptions.filter';

/** Shared by main.ts and the tests, so tests run the same pipeline as production. */
export function configureApp(app: INestApplication): void {
  // The webhook signature covers the exact bytes, so this path is not JSON-parsed here.
  // Registered before Nest's own parsers, which skip a body that was already read.
  app.use('/webhooks/paymentx', raw({ type: () => true, limit: '64kb', inflate: false }));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
}
