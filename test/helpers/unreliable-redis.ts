import { AddressInfo, connect, createServer, Server, Socket } from 'node:net';

/** Forwards connections to the test Redis, so a test can cut and restore them. */
export class UnreliableRedis {
  private readonly sockets = new Set<Socket>();
  private readonly target = new URL(process.env.REDIS_URL as string);
  private server?: Server;
  private port = 0;

  get url(): string {
    return `redis://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    const server = createServer((client) => {
      const redis = connect(Number(this.target.port), this.target.hostname);
      for (const [from, to] of [[client, redis], [redis, client]]) {
        this.sockets.add(from);
        from.on('error', () => {}).on('close', () => {
          this.sockets.delete(from);
          to.destroy();
        });
        from.pipe(to);
      }
    });
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', resolve));
    this.port = (server.address() as AddressInfo).port; // the same port after a restart
    this.server = server;
  }

  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server?.close(resolve));
    this.sockets.forEach((socket) => socket.destroy());
    await closed;
  }
}
