import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { WorkerHeartbeatService } from './worker-heartbeat.service';

/** Root module of the worker process. Queue processors are added in Phase 5. */
@Module({
  imports: [ConfigModule, PrismaModule, RedisModule],
  providers: [WorkerHeartbeatService],
})
export class WorkerModule {}
