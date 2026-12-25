import { Module } from '@nestjs/common';
import { DispatchQueueModule } from '../dispatch/dispatch.queue';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

@Module({
  imports: [DispatchQueueModule],
  controllers: [OrdersController],
  providers: [OrdersService],
})
export class OrdersModule {}
