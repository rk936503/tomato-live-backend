import { Queue, QueueEvents, Worker } from 'bullmq';
import Redis from 'ioredis';

/** Proves the installed versions support what later phases depend on. */
describe('infrastructure', () => {
  it('BullMQ delivers a delayed job to a worker', async () => {
    const connection = { url: process.env.REDIS_URL, maxRetriesPerRequest: null };
    const name = `smoke-${Date.now()}`;
    const queue = new Queue<{ n: number }>(name, { connection });
    const events = new QueueEvents(name, { connection });
    const worker = new Worker<{ n: number }, number>(name, async (job) => job.data.n * 2, {
      connection,
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add('double', { n: 21 }, { delay: 200 });
      expect(await job.waitUntilFinished(events, 5000)).toBe(42);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it('Redis supports GEOSEARCH ordered by distance', async () => {
    const redis = new Redis(process.env.REDIS_URL as string);
    const key = `geo-smoke-${Date.now()}`;
    try {
      await redis.geoadd(key, 76.7794, 30.7333, 'near', 76.8, 30.75, 'far');
      const found = await redis.geosearch(
        key, 'FROMLONLAT', 76.7794, 30.7333, 'BYRADIUS', 5, 'km', 'ASC',
      );
      expect(found).toEqual(['near', 'far']);
    } finally {
      await redis.del(key);
      await redis.quit();
    }
  });
});
