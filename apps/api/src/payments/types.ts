import type { IncomingHttpHeaders } from 'node:http';

/**
 * Online payments through a licensed payment aggregator the operator chooses (PRD PAY-2, PAY-3; task L16). The
 * platform never holds the customer's money: it asks the aggregator for a payment, learns the outcome from the
 * aggregator's signed webhook (and from asking, in the daily reconciliation), and asks it for refunds.
 */

/** Adapter settings and credentials, as stored (encrypted) on the gateway account. */
export type PaymentConfig = Record<string, unknown>;

export interface PaymentRequest {
  /** Our reference for this payment attempt, given to the aggregator as its receipt or order reference. */
  reference: string;
  amountPaise: number;
  /** Shown on the aggregator's page. */
  description: string;
  customer: { name: string; phone: string | null; email: string | null };
  /** Where the aggregator sends the customer back to after paying. */
  returnUrl: string;
  /** When the booking stops waiting for this payment: the aggregator should refuse it after that, if it can. */
  expiresAt: Date | null;
}

/** How the customer pays: sent to a page of the aggregator's, or given what its checkout script needs. */
export type Checkout = { kind: 'REDIRECT'; url: string } | { kind: 'SCRIPT'; params: Record<string, string | number> };

export interface PaymentCreated {
  providerOrderId: string;
  checkout: Checkout;
}

export type ProviderPaymentState = 'PENDING' | 'PAID' | 'FAILED';
export type ProviderRefundState = 'PENDING' | 'PROCESSED' | 'FAILED';

/** One thing the aggregator reports, by webhook or when asked. */
export type PaymentEventKind = 'PAYMENT_PAID' | 'PAYMENT_FAILED' | 'REFUND_PROCESSED' | 'REFUND_FAILED';

export interface PaymentNotice {
  kind: PaymentEventKind;
  /** The same notice arriving again has the same key, so it is applied once. */
  dedupeKey: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  providerRefundId: string | null;
  amountPaise: number;
  /** UPI, card, netbanking, wallet, as the aggregator names it. */
  method: string | null;
  /** The aggregator's words, for the payment's history. */
  rawStatus: string;
}

/** What the aggregator says about one of our payments when asked (the daily reconciliation, PAY-2). */
export interface ProviderPaymentStatus {
  providerOrderId: string;
  state: ProviderPaymentState;
  providerPaymentId: string | null;
  amountPaise: number;
  method: string | null;
  /** `reference` is the one we gave the refund (our refund's id), when the aggregator keeps it. */
  refunds: { providerRefundId: string; amountPaise: number; state: ProviderRefundState; reference: string | null }[];
}

export interface RefundCreated {
  providerRefundId: string;
  state: ProviderRefundState;
}

/** Thrown by adapters. `refused` means the aggregator answered no; otherwise it could not be reached or understood. */
export class PaymentError extends Error {
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message);
  }
}

export interface PaymentAdapter {
  readonly code: string;
  readonly name: string;
  /** Test adapters are refused in production. */
  readonly testOnly: boolean;
  /** Checks and normalises the settings an admin enters; throws a refused PaymentError explaining what is wrong. */
  checkConfig(config: PaymentConfig): PaymentConfig;
  createPayment(request: PaymentRequest, config: PaymentConfig): Promise<PaymentCreated>;
  /** The aggregator's view of one payment and its refunds. */
  fetchPayment(providerOrderId: string, config: PaymentConfig): Promise<ProviderPaymentStatus>;
  /**
   * Asks for a refund. `reference` (our refund's id) must be sent as the aggregator's idempotency key or receipt: the
   * same refund can be sent again after a timeout, and must not be made twice.
   */
  refund(providerPaymentId: string, amountPaise: number, reference: string, config: PaymentConfig): Promise<RefundCreated>;
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): boolean;
  parseWebhook(body: unknown): PaymentNotice[];
}
