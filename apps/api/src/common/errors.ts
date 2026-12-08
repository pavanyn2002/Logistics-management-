import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';

/** A business-rule failure with a stable machine-readable code. */
export class DomainError extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: number = HttpStatus.UNPROCESSABLE_ENTITY,
    public readonly details?: unknown,
  ) {
    super({ code, message, details }, status);
  }
}

export const notFound = (what: string) => new DomainError('NOT_FOUND', `${what} not found`, HttpStatus.NOT_FOUND);
export const forbidden = (message = 'Not allowed') => new DomainError('FORBIDDEN', message, HttpStatus.FORBIDDEN);
export const conflict = (code: string, message: string) => new DomainError(code, message, HttpStatus.CONFLICT);

/** The status a database error is answered with by the filter below; any other code is a 500. */
const PRISMA_STATUS: Record<string, number> = { P2002: 409, P2025: 404, P2003: 422 };

/**
 * The HTTP status the filter below answers a thrown value with. The audit log records it, so a duplicate (409) or a
 * missing record (404) is not written down as a server failure.
 */
export function statusOf(exception: unknown): number {
  if (exception instanceof HttpException) return exception.getStatus();
  if (exception instanceof Prisma.PrismaClientKnownRequestError && PRISMA_STATUS[exception.code]) return PRISMA_STATUS[exception.code];
  const maybe = exception as { status?: number; statusCode?: number } | null | undefined;
  const st = maybe?.status ?? maybe?.statusCode;
  return typeof st === 'number' && st >= 400 && st < 500 ? st : 500;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        res.status(status).json({ code: 'HTTP_' + status, message: body });
      } else {
        const b = body as Record<string, unknown>;
        res.status(status).json({
          code: b.code ?? 'HTTP_' + status,
          message: Array.isArray(b.message) ? 'Validation failed' : (b.message ?? 'Error'),
          details: Array.isArray(b.message) ? b.message : b.details,
        });
      }
      return;
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        res.status(409).json({ code: 'DUPLICATE', message: 'A record with these details already exists', details: exception.meta?.target });
        return;
      }
      if (exception.code === 'P2025') {
        res.status(404).json({ code: 'NOT_FOUND', message: 'Record not found' });
        return;
      }
      if (exception.code === 'P2003') {
        res.status(422).json({ code: 'BAD_REFERENCE', message: 'A referenced record does not exist' });
        return;
      }
    }

    // Body-parser errors (malformed JSON, payload too large) carry a status.
    const maybe = exception as { status?: number; statusCode?: number; type?: string };
    const st = maybe?.status ?? maybe?.statusCode;
    if (typeof st === 'number' && st >= 400 && st < 500) {
      res.status(st).json({ code: 'BAD_REQUEST', message: maybe.type ?? 'Bad request' });
      return;
    }

    this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong' });
  }
}
