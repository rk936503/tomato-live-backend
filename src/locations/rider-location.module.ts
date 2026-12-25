import { Module } from '@nestjs/common';
import { RiderLocationController } from './rider-location.controller';
import { RiderLocationService } from './rider-location.service';

@Module({
  controllers: [RiderLocationController],
  providers: [RiderLocationService],
  exports: [RiderLocationService],
})
export class RiderLocationModule {}
