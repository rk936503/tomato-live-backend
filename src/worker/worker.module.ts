import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { DispatchModule } from '../dispatch/dispatch.module';
import { DispatchProcessor } from '../dispatch/dispatch.processor';
import { DispatchQueueModule } from '../dispatch/dispatch.queue';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';
import { WorkerHeartbeatService } from './worker-heartbeat.service';

/**
 * Root module of the worker process. The API never imports DispatchModule or
 * DispatchProcessor, so an HTTP request cannot run the dispatch algorithm.
 */
@Module({
  imports: [ConfigModule, PrismaModule, RedisModule, DispatchQueueModule, DispatchModule],
  providers: [WorkerHeartbeatService, DispatchProcessor],
})
export class WorkerModule {}
