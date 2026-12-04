/**
 * Rules for online payments (PRD PAY-2, PAY-3; task L16), as pure functions. Money is integer paise.
 */

export type LocalPaymentStatus = 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED';
export type LocalRefundStatus = 'PENDING' | 'PROCESSED' | 'FAILED';

/**
 * What a cancelled prepaid booking gives back: everything paid that was not refunded yet. A cancellation fee is not
 * kept from it: like a cash booking's, it is carried on the customer's account and settled on the next booking.
 */
export function refundDue(paidPaise: number, refundedPaise: number): number {
  return Math.max(0, paidPaise - refundedPaise);
}

/** Refunds that count against a payment: pending and processed ones (a failed refund gave nothing back). */
export function refundedSoFar(refunds: { amountPaise: number; status: LocalRefundStatus }[]): number {
  return refunds.filter((r) => r.status !== 'FAILED').reduce((sum, r) => sum + r.amountPaise, 0);
}

export type MismatchCode =
  /** The aggregator has the payment as paid; we never heard (a lost webhook). Fixed by applying it. */
  | 'PAID_NOT_RECORDED'
  /** We have it as paid; the aggregator does not. Needs a person. */
  | 'PAID_NOT_AT_PROVIDER'
  /** The amounts differ. Needs a person. */
  | 'AMOUNT_DIFFERS'
  /** A refund finished at the aggregator; we still have it pending. Fixed by applying it. */
  | 'REFUND_NOT_RECORDED'
  /** A refund we have is unknown to the aggregator, or its state contradicts ours. Needs a person. */
  | 'REFUND_DIFFERS';

export interface Mismatch {
  code: MismatchCode;
  /** Can be put right from the aggregator's answer, without a person. */
  fixable: boolean;
  detail: string;
}

interface LocalView {
  status: LocalPaymentStatus;
  amountPaise: number;
  refunds: { providerRefundId: string | null; amountPaise: number; status: LocalRefundStatus }[];
}

interface ProviderView {
  state: 'PENDING' | 'PAID' | 'FAILED';
  amountPaise: number;
  refunds: { providerRefundId: string; amountPaise: number; state: LocalRefundStatus }[];
}

/** Compares our record of one payment with the aggregator's (the daily reconciliation, PAY-2). */
export function compareWithProvider(local: LocalView, remote: ProviderView): Mismatch[] {
  const out: Mismatch[] = [];
  if (remote.amountPaise !== local.amountPaise) {
    out.push({ code: 'AMOUNT_DIFFERS', fixable: false, detail: `ours ${local.amountPaise}, theirs ${remote.amountPaise}` });
  }
  if (remote.state === 'PAID' && local.status !== 'PAID') {
    out.push({ code: 'PAID_NOT_RECORDED', fixable: remote.amountPaise === local.amountPaise, detail: `ours ${local.status}, theirs PAID` });
  }
  if (local.status === 'PAID' && remote.state !== 'PAID') {
    out.push({ code: 'PAID_NOT_AT_PROVIDER', fixable: false, detail: `ours PAID, theirs ${remote.state}` });
  }
  for (const r of local.refunds) {
    // Refused before it reached the aggregator: nothing to compare.
    if (r.status === 'FAILED' && !r.providerRefundId) continue;
    const theirs = remote.refunds.find((x) => x.providerRefundId === r.providerRefundId);
    if (!theirs || theirs.amountPaise !== r.amountPaise) {
      out.push({ code: 'REFUND_DIFFERS', fixable: false, detail: `refund ${r.providerRefundId ?? '(not sent)'} of ${r.amountPaise}: ${theirs ? `theirs ${theirs.amountPaise}` : 'unknown to them'}` });
    } else if (r.status === 'PENDING' && theirs.state !== 'PENDING') {
      out.push({ code: 'REFUND_NOT_RECORDED', fixable: true, detail: `refund ${r.providerRefundId}: ours PENDING, theirs ${theirs.state}` });
    } else if (r.status !== 'PENDING' && theirs.state !== r.status) {
      out.push({ code: 'REFUND_DIFFERS', fixable: false, detail: `refund ${r.providerRefundId}: ours ${r.status}, theirs ${theirs.state}` });
    }
  }
  // A refund made in the aggregator's own dashboard: the books do not know of it.
  for (const theirs of remote.refunds) {
    if (!local.refunds.some((r) => r.providerRefundId === theirs.providerRefundId)) {
      out.push({ code: 'REFUND_DIFFERS', fixable: false, detail: `refund ${theirs.providerRefundId} of ${theirs.amountPaise} was made outside the platform` });
    }
  }
  return out;
}
