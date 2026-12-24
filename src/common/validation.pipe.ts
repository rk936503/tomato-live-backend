import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { AppException } from './app.exception';

/** Collects messages from nested objects too, such as "location.lat ...". */
function messages(errors: ValidationError[], path = ''): string[] {
  return errors.flatMap((error) => [
    ...Object.values(error.constraints ?? {}).map((message) => path + message),
    ...messages(error.children ?? [], `${path}${error.property}.`),
  ]);
}

export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    // Unknown fields are dropped, so a client cannot set e.g. "capacity".
    whitelist: true,
    exceptionFactory: (errors) =>
      new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', messages(errors).join('; ')),
  });
}
