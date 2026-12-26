import { Module } from '@nestjs/common';
import { RiderLocationModule } from '../locations/rider-location.module';
import { GroqClient } from './groq.client';
import { SupportAgent } from './support-agent';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';
import { SupportTools } from './support-tools';

@Module({
  imports: [RiderLocationModule],
  controllers: [SupportController],
  providers: [SupportService, SupportTools, SupportAgent, GroqClient],
})
export class SupportModule {}
