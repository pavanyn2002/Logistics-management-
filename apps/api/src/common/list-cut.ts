import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { Observable, tap } from 'rxjs';

/**
 * Lists that are read up to a fixed number of rows say so when rows were left out: the answer keeps its shape and
 * carries this header with the number of rows shown. A screen then says "showing the first 200" instead of looking
 * complete.
 */
export const LIST_CUT_HEADER = 'X-List-Cut';

const cuts = new WeakMap<object, number>();

/** Marks an answer as holding only the first `limit` rows of a longer list. */
export function markCut<T extends object>(body: T, limit: number): T {
  cuts.set(body, limit);
  return body;
}

/** The first `limit` of rows read with `take: limit + 1`, marked as cut when the extra row was there. */
export function capList<T>(rows: T[], limit: number): T[] {
  return rows.length > limit ? markCut(rows.slice(0, limit), limit) : rows;
}

/** The limit an answer was cut at, or null when it is whole. */
export const cutAt = (body: unknown): number | null => (typeof body === 'object' && body !== null ? (cuts.get(body) ?? null) : null);

/** Sets the header on the answers `capList` or `markCut` marked. */
@Injectable()
export class ListCutInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    return next.handle().pipe(
      tap((body) => {
        const limit = cutAt(body);
        const res = context.switchToHttp().getResponse<Response>();
        if (limit !== null && !res.headersSent) res.setHeader(LIST_CUT_HEADER, String(limit));
      }),
    );
  }
}
