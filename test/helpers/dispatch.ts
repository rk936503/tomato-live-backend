import { INestApplicationContext } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '../../src/config/config.module';
import { DispatchModule } from '../../src/dispatch/dispatch.module';
import { DispatchService } from '../../src/dispatch/dispatch.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { RedisModule } from '../../src/redis/redis.module';
import { WorkerModule } from '../../src/worker/worker.module';
import { CITY } from './actors';

/** About this many km north of the city centre, where restaurants are. */
export const north = (km: number) => ({ lat: CITY.lat + km / 111.2, lng: CITY.lng });

/** The real worker process, with its queue. */
export async function startWorker(): Promise<INestApplicationContext> {
  const worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  return worker.init();
}

/** A dispatcher with its own database and Redis connections, but without the queue. */
export async function startDispatcher(): Promise<{ service: DispatchService; module: TestingModule }> {
  const module = await Test.createTestingModule({
    imports: [ConfigModule, PrismaModule, RedisModule, DispatchModule],
  }).compile();
  return { service: module.get(DispatchService), module };
}

/** Creates a paid READY order directly. The HTTP path is tested separately. */
export async function readyOrder(
  prisma: PrismaService,
  customerId: string,
  restaurantId: string,
): Promise<string> {
  const order = await prisma.order.create({
    data: {
      customerId,
      restaurantId,
      status: 'READY',
      total: 100,
      dropoffLat: CITY.lat,
      dropoffLng: CITY.lng,
      acceptedAt: new Date(),
      readyAt: new Date(),
      payment: { create: { amount: 100, status: 'PAID', paidAt: new Date() } },
    },
  });
  return order.id;
}

/** The rules that must hold after any amount of concurrency. */
export async function findViolations(prisma: PrismaService): Promise<string[]> {
  const violations: string[] = [];
  const doubles = await prisma.$queryRaw<{ id: string }[]>`
    SELECT order_id AS id FROM assignments WHERE status <> 'CANCELLED'
    GROUP BY order_id HAVING count(*) > 1`;
  if (doubles.length) violations.push(`${doubles.length} orders have two riders`);

  const riders = await prisma.$queryRaw<{ load: number; actual: number; capacity: number }[]>`
    SELECT r.current_load AS load, r.capacity,
      ((SELECT count(*) FROM assignments a WHERE a.rider_id = r.id AND a.status = 'ACTIVE') +
       (SELECT count(*) FROM delivery_offers o WHERE o.rider_id = r.id AND o.status = 'PENDING')
      )::int AS actual
    FROM riders r`;
  for (const { load, actual, capacity } of riders) {
    if (actual > capacity) violations.push(`rider holds ${actual} of ${capacity}`);
    if (actual !== load) violations.push(`current_load is ${load}, but the rows say ${actual}`);
  }
  return violations;
}
