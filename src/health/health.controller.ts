import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/auth.decorators';
import { HealthReport, HealthService } from './health.service';

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Check the database, Redis and the background worker' })
  @ApiResponse({
    status: 200,
    description: 'API can serve requests. "degraded" means no worker is running.',
    example: { status: 'ok', checks: { database: 'up', redis: 'up', worker: 'up' } },
  })
  @ApiResponse({
    status: 503,
    description: 'The database or Redis is unreachable.',
    example: { status: 'error', checks: { database: 'down', redis: 'up', worker: 'up' } },
  })
  async check(@Res({ passthrough: true }) response: Response): Promise<HealthReport> {
    const report = await this.health.check();
    // A dead worker does not return 503: restarting the API would not fix it.
    if (report.status === 'error') response.status(HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }
}
