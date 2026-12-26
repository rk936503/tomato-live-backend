import { Module } from '@nestjs/common';
import { DispatchQueueModule } from '../dispatch/dispatch.queue';
import { TrackingPublisherModule } from '../tracking/tracking.publisher';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [DispatchQueueModule, TrackingPublisherModule],
  controllers: [OrdersController],
  providers: [OrdersService],
})
export class OrdersModule {}
