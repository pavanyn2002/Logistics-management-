import { MAX_PAISE, formatPaise, parseRupees } from './money';
import type { Role } from './types';

/**
 * The staff side of the help desk (PRD CTL-6, SAF-6; task L11): which actions a ticket offers and the bodies the
 * forms send. The API stays the judge; these only keep the screen honest and the messages early.
 */

export const CUSTOMER_CATEGORIES = ['FARE_DISPUTE', 'DAMAGE', 'LOSS', 'DRIVER_CONDUCT', 'LOST_ITEM', 'DELAY', 'OTHER'] as const;
export const DRIVER_CATEGORIES = ['PAYMENT', 'DEACTIVATION', 'ALLOCATION', 'CONDUCT', 'SAFETY', 'OTHER'] as const;
/** Categories about one booking: the ticket must name it (same list as the API's ORDER_CATEGORIES). */
export const ORDER_CATEGORIES: readonly string[] = ['FARE_DISPUTE', 'DAMAGE', 'LOSS', 'DRIVER_CONDUCT', 'LOST_ITEM', 'DELAY'];
export const CLAIM_CATEGORIES: readonly string[] = ['DAMAGE', 'LOSS'];
export const TICKET_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CLOSED'] as const;
export const PAY_MODES = ['BANK', 'UPI', 'CASH'] as const;
/** ₹2 crore, the API's ceiling on a claimed amount. */
export const MAX_CLAIM_RUPEES = 20_000_000;

export const CATEGORY_TEXT: Record<string, string> = {
  FARE_DISPUTE: 'Fare dispute',
  DAMAGE: 'Damaged goods',
  LOSS: 'Lost goods',
  DRIVER_CONDUCT: "Driver's behaviour",
  LOST_ITEM: 'Item left in the vehicle',
  DELAY: 'Delay',
  OTHER: 'Other',
  PAYMENT: 'Payment or deduction',
  DEACTIVATION: 'Deactivation',
  ALLOCATION: 'Trip allocation',
  CONDUCT: "A customer's or staff member's behaviour",
  SAFETY: 'Safety',
};

export const STATUS_TEXT: Record<string, string> = { OPEN: 'Open', ACKNOWLEDGED: 'Acknowledged', RESOLVED: 'Resolved', CLOSED: 'Closed' };
export const CLAIM_TEXT: Record<string, string> = {
  SUBMITTED: 'Waiting for a decision',
  APPROVED: 'Approved in full',
  PART_APPROVED: 'Approved in part',
  REJECTED: 'Rejected',
  SETTLED: 'Paid',
};

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type ClaimStatus = 'SUBMITTED' | 'APPROVED' | 'PART_APPROVED' | 'REJECTED' | 'SETTLED';

export interface StaffTicketRow {
  id: string;
  ticketNo: string;
  category: string;
  channel: 'APP' | 'PHONE' | 'EMAIL';
  subject: string;
  status: TicketStatus;
  customer: { id: string; name: string };
  order: { id: string; orderNo: string; status: string } | null;
  ackDueAt: string;
  resolveDueAt: string;
  assignedToId: string | null;
  overdue: 'ACK' | 'RESOLVE' | null;
  claimStatus: ClaimStatus | null;
  createdAt: string;
  forDriver: boolean;
}

export interface StaffClaim {
  status: ClaimStatus;
  claimedPaise: number;
  capPaise: number;
  declaredValueRupees: number;
  carrierRisk: boolean;
  approvedPaise: number | null;
  decisionNote: string | null;
  decidedAt: string | null;
  settledAt: string | null;
  paidMode: string | null;
  recoveredPaise?: number;
  paidReference?: string | null;
  /** The staff login that decided the claim; someone else pays it. */
  decidedById?: string | null;
}

export interface StaffTicket {
  id: string;
  ticketNo: string;
  category: string;
  channel: 'APP' | 'PHONE' | 'EMAIL';
  subject: string;
  status: TicketStatus;
  order: { id: string; orderNo: string; status: string } | null;
  ackDueAt: string;
  resolveDueAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
  closedAt: string | null;
  createdAt: string;
  overdue: 'ACK' | 'RESOLVE' | null;
  claim: StaffClaim | null;
  forDriver: boolean;
  partyId: string;
  assignedToId: string | null;
  reopenedCount: number;
  messages: { id: string; side: string; body: string; fileIds: string[]; at: string; internal: boolean; authorId: string }[];
}

