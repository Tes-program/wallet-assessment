import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadConfig } from './config';

async function bootstrap() {
  const { port } = loadConfig();
  // rawBody keeps the exact bytes, which the PaymentX signature check will need.
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app);
  await app.listen(port);
}
bootstrap();
