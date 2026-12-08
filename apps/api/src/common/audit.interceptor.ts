import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import type { ApiClientPrincipal, AuthUser } from './auth';
import { statusOf } from './errors';
import { PrismaService } from './prisma.service';

const SECRET_FIELDS = new Set(['password', 'newPassword', 'code', 'otp', 'refreshToken', 'accessToken', 'bankAccount', 'aadhaar', 'apiKey', 'key', 'secret', 'authToken', 'webhookSecret', 'token', 'clientSecret', 'p256dh', 'auth', 'endpoint', 'pushEndpoint', 'secretEnc']);

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_FIELDS.has(k) ? '[redacted]' : redact(v, depth + 1);
  }
  return out;
}

/** Records every state-changing request: who, what, from where, and the outcome. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser; apiClient?: ApiClientPrincipal }>();
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next.handle();
    // High-volume telemetry is not an auditable business action.
    if (req.path.endsWith('/locations')) return next.handle();
    // Carrier status callbacks are stored with their booking (CarrierEvent), and carry the carrier's rider details.
    // (Setting up the messaging provider called "webhook", PUT messaging/providers/webhook, is audited.)
    // Voice callbacks are kept as Call rows.
    if (/\/(carriers|messaging|voice)\/(?!providers\/)[a-z0-9-]+\/(webhook|connect)$/.test(req.path)) return next.handle();

    const write = (statusCode: number) => {
      this.prisma.auditLog
        .create({
          data: {
            actorId: req.user?.id ?? req.apiClient?.clientId ?? null,
            actorRole: req.user?.role ?? (req.apiClient ? 'API_CLIENT' : null),
            method: req.method,
            path: req.path.slice(0, 300),
            statusCode,
            ip: req.ip ?? null,
            data: redact(req.body) as object,
          },
        })
        .catch((err) => this.logger.error(`Failed to write audit log: ${err.message}`));
    };

    return next.handle().pipe(
      tap({
        next: () => write(context.switchToHttp().getResponse<Response>().statusCode),
        // The status the exception filter will answer with, not 500 for every error that is not an HttpException.
        error: (err) => write(statusOf(err)),
      }),
    );
  }
}
