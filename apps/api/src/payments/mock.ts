import { createHmac } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { randomToken, safeEqual } from '../common/crypto';
import {
  PaymentAdapter, PaymentConfig, PaymentCreated, PaymentError, PaymentEventKind, PaymentNotice, PaymentRequest, ProviderPaymentStatus, ProviderRefundState, RefundCreated,
} from './types';

interface MockPayment {
  reference: string;
  amountPaise: number;
  state: 'PENDING' | 'PAID' | 'FAILED';
  paymentId: string | null;
  method: string | null;
  expiresAt: Date | null;
  refunds: { providerRefundId: string; amountPaise: number; state: ProviderRefundState; reference: string }[];
}

interface MockConfig {
  /** Behaviour switches for tests. */
  refuseRefunds: boolean;
  /** The aggregator takes the refund request but answers that the refund failed. */
  failRefunds: boolean;
  unreachable: boolean;
}

const KINDS: readonly PaymentEventKind[] = ['PAYMENT_PAID', 'PAYMENT_FAILED', 'REFUND_PROCESSED', 'REFUND_FAILED'];

/**
 * A pretend aggregator for tests, demonstrations and staff training (task L16): keeps its payments in memory, sends
 * the customer to the booking app's test checkout page, and signs its webhooks with HMAC-SHA256 (hex) in
 * `X-Mock-Signature`. Refused in production.
 */
export class MockPayments implements PaymentAdapter {
  readonly code = 'mock';
  readonly name = 'Test payments';
  readonly testOnly = true;

  /** The aggregator's side, for tests and the test checkout page. */
  static readonly payments = new Map<string, MockPayment>();

  static sign(body: string, secret: string): string {
    return createHmac('sha256', secret).update(body).digest('hex');
  }

  /** The customer pays (or the payment fails) on the aggregator's page: returns the webhook body it would send. */
  static settle(providerOrderId: string, outcome: 'PAID' | 'FAILED', method = 'UPI'): Record<string, unknown> {
    const p = MockPayments.payments.get(providerOrderId);
    if (!p) throw new PaymentError(`No test payment ${providerOrderId}`, true);
    if (p.state !== 'PENDING') throw new PaymentError(`Test payment ${providerOrderId} is already ${p.state.toLowerCase()}`, true);
    if (p.expiresAt && p.expiresAt <= new Date()) throw new PaymentError(`Test payment ${providerOrderId} has expired`, true);
    p.state = outcome;
    p.method = method;
    p.paymentId = outcome === 'PAID' ? `mpay_${randomToken(8)}` : null;
    const kind: PaymentEventKind = outcome === 'PAID' ? 'PAYMENT_PAID' : 'PAYMENT_FAILED';
    return { events: [{ id: `mevt_${randomToken(8)}`, kind, orderId: providerOrderId, paymentId: p.paymentId, refundId: null, amountPaise: p.amountPaise, method, status: outcome.toLowerCase() }] };
  }

  /** The aggregator finishes a refund: returns the webhook body it would send. */
  static finishRefund(providerRefundId: string, outcome: 'PROCESSED' | 'FAILED'): Record<string, unknown> {
    for (const [orderId, p] of MockPayments.payments) {
      const r = p.refunds.find((x) => x.providerRefundId === providerRefundId);
      if (!r) continue;
      r.state = outcome;
      const kind: PaymentEventKind = outcome === 'PROCESSED' ? 'REFUND_PROCESSED' : 'REFUND_FAILED';
      return { events: [{ id: `mevt_${randomToken(8)}`, kind, orderId, paymentId: p.paymentId, refundId: r.providerRefundId, amountPaise: r.amountPaise, method: p.method, status: outcome.toLowerCase() }] };
    }
    throw new PaymentError(`No test refund ${providerRefundId}`, true);
  }

