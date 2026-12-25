import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Public } from '../auth/auth.decorators';
import { ApiErrors } from '../common/api-errors.decorator';
import { PaymentWebhookDto, WebhookResultDto } from './payments.dto';
import { PaymentsService } from './payments.service';
import { WebhookSignatureGuard } from './webhook-signature.guard';

@ApiTags('Payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  // Public means "no JWT": the caller is the payment provider, not a user.
  // The signature proves who it is instead.
  @Public()
  @UseGuards(WebhookSignatureGuard)
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Receive a payment event from the provider',
    description:
      'X-Signature is "t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>". ' +
      'The time must be within 300 seconds of now. ' +
      '401: INVALID_SIGNATURE or SIGNATURE_EXPIRED. ' +
      '409: EVENT_ALREADY_PROCESSED, for a replayed event ID; nothing changes. ' +
      '422: AMOUNT_MISMATCH.',
  })
  @ApiHeader({
    name: 'X-Signature',
    required: true,
    example: 't=1798180000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd',
  })
  @ApiOkResponse({ type: WebhookResultDto })
  @ApiErrors(400, 401, 404, 409)
  @ApiUnprocessableEntityResponse({ description: 'AMOUNT_MISMATCH' })
  webhook(@Body() event: PaymentWebhookDto): Promise<WebhookResultDto> {
    return this.payments.handleEvent(event);
  }
}
