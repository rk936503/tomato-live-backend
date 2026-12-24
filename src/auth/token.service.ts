import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '../generated/prisma/client';
import type { AuthUser } from './auth.types';

export const TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

@Injectable()
export class TokenService {
  constructor(private readonly jwt: JwtService) {}

  sign(user: AuthUser): Promise<string> {
    return this.jwt.signAsync({ role: user.role }, { subject: user.id });
  }

  /** Returns null for any token that is forged, expired or malformed. */
  async verify(token: string): Promise<AuthUser | null> {
    try {
      const payload = await this.jwt.verifyAsync<{ sub?: unknown; role?: unknown }>(token);
      const role = Object.values(UserRole).find((r) => r === payload.role);
      if (typeof payload.sub !== 'string' || !role) return null;
      return { id: payload.sub, role };
    } catch {
      return null;
    }
  }
}
