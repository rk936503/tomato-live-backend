import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { AppException } from '../common/app.exception';
import { Env } from '../config/env';
import { TOLERANCE_SECONDS, verifySignature } from './webhook-signature';

/** A guard runs before validation, so an unsigned body is never even looked at. */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  private readonly logger = new Logger(WebhookSignatureGuard.name);

  constructor(private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RawBodyRequest<Request>>();
    const result = verifySignature(
      request.header('x-signature'),
      // The exact bytes received. Re-serialised JSON could differ and break the HMAC.
      request.rawBody,
      this.env.WEBHOOK_SECRET,
      Math.floor(Date.now() / 1000),
    );
    if (result === 'valid') return true;

    this.logger.warn(`Webhook rejected: ${result} signature`);
    throw result === 'expired'
      ? new AppException(
          HttpStatus.UNAUTHORIZED,
          'SIGNATURE_EXPIRED',
          `The signature time is more than ${TOLERANCE_SECONDS} seconds from now`,
        )
      : new AppException(
          HttpStatus.UNAUTHORIZED,
          'INVALID_SIGNATURE',
          'The X-Signature header is missing or wrong',
        );
  }
}
