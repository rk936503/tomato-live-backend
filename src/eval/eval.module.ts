import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RiderLocationModule } from '../locations/rider-location.module';
import { EvalController } from './eval.controller';
import { EvalService } from './eval.service';

@Module({
  imports: [AuthModule, RiderLocationModule],
  controllers: [EvalController],
  providers: [EvalService],
})
export class EvalModule {}
