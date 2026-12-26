import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { AppException } from './app.exception';

export interface ErrorBody {
  success: false;
  error: { code: string; message: string };
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE',
  429: 'RATE_LIMITED',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

/** Turns every error into { success: false, error: { code, message } }. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, code, message } = this.describe(exception);

    if (status >= 500) {
      // Full details go to the log only, never to the client.
      this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    }
    // A stream (SSE) may already have started; its headers cannot be changed.
    if (response.headersSent) {
      response.end();
      return;
    }
    const body: ErrorBody = { success: false, error: { code, message } };
    response.status(status).json(body);
  }

  private describe(exception: unknown): { status: number; code: string; message: string } {
    if (exception instanceof AppException) {
      return {
        status: exception.getStatus(),
        code: exception.code,
        message: exception.message,
      };
    }
    // Errors from Nest, and from Express's body parser, which carry a status.
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : ((exception as { status?: unknown } | null)?.status ?? 500);
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return {
        status,
        code: CODE_BY_STATUS[status] ?? 'REQUEST_FAILED',
        message: exception instanceof Error ? exception.message : 'Request failed',
      };
    }
    return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong' };
  }
}
