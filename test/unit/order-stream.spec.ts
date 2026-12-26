import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { OrderStream, type TrackedOrder, type TrackingSource } from '../../src/tracking/order-stream';
import type { Listener, TrackingHub } from '../../src/tracking/tracking.hub';

/** A client that stopped reading cannot be produced reliably over a real socket. */
class StuckResponse extends EventEmitter {
  writableNeedDrain = false;
  writableLength = 0;
  written: string[] = [];
  writeHead = () => this;
  write = (text: string) => this.written.push(text) > 0;
  end = () => this.emit('close');
  destroy = () => this.emit('close');
}

describe('a client that does not read', () => {
  const listeners = new Map<string, Listener>();
  const hub = {
    streams: new Set(),
    subscribe: async (name: string, listener: Listener) => {
      listeners.set(name, listener);
      return () => listeners.delete(name);
    },
  } as unknown as TrackingHub;
  const order = {
    id: 'o1', status: 'PICKED_UP', payment: { status: 'PAID' }, dropoffLat: 1, dropoffLng: 1,
    restaurant: { lat: 1, lng: 1 }, assignments: [{ riderId: 'r1' }],
  } as unknown as TrackedOrder;
  const source: TrackingSource = {
    loadOrder: async () => order,
    eventsAfter: async () => [],
    lastEventId: async () => 5n,
    position: async () => null,
  };

  it('skips positions while it is behind, and is disconnected when far behind', async () => {
    const response = new StuckResponse();
    await new OrderStream(response as unknown as ServerResponse, hub, source, 60_000).start(order, null);
    const move = () => listeners.get('track:rider:r1')?.(JSON.stringify({ lat: 1, lng: 1, at: Date.now() }));
    const count = () => response.written.filter((text) => text.includes('event: location')).length;

    move();
    expect(count()).toBe(1);
    response.writableNeedDrain = true;
    for (let i = 0; i < 1000; i++) move();
    expect(count()).toBe(1); // nothing piles up

    response.writableNeedDrain = false;
    response.writableLength = 300 * 1024;
    move();
    expect(listeners.size).toBe(0); // disconnected and cleaned up
    expect(hub.streams.size).toBe(0);
  });
});
