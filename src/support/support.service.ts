import { Injectable } from '@nestjs/common';
import type { DelayReason } from './delay';
import { analyseDelay } from './delay';
import { ORDER_INCLUDE } from '../orders/order.mapper';
import { PrismaService } from '../prisma/prisma.service';
import { isFinished } from '../tracking/order-stream';
import { plainAnswer } from './fallback';
import { SupportAgent } from './support-agent';
import type { AskDto, AskResultDto, LateOrdersDto } from './support.dto';
import { SupportTools } from './support-tools';

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const DAY_MS = 24 * 60 * 60_000;

@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tools: SupportTools,
    private readonly agent: SupportAgent,
  ) {}

  async ask(customerId: string, { question, order_id }: AskDto): Promise<AskResultDto> {
    const orderId = order_id ?? UUID.exec(question)?.[0] ?? (await this.currentOrder(customerId));
    if (!orderId) {
      return {
        answer: 'You have no orders yet, so there is nothing to look up.',
        source: 'fallback',
        tools_used: [],
        order_id: null,
        status: null,
        rider_location: null,
        delay: null,
      };
    }

    // Reading the facts first also checks ownership: somebody else's order is a
    // 404 here, before anything is sent to the LLM.
    const status = await this.tools.getOrderStatus(orderId, customerId);
    const [location, delay] = await Promise.all([
      this.tools.getRiderLocation(orderId, customerId),
      this.tools.classifyDelayReason(orderId, customerId),
    ]);

    const ai = await this.agent.answer(question, orderId, customerId, { ...status, ...delay });
    return {
      answer:
        ai?.answer ??
        plainAnswer(question, { status, location, delay, finished: isFinished(status.status) }),
      source: ai ? 'ai' : 'fallback',
      tools_used: ai?.toolsUsed ?? ['getOrderStatus', 'getRiderLocation', 'classifyDelayReason'],
      // These always come from the database, whatever the answer says.
      order_id: orderId.toLowerCase(),
      status: status.status,
      rider_location: location.available
        ? { ...location.position, eta_minutes: location.eta_minutes }
        : null,
      delay,
    };
  }

  /** For operations: unfinished orders that are late, with the reason. */
  async lateOrders(): Promise<LateOrdersDto> {
    const now = new Date();
    const orders = await this.prisma.order.findMany({
      where: {
        status: { notIn: ['DELIVERED', 'CANCELLED'] },
        createdAt: { gt: new Date(now.getTime() - DAY_MS) },
      },
      include: { ...ORDER_INCLUDE, restaurant: true },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const late = orders
      .map((order) => ({
        order_id: order.id,
        restaurant_id: order.restaurantId,
        status: order.status,
        ...analyseDelay(order, now),
      }))
      .filter((order) => order.is_late)
      .sort((a, b) => b.minutes_late - a.minutes_late);

    const byReason: Partial<Record<DelayReason, number>> = {};
    for (const { reason } of late) if (reason) byReason[reason] = (byReason[reason] ?? 0) + 1;
    return { by_reason: byReason, orders: late };
  }

  private async currentOrder(customerId: string): Promise<string | undefined> {
    const newest = { where: { customerId }, orderBy: { createdAt: 'desc' as const }, select: { id: true } };
    const open = await this.prisma.order.findFirst({
      ...newest,
      where: { customerId, status: { notIn: ['DELIVERED', 'CANCELLED'] } },
    });
    return (open ?? (await this.prisma.order.findFirst(newest)))?.id;
  }
}
