/**
 * Customer help desk rules (PRD CTL-6, SAF-6). Pure: the service reads the ticket and the settings, these decide.
 *
 * Consumer Protection (E-Commerce) Rules 2020, r.4(5): a complaint is acknowledged within 48 hours and redressed
 * within one month of receipt. These are the defaults of the help desk settings; an operator may change them (with a
 * second approver) when the law changes, within sane ranges (task L46).
 */

export const TICKET_CATEGORIES = ['FARE_DISPUTE', 'DAMAGE', 'LOSS', 'DRIVER_CONDUCT', 'LOST_ITEM', 'DELAY', 'OTHER'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

/** What customers raise, and what drivers raise with the dispute committee (GIG-2; Karnataka gig-worker Act 2025, s.22). */
export const CUSTOMER_TICKET_CATEGORIES: readonly string[] = TICKET_CATEGORIES;
export { DRIVER_GRIEVANCE_CATEGORIES as DRIVER_TICKET_CATEGORIES } from './gig';

/** Categories about one booking: the ticket must name it. */
export const ORDER_CATEGORIES: readonly TicketCategory[] = ['FARE_DISPUTE', 'DAMAGE', 'LOSS', 'DRIVER_CONDUCT', 'LOST_ITEM', 'DELAY'];
/** Categories that carry a money claim against the carrier's liability (SAF-6). */
export const CLAIM_CATEGORIES: readonly TicketCategory[] = ['DAMAGE', 'LOSS'];

// The acknowledgement and resolution periods are settings (`helpdesk`), defaulting to the rule's limits (48 hours,
// one month), so a change in the rule needs no code (task L46).
/** The largest amount a money column holds (₹2 crore); a cap above it is held at it. */
export const MAX_CAP_PAISE = 2_000_000_000;

export interface HelpdeskRules {
  ackHours: number;
  resolveDays: number;
  reopenDays: number;
  claimDays: number;
}

export function ticketClocks(receivedAt: Date, rules: Pick<HelpdeskRules, 'ackHours' | 'resolveDays'>): { ackDueAt: Date; resolveDueAt: Date } {
  return {
    ackDueAt: new Date(receivedAt.getTime() + rules.ackHours * 3_600_000),
    resolveDueAt: new Date(receivedAt.getTime() + rules.resolveDays * 86_400_000),
  };
}

export type TicketState = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'CLOSED';

/** Which clock a ticket has run past, if any: not acknowledged in time, or not resolved in time. */
export function overdueClock(t: { status: TicketState; ackDueAt: Date; resolveDueAt: Date }, now: Date): 'ACK' | 'RESOLVE' | null {
  if (t.status === 'RESOLVED' || t.status === 'CLOSED') return null;
  if (t.status === 'OPEN' && now > t.ackDueAt) return 'ACK';
  if (now > t.resolveDueAt) return 'RESOLVE';
  return null;
}

/** A resolved ticket the customer is not satisfied with can be reopened for a while; the resolve clock keeps running. */
export function canReopen(resolvedAt: Date | null, now: Date, reopenDays: number): boolean {
  return !!resolvedAt && now.getTime() - resolvedAt.getTime() <= reopenDays * 86_400_000;
}

/**
 * What the carrier answers for on a claim (BKG-12): the cap fixed on the order at booking, or for an order without one
 * (console orders, older bookings) the freight multiple of its price.
 */
export function claimCap(order: { liabilityCapPaise: number | null; pricePaise: number }, freightMultiple: number): number {
  return Math.min(order.liabilityCapPaise ?? order.pricePaise * freightMultiple, MAX_CAP_PAISE);
}

/** Why a claim decision is refused, or null. Above the cap needs an admin's explicit choice. */
export function claimDecisionProblem(d: { claimedPaise: number; approvedPaise: number; capPaise: number; aboveCap: boolean }): string | null {
  if (d.approvedPaise < 0) return 'The approved amount cannot be negative';
  if (d.approvedPaise > d.claimedPaise) return 'The approved amount cannot be more than was claimed';
  if (d.approvedPaise > d.capPaise && !d.aboveCap) return 'The approved amount is above the liability cap';
  return null;
}

export type ClaimOutcome = 'APPROVED' | 'PART_APPROVED' | 'REJECTED';
export function claimOutcome(claimedPaise: number, approvedPaise: number): ClaimOutcome {
  if (approvedPaise === 0) return 'REJECTED';
  return approvedPaise >= claimedPaise ? 'APPROVED' : 'PART_APPROVED';
}

/** A damage or loss claim is made within this many days of delivery or return; goods never delivered keep it open. */
export function claimWindowOpen(from: Date, now: Date, claimDays: number): boolean {
  return now.getTime() - from.getTime() <= claimDays * 86_400_000;
}
