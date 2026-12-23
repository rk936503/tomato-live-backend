import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';

/** Root module of the API process. */
@Module({ imports: [ConfigModule, PrismaModule, RedisModule, HealthModule] })
export class AppModule {}
