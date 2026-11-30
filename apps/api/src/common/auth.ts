import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import { AppConfig, CONFIG } from '../config';
import { forbidden } from './errors';

export interface AuthUser {
  id: string;
  role: Role;
  partyId: string | null;
  name: string;
}

export const STAFF_ROLES: Role[] = [Role.ADMIN, Role.OPS, Role.FINANCE, Role.COMPLIANCE, Role.SUPPLY];
export const isStaff = (u: AuthUser) => STAFF_ROLES.includes(u.role);

const PUBLIC_KEY = 'isPublic';
const ROLES_KEY = 'roles';

/** No login needed. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Roles allowed on this route. Routes without this decorator are open to staff roles only. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
/** Any logged-in user, including drivers and suppliers. Handlers must scope data themselves. */
export const AnyUser = () => SetMetadata(ROLES_KEY, Object.values(Role));

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<Request & { user: AuthUser }>().user;
});

export function signAccessToken(user: AuthUser, config: AppConfig): string {
  return jwt.sign({ role: user.role, partyId: user.partyId, name: user.name }, config.jwtSecret, {
    subject: user.id,
    expiresIn: config.accessTtlSec,
    algorithm: 'HS256',
  });
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Login required' });

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, this.config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Session expired or invalid' });
    }
    const user: AuthUser = {
      id: String(payload.sub),
      role: payload.role as Role,
      partyId: (payload.partyId as string | null) ?? null,
      name: String(payload.name ?? ''),
    };
    req.user = user;

    const allowed = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, targets) ?? STAFF_ROLES;
    if (!allowed.includes(user.role)) throw forbidden('Your role cannot do this');
    return true;
  }
}
