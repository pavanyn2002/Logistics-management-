/** The console's side of online payments (task L16): gateways, refunds and reconciliations. */
import { carrierBody, type CarrierBody, type CarrierForm } from './console';
import { formatPaise, parseRupees } from './money';

type Result<B, K extends string> = { body: B; errors: null } | { body: null; errors: Partial<Record<K, string>> };

export interface GatewayRow {
  code: string;
  adapterName: string;
  configured: boolean;
  name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  hasWebhookSecret?: boolean;
  updatedAt?: string;
}

export type GatewayForm = Omit<CarrierForm, 'pan'>;
export type GatewayBody = Omit<CarrierBody, 'pan'>;

/** A gateway's settings: the same rules as a carrier's (masked credentials are typed again), without a PAN. */
export function gatewayBody(f: GatewayForm): Result<GatewayBody, keyof GatewayForm> {
  const r = carrierBody({ ...f, pan: '' });
  if (!r.body) return { body: null, errors: r.errors as Partial<Record<keyof GatewayForm, string>> };
  const { pan: _pan, ...body } = r.body;
  return { body, errors: null };
}

export interface StaffRefund {
  id: string;
  amountPaise: number;
  status: 'PENDING' | 'PROCESSED' | 'FAILED';
  providerRefundId: string | null;
  reason: string;
  error: string | null;
  createdAt: string;
  processedAt: string | null;
}

export interface StaffPayment {
  id: string;
  orderId: string;
  gateway: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  amountPaise: number;
  status: 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED';
  method: string | null;
  paidAt: string | null;
  createdAt: string;
  refunds: StaffRefund[];
  events?: { kind: string; source: string; rawStatus: string | null; amountPaise: number | null; receivedAt: string }[];
  order?: { orderNo: string; customer: { name: string } };
}

export interface Reconciliation {
  id: string;
  day: string;
  gateway: string;
  checked: number;
  fixed: number;
  mismatches: { paymentId?: string; orderNo?: string; code: string; fixable?: boolean; fixed?: boolean; detail?: string }[];
  error: string | null;
  createdById: string | null;
  createdAt: string;
}

/** What can still be refunded on a paid payment: the amount less refunds not failed (a failed one can be tried again). */
export function refundLeft(p: Pick<StaffPayment, 'status' | 'amountPaise' | 'refunds'>): number {
  if (p.status !== 'PAID') return 0;
  const refunded = p.refunds.filter((r) => r.status !== 'FAILED').reduce((sum, r) => sum + r.amountPaise, 0);
  return Math.max(0, p.amountPaise - refunded);
}

export interface RefundForm {
  amount: string;
  reason: string;
}

/** A staff refund: an amount up to what is left, and a reason the customer's record keeps. */
export function refundBody(f: RefundForm, leftPaise: number): Result<{ amountPaise: number; reason: string }, keyof RefundForm> {
  const errors: Partial<Record<keyof RefundForm, string>> = {};
  const paise = parseRupees(f.amount);
  if (paise == null || paise < 1) errors.amount = 'Enter an amount in rupees, e.g. 250 or 250.50';
  else if (paise > leftPaise) errors.amount = `At most ${formatPaise(leftPaise)} is left to refund`;
  const reason = f.reason.trim();
  if (reason.length < 3 || reason.length > 300) errors.reason = 'Say why, in 3 to 300 characters';
  if (Object.keys(errors).length) return { body: null, errors };
  return { body: { amountPaise: paise as number, reason }, errors: null };
}

/** The India day before today, as YYYY-MM-DD: the day the nightly check looks at, and the form's default. */
export function yesterdayInIndia(now = new Date()): string {
  const india = new Date(now.getTime() + 330 * 60_000 - 24 * 3_600_000);
  return india.toISOString().slice(0, 10);
}

/** A reconciliation mismatch in words. */
export const MISMATCH_TEXT: Record<string, string> = {
  AMOUNT_DIFFERS: 'The aggregator holds a different amount',
  PAID_NOT_RECORDED: 'Paid at the aggregator, not recorded here',
  PAID_NOT_AT_PROVIDER: 'Recorded as paid here, not paid at the aggregator',
  REFUND_NOT_RECORDED: 'Refunded at the aggregator, not recorded here',
  REFUND_DIFFERS: 'Refunds differ from the aggregator (one may have been made outside the platform)',
};
