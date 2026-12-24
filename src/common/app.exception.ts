import { HttpException, HttpStatus } from '@nestjs/common';

/** An expected failure with a stable code that API clients can rely on. */
export class AppException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
  ) {
    super(message, status);
  }
}