  checkConfig(config: PaymentConfig): PaymentConfig {
    for (const f of ['refuseRefunds', 'failRefunds', 'unreachable'] as const) {
      if (config[f] !== undefined && typeof config[f] !== 'boolean') throw new PaymentError(`${f} must be true or false`, true);
    }
    const unknown = Object.keys(config).find((k) => !['refuseRefunds', 'failRefunds', 'unreachable'].includes(k));
    if (unknown) throw new PaymentError(`Unknown setting "${unknown}"`, true);
    return { refuseRefunds: config.refuseRefunds === true, failRefunds: config.failRefunds === true, unreachable: config.unreachable === true };
  }

  private reach(config: PaymentConfig): MockConfig {
    const c = config as unknown as MockConfig;
    if (c.unreachable) throw new PaymentError('The test aggregator is set to be unreachable', false);
    return c;
  }

  async createPayment(request: PaymentRequest, config: PaymentConfig): Promise<PaymentCreated> {
    this.reach(config);
    const providerOrderId = `mord_${randomToken(10)}`;
    MockPayments.payments.set(providerOrderId, { reference: request.reference, amountPaise: request.amountPaise, state: 'PENDING', paymentId: null, method: null, expiresAt: request.expiresAt, refunds: [] });
    const back = encodeURIComponent(request.returnUrl);
    return { providerOrderId, checkout: { kind: 'REDIRECT', url: `/book/test-pay/${providerOrderId}?amount=${request.amountPaise}&back=${back}` } };
  }

  async fetchPayment(providerOrderId: string, config: PaymentConfig): Promise<ProviderPaymentStatus> {
    this.reach(config);
    const p = MockPayments.payments.get(providerOrderId);
    if (!p) throw new PaymentError(`The test aggregator has no payment ${providerOrderId}`, true);
    return { providerOrderId, state: p.state, providerPaymentId: p.paymentId, amountPaise: p.amountPaise, method: p.method, refunds: p.refunds.map((r) => ({ ...r })) };
  }

  async refund(providerPaymentId: string, amountPaise: number, reference: string, config: PaymentConfig): Promise<RefundCreated> {
    const c = this.reach(config);
    if (c.refuseRefunds) throw new PaymentError('The test aggregator refuses refunds', true);
    const p = [...MockPayments.payments.values()].find((x) => x.paymentId === providerPaymentId);
    if (!p || p.state !== 'PAID') throw new PaymentError(`The test aggregator has no paid payment ${providerPaymentId}`, true);
    // The reference is the idempotency key: the same refund sent again is the same refund.
    const same = p.refunds.find((r) => r.reference === reference);
    if (same) return { providerRefundId: same.providerRefundId, state: same.state };
    const refunded = p.refunds.filter((r) => r.state !== 'FAILED').reduce((s, r) => s + r.amountPaise, 0);
    if (refunded + amountPaise > p.amountPaise) throw new PaymentError('The refund is more than what is left of the payment', true);
    const providerRefundId = `mref_${randomToken(8)}`;
    const state: ProviderRefundState = c.failRefunds ? 'FAILED' : 'PENDING';
    p.refunds.push({ providerRefundId, amountPaise, state, reference });
    return { providerRefundId, state };
  }

  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders, secret: string): boolean {
    const sig = headers['x-mock-signature'];
    return typeof sig === 'string' && safeEqual(sig, MockPayments.sign(rawBody.toString('utf8'), secret));
  }

  parseWebhook(body: unknown): PaymentNotice[] {
    const events = (body as { events?: unknown } | null)?.events;
    if (!Array.isArray(events)) throw new PaymentError('The webhook has no events', false);
    return events.map((e: Record<string, unknown>) => {
      if (typeof e.id !== 'string' || typeof e.orderId !== 'string' || !KINDS.includes(e.kind as PaymentEventKind) || !Number.isInteger(e.amountPaise)) {
        throw new PaymentError('The webhook has an event it does not understand', false);
      }
      return {
        kind: e.kind as PaymentEventKind, dedupeKey: e.id, providerOrderId: e.orderId,
        providerPaymentId: typeof e.paymentId === 'string' ? e.paymentId : null, providerRefundId: typeof e.refundId === 'string' ? e.refundId : null,
        amountPaise: e.amountPaise as number, method: typeof e.method === 'string' ? e.method : null, rawStatus: String(e.status ?? e.kind),
      };
    });
  }
}
