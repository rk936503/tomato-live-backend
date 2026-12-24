import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { UsersModule } from './users/users.module';

/** Root module of the API process. */
@Module({
  imports: [ConfigModule, PrismaModule, RedisModule, AuthModule, UsersModule, HealthModule],
})
export class AppModule {}
