import { Prisma } from '@prisma/client';
import { conflict } from '../common/errors';
import { settledOnBooking } from '../domain/booking-rules';
import { recordOrderEvent } from './webhooks';

type Tx = Prisma.TransactionClient;

/**
 * Closes an open order and withdraws everything still looking for a vehicle for it. Earlier cancellation fees or
 * credits the booking had settled go back on the account, for the next booking.
 */
export async function closeOpenOrder(tx: Tx, id: string, userId: string, refused = 'This booking changed meanwhile. Refresh and try again.') {
  const done = await tx.order.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CANCELLED', routeId: null } });
  if (done.count !== 1) throw conflict('NOT_CANCELLABLE', refused);
  // A cancelled order leaves the route it was planned on (an open order is on no assigned route: assigning gives it a trip).
  await tx.routeStop.deleteMany({ where: { orderId: id, route: { status: 'PLANNED' } } });
  const order = await tx.order.findUniqueOrThrow({ where: { id }, select: { customerId: true, fareLines: true } });
  const settled = settledOnBooking(order.fareLines);
  if (settled !== 0) {
    await tx.accountAdjustment.create({
      data: {
        partyId: order.customerId, kind: settled > 0 ? 'CANCELLATION_FEE' : 'CANCELLATION_CREDIT', amountPaise: Math.abs(settled), orderId: id, stage: 'RESTORED',
        note: 'Carried again: the booking it was settled on was cancelled', createdById: userId,
      },
    });
  }
  await tx.offer.updateMany({ where: { orderId: id, status: { in: ['SENT', 'ACCEPTED'] } }, data: { status: 'WITHDRAWN' } });
  await tx.driverOffer.updateMany({ where: { orderId: id, status: 'OFFERED' }, data: { status: 'WITHDRAWN', note: 'ORDER_CLOSED', respondedAt: new Date() } });
  await tx.dispatch.updateMany({ where: { orderId: id, status: { in: ['SEARCHING', 'OFFERED'] } }, data: { status: 'STOPPED', outcome: 'ORDER_CLOSED', endedAt: new Date() } });
  // Open online payment attempts expire: a payment that still arrives is refunded (task L16).
  await tx.payment.updateMany({ where: { orderId: id, status: 'CREATED' }, data: { status: 'EXPIRED' } });
  // The platform that booked it hears of it with the change (PRD CHN-4).
  await recordOrderEvent(tx, id, 'order.cancelled', {}, true);
}
