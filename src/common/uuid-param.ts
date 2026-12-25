import { HttpStatus, Param, ParseUUIDPipe } from '@nestjs/common';
import { AppException } from './app.exception';

/** Reads a UUID from the URL, or fails with 400 in the shared error format. */
export const UuidParam = (name: string) =>
  Param(
    name,
    new ParseUUIDPipe({
      exceptionFactory: () =>
        new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', `${name} must be a UUID`),
    }),
  );
