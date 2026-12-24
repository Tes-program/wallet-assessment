import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadConfig } from './config';

async function bootstrap() {
  const { port } = loadConfig();
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  await app.listen(port);
}
bootstrap();
