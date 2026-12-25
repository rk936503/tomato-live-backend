import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { APP_OPTIONS, configureApp } from './app.setup';
import { Env } from './config/env';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, APP_OPTIONS);
  configureApp(app);
  const { PORT } = app.get(Env);
  await app.listen(PORT, '0.0.0.0');
  new Logger('API').log(`Listening on port ${PORT}`);
}

void bootstrap();
