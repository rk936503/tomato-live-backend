import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthUser } from '../auth/auth.types';
import { ApiErrors } from '../common/api-errors.decorator';
import { RateLimit } from '../common/rate-limit';
import { AppException } from '../common/app.exception';
import { UuidParam } from '../common/uuid-param';
import { CreateOrderPipe, type OrderRequest } from './create-order.pipe';
import { ChangeStatusDto, CreateOrderDto, OrderDto } from './orders.dto';
import { OrdersService } from './orders.service';

@ApiTags('Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  @RateLimit(600)
  @Roles('CUSTOMER')
  @ApiOperation({
    summary: 'Place an order',
    description:
      'Repeating a request with the same Idempotency-Key returns the original response with the ' +
      'header "Idempotent-Replayed: true" and creates nothing. The server calculates the total. ' +
      'Only when EVAL_MODE=true, an item may give "name" and "price" (paise) instead of "menu_item_id".',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, example: 'order-7f3a', description: '1-255 characters' })
  @ApiBody({
    type: CreateOrderDto,
    examples: {
      menu: {
        summary: 'Menu items',
        value: {
          restaurant_id: '3b0f0c5e-5a51-4b0e-9d0e-2f1f6f1f0a11',
          items: [{ menu_item_id: '9c2b7a44-0a0f-4a53-8f58-6d1b1c1d2e22', quantity: 2 }],
          dropoff: { lat: 30.741, lng: 76.768, address: 'House 12, Sector 22' },
        },
      },
      evaluation: {
        summary: 'Inline items (EVAL_MODE=true only)',
        value: {
          restaurant_id: '3b0f0c5e-5a51-4b0e-9d0e-2f1f6f1f0a11',
          items: [{ name: 'Paneer Tikka', price: 100, quantity: 1 }],
        },
      },
    },
  })
  @ApiCreatedResponse({ type: OrderDto })
  @ApiErrors(400, 401, 403, 404, 429)
  @ApiUnprocessableEntityResponse({
    description: 'IDEMPOTENCY_KEY_REUSED: the key was used with a different request',
  })
  async create(
    @CurrentUser() user: AuthUser,
    @Headers('idempotency-key') key: string | undefined,
    @Body(CreateOrderPipe) body: OrderRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderDto> {
    if (!key || key.length > 255) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header of 1 to 255 characters',
      );
    }
    const { order, replayed } = await this.orders.create(user.id, key, body);
    if (replayed) response.setHeader('Idempotent-Replayed', 'true');
    return order;
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get an order',
    description: 'For its customer, its restaurant, its assigned rider, or an admin.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OrderDto })
  @ApiErrors(400, 401, 404)
  get(@CurrentUser() user: AuthUser, @UuidParam('id') id: string): Promise<OrderDto> {
    return this.orders.get(user, id);
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Change the status of an order',
    description:
      'PLACED → ACCEPTED → READY (restaurant) → PICKED_UP → DELIVERED (assigned rider). ' +
      'CANCELLED: customer while PLACED; restaurant until pickup. Admins can make any legal move. ' +
      'ACCEPTED needs a successful payment. Repeating the current status changes nothing. ' +
      'Error codes: ILLEGAL_TRANSITION, PAYMENT_REQUIRED, NO_RIDER_ASSIGNED (all 409).',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: OrderDto })
  @ApiErrors(400, 401, 403, 404, 409)
  changeStatus(
    @CurrentUser() user: AuthUser,
    @UuidParam('id') id: string,
    @Body() body: ChangeStatusDto,
  ): Promise<OrderDto> {
    return this.orders.changeStatus(user, id, body.status);
  }
}
