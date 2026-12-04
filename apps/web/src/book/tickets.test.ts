import { describe, expect, it } from 'vitest';
import { isClaim, needsOrder, ticketBody, type TicketForm } from './tickets';

const f = (over: Partial<TicketForm> = {}): TicketForm => ({ category: 'OTHER', orderId: '', subject: '', description: 'The driver was very late.', claimedRupees: '', ...over });

describe('help requests', () => {
  it('sends a general request without a booking', () => {
    expect(ticketBody(f())).toEqual({ body: { category: 'OTHER', description: 'The driver was very late.' }, errors: null });
  });

  it('needs the booking for anything about a trip, and a claim amount for damage or loss', () => {
    expect(ticketBody(f({ category: 'DELAY' })).errors).toEqual({ orderId: 'errBooking' });
    expect(ticketBody(f({ category: 'DAMAGE', orderId: 'o1' })).errors).toEqual({ claimedRupees: 'errClaim' });
    expect(ticketBody(f({ category: 'LOSS', orderId: 'o1', claimedRupees: '0' })).errors).toEqual({ claimedRupees: 'errClaim' });
    expect(ticketBody(f({ category: 'LOSS', orderId: 'o1', claimedRupees: '20000001' })).errors).toEqual({ claimedRupees: 'errClaim' });
    expect(ticketBody(f({ category: 'DAMAGE', orderId: 'o1', claimedRupees: '12,500', subject: ' Broken chair ' })).body).toEqual({
      category: 'DAMAGE', orderId: 'o1', description: 'The driver was very late.', subject: 'Broken chair', claimedRupees: 12500,
    });
  });

  it('sends no amount for a request that is not a claim', () => {
    expect(ticketBody(f({ category: 'FARE_DISPUTE', orderId: 'o1', claimedRupees: '500' })).body).not.toHaveProperty('claimedRupees');
  });

  it('asks for a real description', () => {
    expect(ticketBody(f({ description: '  abcdefghij ' })).errors).toBeNull();
    expect(ticketBody(f({ description: '  abcdefghi ' })).errors).toEqual({ description: 'errDescribe' });
    expect(ticketBody(f({ description: 'short' })).errors).toEqual({ description: 'errDescribe' });
    expect(ticketBody(f({ description: 'x'.repeat(3001) })).errors).toEqual({ description: 'errDescribe' });
    expect(isClaim('DAMAGE')).toBe(true);
    expect(isClaim('DELAY')).toBe(false);
    expect(needsOrder('OTHER')).toBe(false);
    expect(needsOrder('LOST_ITEM')).toBe(true);
  });
});
