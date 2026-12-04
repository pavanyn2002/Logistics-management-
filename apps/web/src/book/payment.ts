/** Paying a booking online (task L16): what the booking page shows, and where the customer is sent to pay. */
import type { BookingOrder, BookingPayment, Checkout } from './types';

/** What the payment card says. Cash bookings have no card. */
export type PayState =
  | { kind: 'DUE'; payBy: string | null }
  | { kind: 'PAID'; amountPaise: number; method: string | null; paidAt: string | null }
  | { kind: 'NOT_PAID' }
  | { kind: 'NONE' };

export function payState(order: Pick<BookingOrder, 'paymentMode' | 'paymentStatus' | 'payBy' | 'status'>, payments: BookingPayment[]): PayState {
  if (order.paymentMode !== 'ONLINE') return { kind: 'NONE' };
  const paid = payments.find((p) => p.status === 'PAID');
  if (paid) return { kind: 'PAID', amountPaise: paid.amountPaise, method: paid.method, paidAt: paid.paidAt };
  // The order says paid before the payment list catches up (they are read separately).
  if (order.paymentStatus === 'PAID') return { kind: 'PAID', amountPaise: 0, method: null, paidAt: null };
  if (order.paymentStatus === 'AWAITING' && order.status === 'OPEN') return { kind: 'DUE', payBy: order.payBy };
  return { kind: 'NOT_PAID' };
}

/** Refunds across the booking's payments, oldest first. A failed refund stays listed: the operator is told and pays it by hand. */
export function refundsOf(payments: BookingPayment[]): BookingPayment['refunds'] {
  return payments.flatMap((p) => p.refunds).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * Where to send the customer to pay. Only the booking app's own pages or an https page are followed: the address comes
 * from the server, but a bad gateway configuration must not send customers to a plain-http or script address.
 * A SCRIPT checkout (an aggregator's on-page widget) is not supported by this app yet.
 */
export function checkoutTarget(checkout: Checkout | null | undefined, origin: string): string | null {
  if (!checkout || checkout.kind !== 'REDIRECT' || typeof checkout.url !== 'string') return null;
  try {
    const u = new URL(checkout.url, origin);
    const sameSite = u.origin === new URL(origin).origin;
    if (sameSite) return u.pathname.startsWith('/book/') ? u.toString() : null;
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Where the test checkout page goes back to: only the path of the address, if it is a booking app page, on this site.
 * The server builds the address from PUBLIC_BASE_URL, which may name another host in development; the path alone
 * can never leave the site.
 */
export function safeBack(back: string | null, origin: string): string {
  const fallback = '/book/bookings';
  if (!back) return fallback;
  try {
    const u = new URL(back, origin);
    return u.pathname.startsWith('/book/') ? `${u.pathname}${u.search}` : fallback;
  } catch {
    return fallback;
  }
}

/** Polls the payments while the booking waits for one: the aggregator tells the server a few seconds after the customer pays. */
export const PAYMENT_POLL_MS = 5_000;
