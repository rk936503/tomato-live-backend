import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { RedisService } from '../redis/redis.service';
import { AppException } from './app.exception';

interface Limit {
  perMinute: number;
  /** user: the signed-in account. email: the "email" field of the request body. */
  by: 'user' | 'email';
}

const RATE_LIMIT = 'rate-limit';

/** For every signed-in user on every route without its own limit. */
const DEFAULT_LIMIT: Limit = { perMinute: 3_000, by: 'user' };

/** Gives a route its own limit. */
export const RateLimit = (perMinute: number, by: Limit['by'] = 'user') =>
  SetMetadata(RATE_LIMIT, { perMinute, by } satisfies Limit);

const WINDOW_SECONDS = 60;
const REDIS_TIMEOUT_MS = 250;

/**
 * Counts requests per account and minute in Redis, so all API processes share
 * one count. It counts accounts and not IP addresses, because many riders can
 * share one address, for example a mobile network or a load test.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const own = this.reflector.get<Limit | undefined>(RATE_LIMIT, context.getHandler());
    const limit = own ?? DEFAULT_LIMIT;
    const http = context.switchToHttp();
    const subject = this.subjectOf(http.getRequest(), limit.by);
    if (!subject) return true; // public route, or a body that validation will reject

    const route = own ? `${context.getClass().name}.${context.getHandler().name}` : 'any';
    const count = await this.count(`${route}:${subject}`);
    if (count === null) return true;

    const response = http.getResponse<Response>();
    const reset = WINDOW_SECONDS - (Math.floor(Date.now() / 1000) % WINDOW_SECONDS);
    response.setHeader('RateLimit-Limit', limit.perMinute);
    response.setHeader('RateLimit-Remaining', Math.max(0, limit.perMinute - count));
    response.setHeader('RateLimit-Reset', reset);
    if (count <= limit.perMinute) return true;

    response.setHeader('Retry-After', reset);
    throw new AppException(
      HttpStatus.TOO_MANY_REQUESTS,
      'RATE_LIMITED',
      `Too many requests. Try again in ${reset} seconds`,
    );
  }

  private subjectOf(request: Request & { user?: AuthUser }, by: Limit['by']): string | undefined {
    if (by === 'user') return request.user?.id;
    const email = (request.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 254) : undefined;
  }

  /** Returns null when Redis does not answer: better unlimited than unavailable. */
  private async count(name: string): Promise<number | null> {
    const minute = Math.floor(Date.now() / 1000 / WINDOW_SECONDS);
    const key = `rate:${name}:${minute}`;
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        // MULTI makes sure that a counter never exists without an expiry.
        this.redis.client.multi().incr(key).expire(key, WINDOW_SECONDS).exec(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), REDIS_TIMEOUT_MS);
        }),
      ]);
      return Number(result?.[0]?.[1]);
    } catch (error) {
      this.logger.warn(`Rate limit skipped: ${(error as Error).message}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
