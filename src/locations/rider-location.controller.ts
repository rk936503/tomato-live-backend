import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { RateLimit } from '../common/rate-limit';
import { UuidParam } from '../common/uuid-param';
import { assertOwnRider } from '../riders/own-rider';
import { PingDto, PingResultDto } from './rider-location.dto';
import { RiderLocationService } from './rider-location.service';

@ApiTags('Riders')
@ApiBearerAuth()
@Controller('riders')
export class RiderLocationController {
  constructor(private readonly locations: RiderLocationService) {}

  @Post(':id/location')
  @RateLimit(600) // normal is 12
  @Roles('RIDER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send the current location (every 5 seconds)',
    description: 'A rider who sends nothing for 60 seconds is offline and gets no offers.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: PingResultDto })
  @ApiErrors(400, 401, 403, 404, 429)
  async ping(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() body: PingDto,
  ): Promise<PingResultDto> {
    assertOwnRider(user, id);
    const { lat, lng, seenAt } = await this.locations.record(user.id, body);
    return { rider_id: user.id, lat, lng, last_seen_at: seenAt.toISOString() };
  }
}
