import { Module } from '@nestjs/common';
import { DispatchQueueModule } from '../dispatch/dispatch.queue';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';

@Module({
  imports: [DispatchQueueModule],
  controllers: [OffersController],
  providers: [OffersService],
})
export class RidersModule {}
