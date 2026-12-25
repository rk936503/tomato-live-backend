import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { TokenService } from '../../src/auth/token.service';
import type { UserRole } from '../../src/generated/prisma/client';
import { UsersService } from '../../src/users/users.service';

export const CITY = { lat: 30.7333, lng: 76.7794 };

export interface Actor {
  id: string;
  auth: { Authorization: string };
}

/** Creates a real user with a real token, skipping slow password hashing. */
export async function createActor(
  app: INestApplication,
  role: UserRole,
  location: typeof CITY | undefined = CITY,
): Promise<Actor> {
  const email = `${randomUUID()}@test.local`;
  const user = await app
    .get(UsersService)
    .create({ email, passwordHash: null, name: role, role, location });
  const token = await app.get(TokenService).sign(user);
  return { id: user.id, auth: { Authorization: `Bearer ${token}` } };
}
