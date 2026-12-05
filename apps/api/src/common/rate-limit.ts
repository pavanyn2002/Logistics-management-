import { CanActivate, ExecutionContext, HttpException, Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { AppConfig, CONFIG } from '../config';
import { normalisePhone } from './dto';
import { RedisService } from './redis.service';

export interface RateLimitSpec {
  /** Bucket name; part of the storage key. */
  name: string;
  limit: number;
  windowSec: number;
  /**
   * What to count against: the client IP (default), the logged-in user (falls back to IP when not logged in),
   * the value of a request body field such as the phone number, or of a path parameter such as a tracking link's token
   * (so receivers behind one mobile network's address are counted apart).
   */
  by?: 'ip' | 'user' | 'body' | 'param';
  field?: string;
  /** With by: 'body' — count per (field value, client address) pair instead of per field value alone. */
  perIp?: boolean;
}

const RATE_LIMIT_KEY = 'rateLimit';
const SKIP_KEY = 'skipRateLimit';

/** Extra limits for a route, applied on top of the global per-IP limit. */
export const RateLimit = (...specs: RateLimitSpec[]) => SetMetadata(RATE_LIMIT_KEY, specs);
export const SkipRateLimit = () => SetMetadata(SKIP_KEY, true);

export interface HitResult {
  count: number;
  ttlSec: number;
}

const LUA_HIT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local t = redis.call('TTL', KEYS[1])
if t < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]); t = tonumber(ARGV[1]) end
return {c, t}
`;

/** Fixed-window counter in Redis, with an in-process fallback so limits still apply if Redis is down. */
@Injectable()
export class RateLimiter {
  private readonly logger = new Logger('RateLimiter');
  private readonly local = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = 0;

  constructor(private readonly redis: RedisService) {}

  async hit(key: string, windowSec: number): Promise<HitResult> {
    try {
      const [count, ttl] = (await this.redis.client.eval(LUA_HIT, 1, `rl:${key}`, String(windowSec))) as [number, number];
      return { count, ttlSec: ttl };
    } catch (err) {
      this.logger.warn(`Redis unavailable for rate limiting, using local counters: ${(err as Error).message}`);
      return this.hitLocal(key, windowSec);
    }
  }

  async reset(key: string): Promise<void> {
    this.local.delete(key);
    try {
      await this.redis.client.del(`rl:${key}`);
    } catch {
      /* local already cleared */
    }
  }

  hitLocal(key: string, windowSec: number, now = Date.now()): HitResult {
    if (now - this.lastSweep > 60_000) {
      for (const [k, v] of this.local) if (v.resetAt <= now) this.local.delete(k);
      this.lastSweep = now;
    }
    let entry = this.local.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowSec * 1000 };
      this.local.set(key, entry);
    }
    entry.count += 1;
    return { count: entry.count, ttlSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
}

export class TooManyRequests extends HttpException {
  constructor(retryAfterSec: number) {
    super({ code: 'RATE_LIMITED', message: `Too many requests. Try again in ${retryAfterSec} seconds.` }, 429);
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.rateLimit.enabled) return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SKIP_KEY, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const ip = req.ip ?? 'unknown';

    // Mobile networks put thousands of phones behind one address, so a logged-in caller is counted
    // by who they are; only anonymous traffic is counted by address.
    // An API key is not trusted here (it is checked later, in AuthGuard), so key-bearing traffic is counted by
    // address; the per-key platform limit is applied after the key is verified.
    const userId = this.verifiedUserId(req);
    const caller = userId ? `u:${userId}` : `ip:${ip}`;

    const specs: RateLimitSpec[] = [
      { name: 'global', limit: this.config.rateLimit.globalPerMin, windowSec: 60, by: 'user' },
      ...(this.reflector.getAllAndOverride<RateLimitSpec[]>(RATE_LIMIT_KEY, targets) ?? []),
    ];

    for (const spec of specs) {
      let subject = spec.by === 'user' ? caller : `ip:${ip}`;
      if (spec.by === 'body') {
        const raw = (req.body as Record<string, unknown> | undefined)?.[spec.field ?? ''];
        if (typeof raw !== 'string' || !raw) continue; // validation will reject the request
        // A phone number counts as itself however it is written ("+91 98…", "098…"), or reformatting escapes the limit.
        const value = spec.field === 'phone' ? (normalisePhone(raw) ?? raw.trim().toLowerCase()) : raw.trim().toLowerCase();
        subject = spec.perIp ? `${value}|${ip}` : value;
      }
      if (spec.by === 'param') {
        const raw = (req.params as Record<string, string | undefined> | undefined)?.[spec.field ?? ''];
        if (!raw) continue;
        subject = `param:${raw.slice(0, 120)}`;
      }
      const { count, ttlSec } = await this.limiter.hit(`${spec.name}:${subject}`, spec.windowSec);
      if (spec.name === 'global') {
        res.setHeader('X-RateLimit-Limit', String(spec.limit));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, spec.limit - count)));
      }
      if (count > spec.limit) {
        res.setHeader('Retry-After', String(ttlSec));
        throw new TooManyRequests(ttlSec);
      }
    }
    return true;
  }

  private verifiedUserId(req: Request): string | null {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return null;
    try {
      const payload = jwt.verify(header.slice(7), this.config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
      return typeof payload.sub === 'string' ? payload.sub : null;
    } catch {
      return null;
    }
  }
}
