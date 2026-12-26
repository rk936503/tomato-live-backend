import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppException } from '../common/app.exception';
import { IS_PUBLIC, TOKEN_IN_QUERY } from './auth.decorators';
import type { AuthUser } from './auth.types';
import { TokenService } from './token.service';

/**
 * Applied to every route. A new endpoint is therefore protected unless someone
 * deliberately marks it @Public().
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = this.findToken(request, context);
    const user = token ? await this.tokens.verify(token) : null;
    if (!user) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHORIZED',
        'A valid bearer token is required',
      );
    }
    request.user = user;
    return true;
  }

  private findToken(request: Request, context: ExecutionContext): string | undefined {
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme.toLowerCase() === 'bearer') return token;
    const inQuery = this.reflector.get<boolean | undefined>(TOKEN_IN_QUERY, context.getHandler());
    const { access_token: queryToken } = request.query;
    return inQuery && typeof queryToken === 'string' ? queryToken : undefined;
  }
}
