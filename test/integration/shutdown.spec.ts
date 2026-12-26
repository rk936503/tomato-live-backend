import { startApi } from '../helpers/app';
import { startWorker } from '../helpers/dispatch';

/**
 * A deployment can stop a process right after starting it. BullMQ used to throw
 * an unhandled error then, which crashes Node (and this test run).
 */
it('can be stopped immediately after starting', async () => {
  for (let i = 0; i < 10; i++) {
    await (await startApi()).close();
    await (await startWorker()).close();
  }
  await new Promise((resolve) => setTimeout(resolve, 200)); // a late error would appear here
});
