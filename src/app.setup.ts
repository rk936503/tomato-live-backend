import { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ErrorFilter } from './common/error.filter';
import { serverTiming } from './common/server-timing';
import { createValidationPipe } from './common/validation.pipe';

/** rawBody keeps the exact request bytes, which webhook signatures are made from. */
export const APP_OPTIONS: NestApplicationOptions = { rawBody: true };

/** HTTP settings shared by main.ts and the integration tests. */
export function configureApp(app: INestApplication): void {
  app.use(serverTiming);
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();

  const config = new DocumentBuilder()
    .setTitle('Tomato Live API')
    .setDescription('Order dispatch and live tracking')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, config));
}
