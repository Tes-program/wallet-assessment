import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { JsonLogger } from './common/json-logger';
import { configureApp } from './app.setup';
import { loadConfig } from './config';

async function bootstrap() {
  const { port } = loadConfig();
  const app = await NestFactory.create(AppModule, { logger: new JsonLogger() });
  configureApp(app);
  await app.listen(port);
}
bootstrap();
