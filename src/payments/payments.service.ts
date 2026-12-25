import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import { PrismaService } from '../prisma/prisma.service';
import { PAYMENT_SUCCEEDED, type PaymentWebhookDto, type WebhookResultDto } from './payments.dto';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Everything happens in one transaction. If any step fails, the event ID is
   * not kept either, so the provider can safely send the event again.
   */
  async handleEvent(event: PaymentWebhookDto): Promise<WebhookResultDto> {
    if (event.type !== PAYMENT_SUCCEEDED) {
      this.logger.log(`Webhook ${event.id} ignored: type ${event.type}`);
      return { result: 'ignored' };
    }
    const { order_id: orderId, amount } = event.data;

    return this.prisma.$transaction(async (tx) => {
      // Same lock as a status change, so paying and cancelling cannot interleave.
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: { payment: true },
      });
      if (!order?.payment) {
        throw new AppException(HttpStatus.NOT_FOUND, 'ORDER_NOT_FOUND', 'Order not found');
      }

      // INSERT ... ON CONFLICT DO NOTHING. The event ID is the primary key, so
      // of any number of identical events, exactly one gets count = 1.
      const { count } = await tx.webhookEvent.createMany({
        data: { id: event.id, type: event.type, orderId, payload: { order_id: orderId, amount } },
        skipDuplicates: true,
      });
      if (count === 0) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'EVENT_ALREADY_PROCESSED',
          'This event was already processed. Nothing was changed',
        );
      }

      if (amount !== order.total) {
        this.logger.warn(`Order ${orderId}: paid ${amount} paise, expected ${order.total}`);
        throw new AppException(
          HttpStatus.UNPROCESSABLE_ENTITY,
          'AMOUNT_MISMATCH',
          'The amount does not equal the order total',
        );
      }

      if (order.payment.status !== 'PENDING') {
        // A new event for a paid order. Keep its record, but pay only once.
        this.logger.warn(`Order ${orderId}: event ${event.id} pays it a second time`);
        return { result: 'already_paid', payment_status: order.payment.status };
      }

      // Money that arrives after a cancellation has to go back.
      const status = order.status === 'CANCELLED' ? 'REFUND_PENDING' : 'PAID';
      await tx.payment.update({ where: { orderId }, data: { status, paidAt: new Date() } });
      await tx.orderEvent.create({
        data: { orderId, type: 'PAYMENT_SUCCEEDED', data: { event_id: event.id, amount } },
      });
      this.logger.log(`Order ${orderId}: payment ${status}, ${amount} paise`);
      return { result: 'processed', payment_status: status };
    });
  }
}
