import type { Prisma } from '../generated/prisma/client';

/*
 * riders.current_load = pending offers + active assignments.
 *
 *   offer created            +1  (DispatchService)
 *   offer accepted            0  (the offer's slot becomes the assignment's)
 *   offer rejected/expired/withdrawn, assignment delivered/cancelled   -1
 *
 * Every change happens in the same transaction as the row that caused it.
 */

export async function releaseSlot(tx: Prisma.TransactionClient, riderId: string): Promise<void> {
  await tx.rider.update({ where: { id: riderId }, data: { currentLoad: { decrement: 1 } } });
}