const DESK: readonly Role[] = ['ADMIN', 'OPS', 'FINANCE'];
const CLAIM_DECIDERS: readonly Role[] = ['ADMIN', 'FINANCE'];

export interface TicketActions {
  acknowledge: boolean;
  reply: boolean;
  take: boolean;
  resolve: boolean;
  /** Why resolving is not offered yet, when that is the only thing in the way. */
  resolveBlocked: string | null;
  decide: boolean;
  settle: boolean;
  /** Why paying is not offered to this person, when that is the only thing in the way. */
  settleBlocked: string | null;
}

/** What the signed-in staff member can do with a ticket now; mirrors the API's checks in `helpdesk.ts`. */
export function ticketActions(t: Pick<StaffTicket, 'status' | 'assignedToId'> & { claim: Pick<StaffClaim, 'status' | 'decidedById'> | null }, role: Role, userId: string): TicketActions {
  const desk = DESK.includes(role);
  const live = t.status === 'OPEN' || t.status === 'ACKNOWLEDGED';
  const undecided = t.claim?.status === 'SUBMITTED';
  const decider = CLAIM_DECIDERS.includes(role);
  const payable = decider && (t.claim?.status === 'APPROVED' || t.claim?.status === 'PART_APPROVED');
  // The API refuses the approver's own payment (maker-checker), so it is not offered to them.
  const ownDecision = !!t.claim?.decidedById && t.claim.decidedById === userId;
  return {
    acknowledge: desk && t.status === 'OPEN',
    reply: desk && t.status !== 'CLOSED',
    take: desk && t.status !== 'CLOSED' && t.assignedToId !== userId,
    resolve: desk && live && !undecided,
    resolveBlocked: desk && live && undecided ? 'Decide the claim before resolving the ticket.' : null,
    decide: decider && undecided,
    settle: payable && !ownDecision,
    settleBlocked: payable && ownDecision ? 'You approved this claim, so someone else must pay it.' : null,
  };
}

export const overdueText = (o: 'ACK' | 'RESOLVE' | null): string | null =>
  o === 'ACK' ? 'Not acknowledged in time' : o === 'RESOLVE' ? 'Not resolved in time' : null;

type Result<B, K extends string> = { body: B; errors: null } | { body: null; errors: Partial<Record<K, string>> };

export interface ReplyForm {
  body: string;
  internal: boolean;
}

export function replyBody(f: ReplyForm): Result<{ body: string; internal?: true }, 'body'> {
  const body = f.body.trim();
  if (!body) return { body: null, errors: { body: 'Write the reply' } };
  if (body.length > 3000) return { body: null, errors: { body: 'Keep it to 3000 characters' } };
  return { body: { body, ...(f.internal ? { internal: true as const } : {}) }, errors: null };
}

export interface DecideForm {
  approvedRupees: string;
  note: string;
  aboveCap: boolean;
}

/** A claim decision: nothing above what was claimed, and above the liability cap only by an admin who says so. */
export function decideBody(f: DecideForm, claim: Pick<StaffClaim, 'claimedPaise' | 'capPaise'>, role: Role): Result<{ approvedPaise: number; note: string; aboveCap?: true }, keyof DecideForm> {
  const errors: Partial<Record<keyof DecideForm, string>> = {};
  const paise = f.approvedRupees.trim() === '' ? null : parseRupees(f.approvedRupees);
  if (paise == null) errors.approvedRupees = 'Enter the amount approved in rupees; 0 rejects the claim';
  else if (paise > MAX_PAISE) errors.approvedRupees = `Cannot exceed ${formatPaise(MAX_PAISE)}`;
  else if (paise > claim.claimedPaise) errors.approvedRupees = `Cannot be more than was claimed (${formatPaise(claim.claimedPaise)})`;
  else if (paise > claim.capPaise) {
    if (role !== 'ADMIN') errors.approvedRupees = `Above the liability cap of ${formatPaise(claim.capPaise)}; only an admin can approve more`;
    else if (!f.aboveCap) errors.aboveCap = `Above the liability cap of ${formatPaise(claim.capPaise)}: tick to approve it anyway`;
  }
  const note = f.note.trim();
  if (note.length < 5) errors.note = 'Write the reason the customer will see (at least 5 characters)';
  else if (note.length > 2000) errors.note = 'Keep it to 2000 characters';
  if (Object.keys(errors).length || paise == null) return { body: null, errors };
  const above = paise > claim.capPaise && f.aboveCap && role === 'ADMIN';
  return { body: { approvedPaise: paise, note, ...(above ? { aboveCap: true as const } : {}) }, errors: null };
}

