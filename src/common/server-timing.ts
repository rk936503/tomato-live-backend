import type { NextFunction, Request, Response } from 'express';

/**
 * Adds the standard Server-Timing header: how long this server worked on the
 * request. The rest of the time a client measures is the network.
 */
export function serverTiming(_: Request, response: Response, next: NextFunction): void {
  const start = performance.now();
  const writeHead = response.writeHead;
  // Every response passes through writeHead just before it is sent.
  response.writeHead = function (this: Response, ...args: unknown[]) {
    this.setHeader('Server-Timing', `app;dur=${(performance.now() - start).toFixed(1)}`);
    return (writeHead as (...a: unknown[]) => Response).apply(this, args);
  } as typeof response.writeHead;
  next();
}
