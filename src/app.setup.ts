import { INestApplication, ValidationPipe } from '@nestjs/common';
import { json, raw, urlencoded } from 'express';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { requestContext } from './common/request-context';

/** Shared by main.ts and the tests, so tests run the same pipeline as production. */
export function configureApp(app: INestApplication): void {
  app.getHttpAdapter().getInstance().disable('x-powered-by');
  app.use(requestContext); // first, so that rejected bodies get an id and a log line too
  // The webhook signature covers the exact bytes, so this path is not JSON-parsed here.
  // Registered before Nest's own parsers, which skip a body that was already read.
  app.use('/webhooks/paymentx', raw({ type: () => true, limit: '64kb', inflate: false }));
  // Our bodies are tiny. Registering these also stops Nest adding its 100 KB defaults.
  app.use(json({ limit: '16kb' }));
  app.use(urlencoded({ limit: '16kb', extended: false }));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
}