export interface SettleForm {
  mode: (typeof PAY_MODES)[number];
  reference: string;
  recoverRupees: string;
}

/** Paying an approved claim; part may be taken back from the trip's supplier, never more than is paid. */
export function settleBody(f: SettleForm, approvedPaise: number): Result<{ mode: SettleForm['mode']; reference?: string; recoverPaise?: number }, keyof SettleForm> {
  const errors: Partial<Record<keyof SettleForm, string>> = {};
  if (!(PAY_MODES as readonly string[]).includes(f.mode)) errors.mode = 'Choose how it is paid';
  const reference = f.reference.trim();
  if (reference.length > 100) errors.reference = 'Keep the reference to 100 characters';
  let recover: number | null = 0;
  if (f.recoverRupees.trim()) {
    recover = parseRupees(f.recoverRupees);
    if (recover == null) errors.recoverRupees = 'Enter an amount in rupees, or leave it empty';
    else if (recover > approvedPaise) errors.recoverRupees = `Cannot take back more than the claim pays (${formatPaise(approvedPaise)})`;
  }
  if (Object.keys(errors).length) return { body: null, errors };
  return { body: { mode: f.mode, ...(reference ? { reference } : {}), ...(recover ? { recoverPaise: recover } : {}) }, errors: null };
}

export interface StaffTicketForm {
  customerId: string;
  channel: 'PHONE' | 'EMAIL';
  category: string;
  orderId: string;
  subject: string;
  description: string;
  claimedRupees: string;
}

type StaffTicketBody = {
  customerId: string;
  channel: 'PHONE' | 'EMAIL';
  category: string;
  orderId?: string;
  subject?: string;
  description: string;
  claimedRupees?: number;
};

/** A complaint taken on the phone or by email for a customer; the same rules as the booking app's form. */
export function staffTicketBody(f: StaffTicketForm): Result<StaffTicketBody, keyof StaffTicketForm> {
  const errors: Partial<Record<keyof StaffTicketForm, string>> = {};
  if (!f.customerId) errors.customerId = 'Choose the customer';
  if (!(CUSTOMER_CATEGORIES as readonly string[]).includes(f.category)) errors.category = 'Choose what it is about';
  if (ORDER_CATEGORIES.includes(f.category) && !f.orderId) errors.orderId = 'Choose the booking this is about';
  const description = f.description.trim();
  if (description.length < 10) errors.description = 'Describe it in at least 10 characters';
  else if (description.length > 3000) errors.description = 'Keep it to 3000 characters';
  const subject = f.subject.trim();
  if (subject.length > 120) errors.subject = 'Keep the subject to 120 characters';
  const isClaim = CLAIM_CATEGORIES.includes(f.category);
  let claimed: number | undefined;
  if (isClaim) {
    const raw = f.claimedRupees.trim().replace(/,/g, '');
    claimed = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(claimed) || claimed < 1 || claimed > MAX_CLAIM_RUPEES) errors.claimedRupees = 'Enter the amount claimed in whole rupees';
  }
  if (Object.keys(errors).length) return { body: null, errors };
  return {
    body: {
      customerId: f.customerId,
      channel: f.channel,
      category: f.category,
      ...(f.orderId ? { orderId: f.orderId } : {}),
      ...(subject ? { subject } : {}),
      description,
      ...(isClaim ? { claimedRupees: claimed } : {}),
    },
    errors: null,
  };
}
