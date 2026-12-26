import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { UserRole } from '../generated/prisma/client';
import type { AuthUser } from './auth.types';

export const IS_PUBLIC = 'auth:public';
export const ROLES = 'auth:roles';
export const TOKEN_IN_QUERY = 'auth:token-in-query';

/** Allows a route without a token. Every other route needs one. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Also accepts ?access_token=..., because browsers' EventSource cannot send headers. */
export const AllowTokenInQuery = () => SetMetadata(TOKEN_IN_QUERY, true);

/** Limits a route to the given roles. */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthUser =>
    context.switchToHttp().getRequest<{ user: AuthUser }>().user,
);
