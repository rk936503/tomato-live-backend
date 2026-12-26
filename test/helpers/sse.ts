import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';

export interface SseMessage {
  id?: string;
  event: string;
  data: Record<string, any>;
}

/** Makes the app listen on a free port: a stream needs a real connection. */
export async function listen(app: INestApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  return `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
}

/** A minimal SSE client that keeps every message it received. */
export class SseClient {
  readonly messages: SseMessage[] = [];
  ended = false;
  private readonly abort = new AbortController();

  static async open(url: string, headers: Record<string, string> = {}): Promise<SseClient> {
    const client = new SseClient();
    const response = await fetch(url, { headers, signal: client.abort.signal });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    if (!response.headers.get('content-type')?.startsWith('text/event-stream')) {
      throw new Error('Not an event stream');
    }
    void client.read(response).catch(() => undefined);
    return client;
  }

  private async read(response: Response): Promise<void> {
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() as string;
      for (const block of blocks) {
        const field = (name: string) =>
          block.split('\n').find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
        const data = field('data');
        if (data) {
          this.messages.push({ id: field('id'), event: field('event') ?? 'message', data: JSON.parse(data) });
        }
      }
    }
    this.ended = true;
  }

  names(): string[] {
    return this.messages.map((m) => m.event).filter((e) => e !== 'heartbeat');
  }

  /** Waits for a message, including ones that already arrived. */
  async waitFor(event: string, matches: (data: SseMessage['data']) => boolean = () => true, ms = 5_000) {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = this.messages.find((m) => m.event === event && matches(m.data));
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`No "${event}". Got: ${this.names().join(', ')}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  close(): void {
    this.abort.abort();
  }
}
