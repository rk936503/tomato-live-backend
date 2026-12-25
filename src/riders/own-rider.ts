import { HttpStatus } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AppException } from '../common/app.exception';

/** Riders act only for themselves: the ID in the URL must be the one in the token. */
export function assertOwnRider(user: AuthUser, riderId: string): void {
  if (user.id !== riderId.toLowerCase()) {
    throw new AppException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You can only act as yourself');
  }
}
