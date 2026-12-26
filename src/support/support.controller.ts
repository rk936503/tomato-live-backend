import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { RateLimit } from '../common/rate-limit';
import { AskDto, AskResultDto, LateOrdersDto } from './support.dto';
import { SupportService } from './support.service';

@ApiTags('Support')
@ApiBearerAuth()
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post('ask')
  @RateLimit(60)
  @Roles('CUSTOMER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask about your own order, such as "Where is my order?" or "Why is it late?"',
    description:
      'An LLM looks up the order with tools and phrases the answer. The server checks the answer ' +
      'against the database. If the LLM is unavailable or its answer does not match the data, ' +
      '"source" is "fallback" and the answer is a plain one made from the same data. ' +
      '"status", "rider_location" and "delay" always come directly from the database.',
  })
  @ApiOkResponse({ type: AskResultDto })
  @ApiErrors(400, 401, 403, 404, 429)
  ask(@CurrentUser() user: AuthUser, @Body() body: AskDto): Promise<AskResultDto> {
    return this.support.ask(user.id, body);
  }

  @Get('delays')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Operations: late orders of the last 24 hours, with their reasons' })
  @ApiOkResponse({ type: LateOrdersDto })
  @ApiErrors(401, 403)
  delays(): Promise<LateOrdersDto> {
    return this.support.lateOrders();
  }
}
