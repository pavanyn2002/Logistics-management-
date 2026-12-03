import { CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import type { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { AppConfig, CONFIG } from '../config';
import { hashApiKey, looksLikeApiKey } from './api-keys';
import { forbidden } from './errors';
import { PrismaService } from './prisma.service';
import { RateLimiter, TooManyRequests } from './rate-limit';

export interface AuthUser {
  id: string;
  role: Role;
  partyId: string | null;
  name: string;
}

export const STAFF_ROLES: Role[] = [Role.ADMIN, Role.OPS, Role.FINANCE, Role.COMPLIANCE, Role.SUPPLY];
export const isStaff = (u: AuthUser) => STAFF_ROLES.includes(u.role);

/** A platform calling with an API key (PRD CHN-3). Set on requests to @PlatformClient routes only. */
export interface ApiClientPrincipal {
  clientId: string;
  customerId: string;
  keyId: string;
}

const PUBLIC_KEY = 'isPublic';
const ROLES_KEY = 'roles';
const PLATFORM_KEY = 'platformClient';
/** Do not write lastUsedAt more often than this per key; it is informational. */
const KEY_TOUCH_INTERVAL_MS = 60_000;

/** No login needed. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Roles allowed on this route. Routes without this decorator are open to staff roles only. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
/**
 * Any staff, driver or supplier login. Handlers must scope data themselves. Booking-app customers are not included:
 * they reach only the routes that name Role.CUSTOMER (src/modules/booking.ts).
 */
export const AnyUser = () => SetMetadata(ROLES_KEY, Object.values(Role).filter((r) => r !== Role.CUSTOMER));

/**
 * Callable only with a platform API key in the X-Api-Key header — never with a staff or driver login.
 * Handlers must scope every query by the client (CurrentClient).
 */
export const PlatformClient = () => SetMetadata(PLATFORM_KEY, true);

export const CurrentClient = createParamDecorator((_: unknown, ctx: ExecutionContext): ApiClientPrincipal => {
  return ctx.switchToHttp().getRequest<Request & { apiClient: ApiClientPrincipal }>().apiClient;
});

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
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    if (this.reflector.getAllAndOverride<boolean>(PLATFORM_KEY, targets)) return this.authenticateClient(context);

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

  private async authenticateClient(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { apiClient?: ApiClientPrincipal }>();
    const raw = req.headers['x-api-key'];
    const presented = typeof raw === 'string' ? raw.trim() : '';
    const invalid = () => new UnauthorizedException({ code: 'API_KEY_INVALID', message: 'A valid API key is required in the X-Api-Key header' });
    if (!presented || !looksLikeApiKey(presented)) throw invalid();

    const key = await this.prisma.apiKey.findUnique({
      where: { keyHash: hashApiKey(presented) },
      include: { client: { select: { id: true, customerId: true, active: true, customer: { select: { status: true } } } } },
    });
    // A suspended or erased customer's platform loses access along with everything else of that customer's.
    if (!key || key.revokedAt || !key.client.active || key.client.customer.status !== 'ACTIVE') throw invalid();

    if (this.config.rateLimit.enabled) {
      const { count, ttlSec } = await this.limiter.hit(`platform-key:${key.id}`, 60);
      if (count > this.config.rateLimit.platformPerKeyPerMin) {
        context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(ttlSec));
        throw new TooManyRequests(ttlSec);
      }
    }

    req.apiClient = { clientId: key.client.id, customerId: key.client.customerId, keyId: key.id };
    if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > KEY_TOUCH_INTERVAL_MS) {
      // Informational only; a failed write must not fail the request.
      this.prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
    }
    return true;
  }
}
