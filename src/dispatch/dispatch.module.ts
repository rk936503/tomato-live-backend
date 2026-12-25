import { Module } from '@nestjs/common';
import { RiderLocationModule } from '../locations/rider-location.module';
import { DispatchService } from './dispatch.service';

@Module({
  imports: [RiderLocationModule],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
