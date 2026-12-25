import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { UuidParam } from '../common/uuid-param';
import { OfferAnswerDto, OfferListDto } from './offers.dto';
import { OffersService } from './offers.service';
import { assertOwnRider } from './own-rider';

@ApiTags('Riders')
@ApiBearerAuth()
@Roles('RIDER')
@Controller('riders/:id/offers')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @ApiOperation({ summary: 'List offers that can still be accepted' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OfferListDto })
  @ApiErrors(400, 401, 403)
  async list(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<OfferListDto> {
    assertOwnRider(user, id);
    return { offers: await this.offers.list(user.id) };
  }

  @Post(':offerId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept an offer within 30 seconds',
    description:
      'Accepting again returns the same answer. 409 codes: OFFER_EXPIRED, OFFER_UNAVAILABLE ' +
      '(rejected or withdrawn), ORDER_ALREADY_ASSIGNED, RIDER_AT_CAPACITY.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'offerId', format: 'uuid' })
  @ApiOkResponse({ type: OfferAnswerDto })
  @ApiErrors(400, 401, 403, 404, 409)
  accept(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('offerId') offerId: string,
  ): Promise<OfferAnswerDto> {
    assertOwnRider(user, id);
    return this.offers.accept(user.id, offerId);
  }

  @Post(':offerId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reject an offer, so the next rider is asked immediately',
    description: 'The same order is never offered to this rider again.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiParam({ name: 'offerId', format: 'uuid' })
  @ApiOkResponse({ type: OfferAnswerDto })
  @ApiErrors(400, 401, 403, 404, 409)
  reject(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @UuidParam('offerId') offerId: string,
  ): Promise<OfferAnswerDto> {
    assertOwnRider(user, id);
    return this.offers.reject(user.id, offerId);
  }
}
