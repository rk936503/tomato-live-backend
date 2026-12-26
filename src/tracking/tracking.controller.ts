import { Controller, Get, Headers, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowTokenInQuery, CurrentUser } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { UuidParam } from '../common/uuid-param';
import { TrackingService } from './tracking.service';

@ApiTags('Tracking')
@ApiBearerAuth()
@Controller('orders')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get(':id/track')
  @AllowTokenInQuery()
  @ApiOperation({
    summary: 'Follow an order live (Server-Sent Events)',
    description: [
      'For its customer, restaurant, assigned rider, or an admin. "Try it out" cannot show a stream; use curl -N.',
      '',
      '| Event | When |',
      '|---|---|',
      '| `snapshot` | First, and after every reconnect |',
      '| `status` | The order status changes |',
      '| `rider_assigned` | A rider accepts |',
      '| `location` | The rider moves. Has `lat`, `lng`, `eta_seconds`, `eta_at` |',
      '| `tracking_unavailable` | The rider sent no location for 60 seconds |',
      '| `heartbeat` | Every 15 seconds |',
      '| `end` | Delivered or cancelled. The stream closes |',
      '',
      'Without a current location, `tracking_available` is false and `reason` says why. ' +
        'Reconnect with the `Last-Event-ID` header to receive missed status changes. ' +
        'Browsers do this automatically.',
      '',
      'ETA = straight-line distance × 1.3 ÷ 20 km/h, via the restaurant before pickup.',
    ].join('\n'),
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiQuery({
    name: 'access_token',
    required: false,
    description: 'Only for browsers: EventSource cannot send an Authorization header',
  })
  @ApiHeader({ name: 'Last-Event-ID', required: false })
  @ApiProduces('text/event-stream')
  @ApiOkResponse({
    description: 'A stream of events',
    content: {
      'text/event-stream': {
        example:
          'id: 42\nevent: status\ndata: {"type":"status","order_id":"…","status":"PICKED_UP","at":"2026-12-26T10:00:00.000Z"}\n\n' +
          'event: location\ndata: {"type":"location","order_id":"…","rider_id":"…","tracking_available":true,"lat":30.7333,"lng":76.7794,"location_at":"2026-12-26T10:00:05.000Z","eta_seconds":420,"eta_at":"2026-12-26T10:07:05.000Z"}\n\n',
      },
    },
  })
  @ApiNoContentResponse({ description: 'Reconnected to a finished order: nothing more will come' })
  @ApiErrors(400, 401, 404)
  track(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Headers('last-event-id') lastEventId: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    return this.tracking.open(user, id, lastEventId, response);
  }
}
