import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

const EXAMPLES = {
  400: ['VALIDATION_ERROR', 'email must be an email'],
  401: ['UNAUTHORIZED', 'A valid bearer token is required'],
  403: ['FORBIDDEN', 'Your role cannot do this'],
  404: ['NOT_FOUND', 'Not found'],
  409: ['CONFLICT', 'The request conflicts with the current state'],
  429: ['RATE_LIMITED', 'Too many requests. Try again in 42 seconds'],
} as const;

/** Documents the shared error format for the given status codes. */
export function ApiErrors(...statuses: (keyof typeof EXAMPLES)[]) {
  return applyDecorators(
    ...statuses.map((status) => {
      const [code, message] = EXAMPLES[status];
      return ApiResponse({
        status,
        description: code,
        example: { success: false, error: { code, message } },
      });
    }),
  );
}
