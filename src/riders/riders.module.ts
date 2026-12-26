import { Module } from '@nestjs/common';
import { DispatchQueueModule } from '../dispatch/dispatch.queue';
import { TrackingPublisherModule } from '../tracking/tracking.publisher';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';

@Module({
  imports: [DispatchQueueModule, TrackingPublisherModule],
  controllers: [OffersController],
  providers: [OffersService],
})
export class RidersModule {}
