import { MAX_ACK_HOURS, MAX_RESOLVE_DAYS, canReopen, claimCap, claimDecisionProblem, claimOutcome, claimWindowOpen, overdueClock, ticketClocks } from './helpdesk';

/** Help desk rules (PRD CTL-6, SAF-6; task L23). */
describe('help desk rules', () => {
  const at = new Date('2026-12-04T10:00:00Z');
  const hours = (h: number) => new Date(at.getTime() + h * 3_600_000);

  it('sets the clocks from receipt, never beyond the legal limits', () => {
    expect(ticketClocks(at, { ackHours: 48, resolveDays: 30 })).toEqual({ ackDueAt: hours(48), resolveDueAt: hours(30 * 24) });
    expect(ticketClocks(at, { ackHours: 4, resolveDays: 7 })).toEqual({ ackDueAt: hours(4), resolveDueAt: hours(7 * 24) });
    expect(ticketClocks(at, { ackHours: 100, resolveDays: 90 })).toEqual({ ackDueAt: hours(MAX_ACK_HOURS), resolveDueAt: hours(MAX_RESOLVE_DAYS * 24) });
  });

  it('says which clock has run out', () => {
    const t = { ackDueAt: hours(48), resolveDueAt: hours(720) };
    expect(overdueClock({ ...t, status: 'OPEN' }, hours(47))).toBeNull();
    expect(overdueClock({ ...t, status: 'OPEN' }, hours(48))).toBeNull();
    expect(overdueClock({ ...t, status: 'OPEN' }, hours(49))).toBe('ACK');
    expect(overdueClock({ ...t, status: 'ACKNOWLEDGED' }, hours(49))).toBeNull();
    expect(overdueClock({ ...t, status: 'ACKNOWLEDGED' }, hours(721))).toBe('RESOLVE');
    expect(overdueClock({ ...t, status: 'OPEN' }, hours(721))).toBe('ACK');
    expect(overdueClock({ ...t, status: 'RESOLVED' }, hours(800))).toBeNull();
    expect(overdueClock({ ...t, status: 'CLOSED' }, hours(800))).toBeNull();
  });

  it('allows reopening for a while after resolving', () => {
    expect(canReopen(null, at, 14)).toBe(false);
    expect(canReopen(hours(-24 * 14), at, 14)).toBe(true);
    expect(canReopen(hours(-24 * 14 - 1), at, 14)).toBe(false);
  });

  it('takes the cap fixed at booking, or the freight multiple for an order without one', () => {
    expect(claimCap({ liabilityCapPaise: 100_000_00, pricePaise: 400_00 }, 10)).toBe(100_000_00);
    expect(claimCap({ liabilityCapPaise: null, pricePaise: 400_00 }, 10)).toBe(4_000_00);
    expect(claimCap({ liabilityCapPaise: null, pricePaise: 1_000_000_000 }, 10)).toBe(2_000_000_000);
  });

  it('refuses a decision above the claim, or above the cap unless chosen', () => {
    const base = { claimedPaise: 10_000_00, capPaise: 4_000_00, aboveCap: false };
    expect(claimDecisionProblem({ ...base, approvedPaise: 4_000_00 })).toBeNull();
    expect(claimDecisionProblem({ ...base, approvedPaise: 0 })).toBeNull();
    expect(claimDecisionProblem({ ...base, approvedPaise: 4_000_01 })).toMatch(/cap/);
    expect(claimDecisionProblem({ ...base, approvedPaise: 6_000_00, aboveCap: true })).toBeNull();
    expect(claimDecisionProblem({ ...base, approvedPaise: 10_000_01, aboveCap: true })).toMatch(/claimed/);
    expect(claimDecisionProblem({ ...base, approvedPaise: -1 })).toMatch(/negative/);
  });

  it('names the outcome', () => {
    expect(claimOutcome(1000, 0)).toBe('REJECTED');
    expect(claimOutcome(1000, 400)).toBe('PART_APPROVED');
    expect(claimOutcome(1000, 1000)).toBe('APPROVED');
  });

  it('keeps the claim window open for the set days after delivery', () => {
    expect(claimWindowOpen(hours(-24 * 30), at, 30)).toBe(true);
    expect(claimWindowOpen(hours(-24 * 30 - 1), at, 30)).toBe(false);
  });
});
