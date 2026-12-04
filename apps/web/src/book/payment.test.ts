import { describe, expect, it } from 'vitest';
import { checkoutTarget, payState, refundsOf, safeBack } from './payment';
import type { BookingPayment } from './types';

const ORIGIN = 'https://move.example.in';
const pay = (over: Partial<BookingPayment> = {}): BookingPayment => ({
  id: 'p1', status: 'CREATED', amountPaise: 76700, method: null, paidAt: null, checkout: null, refunds: [], ...over,
});
const online = { paymentMode: 'ONLINE' as const, paymentStatus: 'AWAITING' as const, payBy: '2026-12-10T10:15:00.000Z', status: 'OPEN' as const };

describe('payState', () => {
  it('shows nothing for a cash booking', () => {
    expect(payState({ ...online, paymentMode: 'CASH', paymentStatus: 'NOT_DUE', payBy: null }, [])).toEqual({ kind: 'NONE' });
  });

  it('asks for the payment while the booking is open and waiting, with the time it must be paid by', () => {
    expect(payState(online, [pay({ status: 'FAILED' })])).toEqual({ kind: 'DUE', payBy: '2026-12-10T10:15:00.000Z' });
  });

  it('shows the paid attempt, even before the order is read again', () => {
    const paid = pay({ id: 'p2', status: 'PAID', method: 'UPI', paidAt: '2026-12-10T10:05:00.000Z' });
    expect(payState(online, [pay({ status: 'FAILED' }), paid])).toEqual({ kind: 'PAID', amountPaise: 76700, method: 'UPI', paidAt: '2026-12-10T10:05:00.000Z' });
    expect(payState({ ...online, paymentStatus: 'PAID' }, [])).toMatchObject({ kind: 'PAID' });
  });

  it('says not paid once the booking was cancelled unpaid', () => {
    expect(payState({ ...online, status: 'CANCELLED' }, [pay({ status: 'EXPIRED' })])).toEqual({ kind: 'NOT_PAID' });
  });
});

describe('refundsOf', () => {
  it('lists every refund of every payment, oldest first, failed ones included', () => {
    const r = (createdAt: string, status: 'PENDING' | 'PROCESSED' | 'FAILED') => ({ amountPaise: 100, status, createdAt, processedAt: null });
    const list = refundsOf([pay({ refunds: [r('2026-12-10T12:00:00Z', 'FAILED')] }), pay({ refunds: [r('2026-12-10T11:00:00Z', 'PROCESSED')] })]);
    expect(list.map((x) => x.status)).toEqual(['PROCESSED', 'FAILED']);
  });
});

describe('checkoutTarget', () => {
  it("follows the booking app's own test checkout and an https aggregator page", () => {
    expect(checkoutTarget({ kind: 'REDIRECT', url: '/book/test-pay/mord_abc?amount=1&back=x' }, ORIGIN)).toBe(`${ORIGIN}/book/test-pay/mord_abc?amount=1&back=x`);
    expect(checkoutTarget({ kind: 'REDIRECT', url: 'https://pay.aggregator.in/c/123' }, ORIGIN)).toBe('https://pay.aggregator.in/c/123');
  });

  it('refuses plain http, script addresses, other pages of this site and an on-page widget', () => {
    expect(checkoutTarget({ kind: 'REDIRECT', url: 'http://pay.aggregator.in/c/123' }, ORIGIN)).toBeNull();
    expect(checkoutTarget({ kind: 'REDIRECT', url: 'javascript:alert(1)' }, ORIGIN)).toBeNull();
    expect(checkoutTarget({ kind: 'REDIRECT', url: '/api/v1/settings' }, ORIGIN)).toBeNull();
    expect(checkoutTarget({ kind: 'SCRIPT', key: 'k' }, ORIGIN)).toBeNull();
    expect(checkoutTarget(null, ORIGIN)).toBeNull();
  });
});

describe('safeBack', () => {
  it('goes back to a page of the booking app, keeping only its path so it never leaves this site', () => {
    expect(safeBack(`${ORIGIN}/book/bookings/o1`, ORIGIN)).toBe('/book/bookings/o1');
    expect(safeBack('http://localhost:5173/book/bookings/o1', ORIGIN)).toBe('/book/bookings/o1');
    expect(safeBack('/book/bookings/o1?paid=1', ORIGIN)).toBe('/book/bookings/o1?paid=1');
    expect(safeBack('https://evil.example/book/bookings/o1', ORIGIN)).toBe('/book/bookings/o1');
    expect(safeBack('//evil.example/book/x', ORIGIN)).toBe('/book/x');
    expect(safeBack(`${ORIGIN}/staff`, ORIGIN)).toBe('/book/bookings');
    expect(safeBack('javascript:alert(1)', ORIGIN)).toBe('/book/bookings');
    expect(safeBack(null, ORIGIN)).toBe('/book/bookings');
  });
});
