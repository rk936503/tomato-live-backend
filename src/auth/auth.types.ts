import type { UserRole } from '../generated/prisma/client';

/** The signed-in user, taken from a verified token. */
export interface AuthUser {
  id: string;
  role: UserRole;
}
