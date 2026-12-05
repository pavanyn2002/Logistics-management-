import { Prisma } from '@prisma/client';
import { shareOutPaise } from '../domain/money';
import { ENDED_TRIP_STATUSES } from '../domain/trip-state';

type Tx = Prisma.TransactionClient;

/** Advisory lock class for one route; every change to a route's stops, trips or hire runs under it. */
export const LOCK_ROUTE = 7201;

/** Takes the route's lock for the rest of the transaction (taking it again in the same transaction is allowed). */
export async function lockRoute(tx: Tx, routeId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_ROUTE}::int, hashtext(${routeId}))`;
}

/**
 * Keeps a route's fixed hire whole when an order leaves it (PRD RTS-6), as with a route-rate contract: the leaving
 * trip's hire is shared out over the trips not yet settled, each keeping what it had, so the supplier is still paid the
 * route's price. A hire only grows here, so it never falls below an advance paid on it. Settled trips never change. A
 * route paid trip by trip (no fixed hire) is left as it is. Call under the route's lock.
 */
export async function shareLeavingHire(tx: Tx, routeId: string, leavingPaise: number, actorId: string | null, why: string): Promise<void> {
  const route = await tx.route.findUnique({ where: { id: routeId }, select: { hirePricePaise: true, status: true, routeNo: true } });
  if (!route || route.status !== 'ASSIGNED' || route.hirePricePaise == null || leavingPaise <= 0) return;
  const open = await tx.trip.findMany({
    where: { routeId, status: { notIn: ENDED_TRIP_STATUSES }, settlement: { is: null } },
    select: { id: true, hirePricePaise: true },
    orderBy: { tripNo: 'asc' },
  });
  const hires = shareOutPaise(leavingPaise, open.map((t) => t.hirePricePaise));
  for (const [i, trip] of open.entries()) {
    // Guarded on the hire read, and on no settlement having been made meanwhile.
    const moved = await tx.trip.updateMany({
      where: { id: trip.id, hirePricePaise: trip.hirePricePaise, settlement: { is: null } },
      // The hire is now the route's, not a rule's: a later drop change keeps it, as it keeps a hire set by hand.
      data: { hirePricePaise: hires[i], earningRuleId: null },
    });
    if (moved.count !== 1) continue;
    // No amounts in the note: trip events reach the driver, who may not be the supplier.
    await tx.tripEvent.create({ data: { tripId: trip.id, type: 'NOTE', actorId, note: `Route ${route.routeNo}'s hire shared again (${why})` } });
  }
}
