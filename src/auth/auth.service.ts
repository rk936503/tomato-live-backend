import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../common/app.exception';
import type { User } from '../generated/prisma/client';
import { UsersService } from '../users/users.service';
import type { LoginDto, RegisterDto, SessionDto } from './dto/auth.dto';
import { hashPassword, verifyPassword } from './password';
import { TOKEN_LIFETIME_SECONDS, TokenService } from './token.service';

@Injectable()
export class AuthService {
  /** Checked when an email is unknown, so both failures take the same time. */
  private readonly dummyHash = hashPassword('no-such-user');

  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokenService,
  ) {}

  async register({ password, ...details }: RegisterDto): Promise<SessionDto> {
    const user = await this.users.create({
      ...details,
      passwordHash: await hashPassword(password),
    });
    return this.startSession(user);
  }

  async login({ email, password }: LoginDto): Promise<SessionDto> {
    const user = await this.users.findByEmail(email);
    const matches = await verifyPassword(password, user?.passwordHash ?? (await this.dummyHash));
    if (!user?.passwordHash || !matches) {
      // The same answer for both cases, so it does not reveal who has an account.
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Email or password is incorrect',
      );
    }
    return this.startSession(user);
  }

  private async startSession(user: User): Promise<SessionDto> {
    return {
      token: await this.tokens.sign(user),
      expires_in: TOKEN_LIFETIME_SECONDS,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    };
  }
}
