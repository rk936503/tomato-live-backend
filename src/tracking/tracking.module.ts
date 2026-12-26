import { Module } from '@nestjs/common';
import { RiderLocationModule } from '../locations/rider-location.module';
import { TrackingController } from './tracking.controller';
import { TrackingHub } from './tracking.hub';
import { TrackingService } from './tracking.service';

@Module({
  imports: [RiderLocationModule],
  controllers: [TrackingController],
  providers: [TrackingService, TrackingHub],
})
export class TrackingModule {}
