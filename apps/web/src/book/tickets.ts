/** The help-desk form's rules (PRD CTL-6, SAF-6; task L10), checked again on the server. */
import type { BookKey } from './strings.en';

export const CATEGORIES = ['FARE_DISPUTE', 'DAMAGE', 'LOSS', 'DRIVER_CONDUCT', 'LOST_ITEM', 'DELAY', 'OTHER'] as const;
export type Category = (typeof CATEGORIES)[number];
const CLAIMS: Category[] = ['DAMAGE', 'LOSS'];
const MAX_CLAIM_RUPEES = 20_000_000;

/** Damage and loss are claims and carry an amount; every category but "other" names the booking. */
export const isClaim = (c: Category): boolean => CLAIMS.includes(c);
export const needsOrder = (c: Category): boolean => c !== 'OTHER';

export interface TicketForm {
  category: Category;
  orderId: string;
  subject: string;
  description: string;
  claimedRupees: string;
}

export interface TicketBody {
  category: Category;
  orderId?: string;
  subject?: string;
  description: string;
  claimedRupees?: number;
}

export function ticketBody(f: TicketForm): { body: TicketBody; errors: null } | { body: null; errors: Partial<Record<keyof TicketForm, BookKey>> } {
  const errors: Partial<Record<keyof TicketForm, BookKey>> = {};
  if (needsOrder(f.category) && !f.orderId) errors.orderId = 'errBooking';
  const description = f.description.trim();
  if (description.length < 10 || description.length > 3000) errors.description = 'errDescribe';
  let claimed: number | undefined;
  if (isClaim(f.category)) {
    const raw = f.claimedRupees.replace(/,/g, '').trim();
    claimed = /^\d+$/.test(raw) ? Number(raw) : undefined;
    if (!claimed || claimed > MAX_CLAIM_RUPEES) errors.claimedRupees = 'errClaim';
  }
  if (Object.keys(errors).length) return { body: null, errors };
  const body: TicketBody = { category: f.category, description };
  if (f.orderId) body.orderId = f.orderId;
  if (f.subject.trim()) body.subject = f.subject.trim().slice(0, 120);
  if (claimed) body.claimedRupees = claimed;
  return { body, errors: null };
}
