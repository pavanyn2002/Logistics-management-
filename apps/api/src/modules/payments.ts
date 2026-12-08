import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { rupeesText } from '../domain/money';
import { Cron, Interval } from '@nestjs/schedule';
import { Payment, PaymentGateway, Prisma, Refund, Role } from '@prisma/client';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { decryptField, encryptField } from '../common/crypto';
import { PageQuery, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { keepStoredCredentials, maskCredentials } from '../common/mask';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { compareWithProvider, refundDue, refundedSoFar } from '../domain/payments';
import { invoiceTaxFor } from '../domain/tax';
import { MockPayments } from '../payments/mock';
import { PaymentAdapter, PaymentConfig, PaymentError, PaymentNotice, ProviderPaymentStatus } from '../payments/types';
import { closeOpenOrder } from './order-close';
import { FinanceService } from './finance';
import { SettingsService } from './settings';

type Tx = Prisma.TransactionClient;
type Source = 'WEBHOOK' | 'RECONCILE';

/** The adapters this build carries (task L16). A licensed aggregator's adapter is added here when its account exists. */
export const PAYMENT_ADAPTERS: PaymentAdapter[] = [new MockPayments()];

const IST_OFFSET_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;
const EXPIRE_EVERY_MS = 60_000;
/** A payment attempt is reused for the same amount while it is this fresh; after that the customer gets a new one. */
const REUSE_ATTEMPT_MS = 10 * 60_000;
/** A refund recorded this long ago and still not taken by the aggregator is sent again (same reference). */
const RESEND_REFUND_AFTER_MS = 2 * 60_000;
/** After this, an unconfirmed refund is no longer sent again: finance is asked to check the aggregator. */
const RESEND_REFUND_FOR_MS = DAY_MS;
/** Payments still open are asked about for this long after they were started, whatever day is reconciled. */
const RECHECK_OPEN_PAYMENTS_MS = 3 * DAY_MS;
const CODE = /^[a-z0-9-]{2,30}$/;

class ConfigureGatewayDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsBoolean() enabled: boolean;
  @IsObject() config: Record<string, unknown>;
  /** The secret the aggregator signs its webhooks with; left out, the stored one is kept. */
  @IsOptional() @IsString() @Length(8, 200) webhookSecret?: string;
}
class RefundDto {
  @IsInt() @Min(1) @Max(2_000_000_000) amountPaise: number;
  @IsString() @Length(3, 300) reason: string;
}
class ReconcileDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) day: string;
}
class PaymentListQuery extends PageQuery {
  @IsOptional() @IsIn(['CREATED', 'PAID', 'FAILED', 'EXPIRED']) status?: Payment['status'];
  @IsOptional() @IsIn(['PENDING', 'FAILED']) refunds?: 'PENDING' | 'FAILED';
}
class TestCheckoutDto {
  @IsIn(['PAID', 'FAILED']) outcome: 'PAID' | 'FAILED';
}

/** A notice that cannot be applied yet: the transaction is rolled back and the aggregator asked to send it again. */
class RetryLater extends Error {}

/** The India day a moment falls on, as YYYY-MM-DD. */
export const indiaDay = (at: Date): string => new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const dayRange = (day: string) => {
  const start = new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);
  return { gte: start, lt: new Date(start.getTime() + DAY_MS) };
};

/**
 * Online payments through the payment aggregator the operator chooses (PRD PAY-2, PAY-3; task L16). An online booking
 * waits for its payment before a vehicle is looked for; the aggregator's signed webhook says it was paid, and a nightly
 * reconciliation asks about each day's payments in case a webhook was lost. A cancelled prepaid booking is refunded in
 * full through the aggregator; the platform never holds the money.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly adapters = new Map(PAYMENT_ADAPTERS.map((a) => [a.code, a]));
  private expiring = false;
  private resending = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly finance: FinanceService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------- gateways ----------

  private adapter(code: string): PaymentAdapter {
    const a = this.adapters.get(code);
    if (!a || (a.testOnly && this.config.env === 'production')) throw notFound('Payment gateway');
    return a;
  }

  private configOf(gw: PaymentGateway): PaymentConfig {
    return JSON.parse(decryptField(gw.configEnc, this.config.dataKey)) as PaymentConfig;
  }

  private view(gw: PaymentGateway) {
    return { code: gw.code, name: gw.name, enabled: gw.enabled, config: maskCredentials(this.configOf(gw)), hasWebhookSecret: !!gw.webhookSecretEnc, updatedAt: gw.updatedAt };
  }

  async listGateways() {
    const rows = await this.prisma.paymentGateway.findMany();
    return [...this.adapters.values()]
      .filter((a) => !(a.testOnly && this.config.env === 'production'))
      .map((a) => {
        const gw = rows.find((r) => r.code === a.code);
        return { code: a.code, adapterName: a.name, configured: !!gw, ...(gw ? this.view(gw) : {}) };
      });
  }

  /** Stores a gateway's settings. Switching one on switches the others off: a booking is paid through one aggregator. */
  async configure(code: string, dto: ConfigureGatewayDto) {
    const adapter = this.adapter(code);
    const current = await this.prisma.paymentGateway.findUnique({ where: { code } });
    const kept = keepStoredCredentials(current ? this.configOf(current) : {}, dto.config);
    if ('maskedKey' in kept) throw new DomainError('MASKED_VALUE', `Type the real value of "${kept.maskedKey}": a masked value cannot be saved`, 400);
    let config: PaymentConfig;
    try {
      config = adapter.checkConfig(kept.config);
    } catch (err) {
      if (err instanceof PaymentError) throw new DomainError('BAD_GATEWAY_CONFIG', err.message, 400);
      throw err;
    }
    if (dto.enabled && this.needsPublicUrl(adapter)) {
      throw new DomainError('PUBLIC_URL_REQUIRED', 'Set PUBLIC_BASE_URL (the address customers open this site at) on the server first: the checkout sends the customer back to their booking there', 400);
    }
    if (dto.enabled && !dto.webhookSecret && !current?.webhookSecretEnc) {
      throw new DomainError('WEBHOOK_SECRET_REQUIRED', 'Set the webhook secret: without it no payment can be confirmed', 400);
    }
    const configEnc = encryptField(JSON.stringify(config), this.config.dataKey);
    const webhookSecretEnc = dto.webhookSecret ? encryptField(dto.webhookSecret, this.config.dataKey) : current?.webhookSecretEnc ?? null;
    const name = dto.name ?? current?.name ?? adapter.name;
    const saved = await this.prisma.$transaction(async (tx) => {
      if (dto.enabled) await tx.paymentGateway.updateMany({ where: { code: { not: code }, enabled: true }, data: { enabled: false } });
      return tx.paymentGateway.upsert({ where: { code }, create: { code, name, enabled: dto.enabled, configEnc, webhookSecretEnc }, update: { name, enabled: dto.enabled, configEnc, webhookSecretEnc } });
    });
    return this.view(saved);
  }

  /**
   * A real aggregator sends the customer back to an absolute address; without PUBLIC_BASE_URL there is none to give
   * it. The test aggregator's checkout is a page of this site, so a path is enough for it.
   */
  private needsPublicUrl(adapter: { testOnly?: boolean }): boolean {
    return !adapter.testOnly && !this.config.publicBaseUrl;
  }

  /** The switched-on gateway, or null. */
  private async active() {
    const gw = await this.prisma.paymentGateway.findFirst({ where: { enabled: true } });
    const adapter = gw ? this.adapters.get(gw.code) : undefined;
    if (!gw || !adapter || (adapter.testOnly && this.config.env === 'production') || this.needsPublicUrl(adapter)) return null;
    return { gw, adapter, config: this.configOf(gw) };
  }

  /** Whether the booking app may offer paying online now. */
  async onlineAvailable(): Promise<boolean> {
    const { payments } = await this.settings.get();
    return payments.onlineBooking && !!(await this.active());
  }

  // ---------- paying ----------

  /** What an online booking costs the customer: the invoice as it would be raised now, tax included. */
  private async amountDue(orderId: string): Promise<number> {
    const settings = await this.settings.get();
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { customer: { select: { gstMode: true, stateCode: true, gstin: true } } } });
    return invoiceTaxFor(settings, order.customer, order.taxMode, order.pricePaise, order.pickupState).totalPaise;
  }

  /**
   * Starts (or returns) the customer's payment for an online booking. A fresh attempt for the same amount is given
   * back rather than opening another, so a double tap does not make two payments.
   */
  async pay(orderId: string, customerPartyId: string, userId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, customerId: customerPartyId }, include: { customer: { select: { name: true, phone: true, email: true } } } });
    if (!order) throw notFound('Order');
    if (order.paymentMode !== 'ONLINE') throw conflict('NOT_ONLINE', 'This booking is paid in cash to the driver');
    if (order.paymentStatus === 'PAID') throw conflict('ALREADY_PAID', 'This booking is paid');
    if (order.paymentStatus !== 'AWAITING' || order.status !== 'OPEN' || (order.payBy && order.payBy <= new Date())) throw conflict('PAYMENT_CLOSED', 'This booking was cancelled because it was not paid in time; book again');
    const live = await this.active();
    if (!live) throw conflict('ONLINE_PAYMENT_OFF', 'Paying online is not available just now; book again and pay the driver in cash');
    const amountPaise = await this.amountDue(orderId);
    const recent = await this.prisma.payment.findFirst({
      where: { orderId, gateway: live.gw.code, status: 'CREATED', amountPaise, createdAt: { gt: new Date(Date.now() - REUSE_ATTEMPT_MS) } },
      orderBy: { createdAt: 'desc' },
    });
    if (recent) return this.customerView(recent);
    let created;
    try {
      created = await live.adapter.createPayment(
        {
          reference: order.orderNo, amountPaise, description: `Booking ${order.orderNo}`,
          customer: { name: order.customer.name, phone: order.customer.phone, email: order.customer.email },
          returnUrl: `${this.config.publicBaseUrl}/book/bookings/${order.id}`,
          expiresAt: order.payBy,
        },
        live.config,
      );
    } catch (err) {
      if (err instanceof PaymentError) throw new DomainError('PAYMENT_UNAVAILABLE', 'The payment service did not answer; try again in a minute', 502);
      throw err;
    }
    const payment = await this.prisma.payment.create({
      data: { orderId, gateway: live.gw.code, providerOrderId: created.providerOrderId, amountPaise, checkout: created.checkout as unknown as Prisma.InputJsonValue, createdById: userId },
    });
    return this.customerView(payment);
  }

  private customerView(p: Payment & { refunds?: Refund[] }) {
    return {
      id: p.id, status: p.status, amountPaise: p.amountPaise, method: p.method, paidAt: p.paidAt,
      checkout: p.status === 'CREATED' ? p.checkout : null,
      refunds: (p.refunds ?? []).map((r) => ({ amountPaise: r.amountPaise, status: r.status, createdAt: r.createdAt, processedAt: r.processedAt })),
    };
  }

  /** The customer's payments for one booking, newest first. */
  async forCustomer(orderId: string, customerPartyId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, customerId: customerPartyId }, select: { id: true } });
    if (!order) throw notFound('Order');
    const rows = await this.prisma.payment.findMany({ where: { orderId }, include: { refunds: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'desc' } });
    return rows.map((p) => this.customerView(p));
  }

  // ---------- what the aggregator tells us ----------

  /** The aggregator's webhook: checked against its secret, stored once per event, and applied. */
  async webhook(code: string, rawBody: Buffer | undefined, headers: Request['headers'], body: unknown) {
    const gw = await this.prisma.paymentGateway.findUnique({ where: { code } });
    const adapter = this.adapters.get(code);
    // Unknown and unsigned answer alike, so the endpoint does not say which gateways are set up. A gateway switched off
    // still reports on its own payments and refunds: switching off only stops new payments through it.
    const bad = () => new DomainError('BAD_SIGNATURE', 'The webhook signature does not match', 401);
    if (!gw || !gw.webhookSecretEnc || !rawBody || !adapter || (adapter.testOnly && this.config.env === 'production')) throw bad();
    if (!adapter.verifyWebhook(rawBody, headers, decryptField(gw.webhookSecretEnc, this.config.dataKey))) throw bad();
    let notices: PaymentNotice[];
    try {
      notices = adapter.parseWebhook(body);
    } catch (err) {
      if (err instanceof PaymentError) throw new DomainError('BAD_EVENT', err.message, 400);
      throw err;
    }
    let applied = 0;
    try {
      for (const n of notices) if (await this.apply(code, n, 'WEBHOOK')) applied++;
    } catch (err) {
      if (err instanceof RetryLater) throw new DomainError('TRY_AGAIN', err.message, 503);
      throw err;
    }
    return { received: notices.length, applied };
  }

  /** Stores one notice once and applies it. Returns whether it was new. */
  private async apply(gateway: string, n: PaymentNotice, source: Source): Promise<boolean> {
    const refundsDue: string[] = [];
    const isNew = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { gateway_providerOrderId: { gateway, providerOrderId: n.providerOrderId } } });
      const stored = await tx.paymentEvent.createMany({
        data: [{ gateway, dedupeKey: n.dedupeKey, kind: n.kind, source, rawStatus: n.rawStatus.slice(0, 200), amountPaise: n.amountPaise, paymentId: payment?.id ?? null }],
        skipDuplicates: true,
      });
      // A payment we did not start (made outside this platform) is acknowledged, or the aggregator retries it.
      if (!stored.count || !payment) return stored.count > 0;
      if (n.kind === 'PAYMENT_PAID') await this.paid(tx, payment, n, refundsDue);
      else if (n.kind === 'PAYMENT_FAILED') await tx.payment.updateMany({ where: { id: payment.id, status: 'CREATED' }, data: { status: 'FAILED' } });
      else await this.refundFinished(tx, payment, n);
      return true;
    });
    await this.sendRefunds(refundsDue);
    return isNew;
  }

  private async paid(tx: Tx, payment: Payment, n: PaymentNotice, refundsDue: string[]) {
    if (payment.status === 'PAID') return;
    await lockOrder(tx, payment.orderId);
    if (n.amountPaise !== payment.amountPaise) {
      await this.alert(tx, 'PAYMENT_AMOUNT_MISMATCH', payment.orderId, payment.id, `The aggregator reported ${rupeesText(n.amountPaise)} paid against a payment of ${rupeesText(payment.amountPaise)}; check it in the aggregator's dashboard.`);
      return;
    }
    // Two notices of the same payment (a webhook and a reconciliation, or two events for one payment) can both get
    // here: under the order's lock, only the first marks it paid and posts it.
    const marked = await tx.payment.updateMany({ where: { id: payment.id, status: { not: 'PAID' } }, data: { status: 'PAID', paidAt: new Date(), providerPaymentId: n.providerPaymentId, method: n.method } });
    if (!marked.count) return;
    const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
    await this.finance.post(tx, null, `Paid online for ${order.orderNo}`, [
      { account: 'PAYMENT_GATEWAY', debit: payment.amountPaise },
      { account: 'CUSTOMER_RECEIVABLE', partyId: order.customerId, credit: payment.amountPaise },
    ]);
    if (order.status === 'OPEN' && order.paymentStatus === 'AWAITING') {
      await tx.order.update({ where: { id: order.id }, data: { paymentStatus: 'PAID', payBy: null } });
      return;
    }
    // Paid after the booking was cancelled (not paid in time), or paid twice: it goes back. Recorded here, with the
    // payment, so a crash before it is sent loses nothing: the resend job sends it.
    const refund = await this.recordRefund(tx, payment.id, null, order.status === 'CANCELLED' ? 'Paid after the booking was cancelled' : 'Paid twice for one booking', null);
    if (refund) refundsDue.push(refund.id);
  }

  private async refundFinished(tx: Tx, payment: Payment, n: PaymentNotice) {
    if (!n.providerRefundId) return;
    const refund = await tx.refund.findUnique({ where: { providerRefundId: n.providerRefundId } });
    if (!refund) {
      // The aggregator can send the refund's webhook before we have saved the id it gave the refund: it is asked to
      // send it again (the event is not stored), unless no refund of ours is waiting for an id.
      const unsent = await tx.refund.count({ where: { paymentId: payment.id, status: 'PENDING', providerRefundId: null } });
      if (unsent) throw new RetryLater('A refund of this payment is still being recorded; send this again');
      return;
    }
    if (refund.paymentId !== payment.id || refund.status !== 'PENDING') return;
    if (n.kind === 'REFUND_FAILED') {
      await this.refundFailed(tx, refund, payment.orderId, 'The aggregator could not complete the refund');
      return;
    }
    await this.refundProcessed(tx, refund, payment);
  }

  private async refundProcessed(tx: Tx, refund: Refund, payment: Payment) {
    const done = await tx.refund.updateMany({ where: { id: refund.id, status: 'PENDING' }, data: { status: 'PROCESSED', processedAt: new Date() } });
    if (!done.count) return;
    const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: { orderNo: true, customerId: true } });
    await this.finance.post(tx, null, `Refund for ${order.orderNo}`, [
      { account: 'CUSTOMER_RECEIVABLE', partyId: order.customerId, debit: refund.amountPaise },
      { account: 'PAYMENT_GATEWAY', credit: refund.amountPaise },
    ]);
  }

  private async alert(tx: Tx, type: string, orderId: string, key: string, message: string) {
    await tx.alert.createMany({ data: [{ type, severity: 'HIGH', subjectType: 'ORDER', subjectId: orderId, message, dedupeKey: `${type}:${key}` }], skipDuplicates: true });
  }

  // ---------- refunds (PAY-3) ----------

  /**
   * Refunds part or all of a paid payment (all that is left when `amountPaise` is null). The refund is recorded first,
   * under a lock, so two refunds cannot together exceed the payment; then it is sent to the aggregator.
   */
  async refund(paymentId: string, amountPaise: number | null, reason: string, userId: string | null) {
    const recorded = await this.prisma.$transaction((tx) => this.recordRefund(tx, paymentId, amountPaise, reason, userId));
    if (!recorded) return null;
    await this.sendRefund(recorded.id);
    return this.prisma.refund.findUniqueOrThrow({ where: { id: recorded.id } });
  }

  /** Records a refund (PENDING, not yet sent) under a lock on its payment; null when nothing is left to refund. */
  private async recordRefund(tx: Tx, paymentId: string, amountPaise: number | null, reason: string, userId: string | null) {
    await tx.$executeRaw`SELECT 1 FROM "Payment" WHERE "id" = ${paymentId} FOR UPDATE`;
    const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { refunds: true } });
    if (!payment) throw notFound('Payment');
    if (payment.status !== 'PAID' || !payment.providerPaymentId) throw conflict('NOT_PAID', 'Only a paid payment can be refunded');
    const left = refundDue(payment.amountPaise, refundedSoFar(payment.refunds));
    const amount = amountPaise ?? left;
    if (amount <= 0) return null;
    if (amount > left) throw new DomainError('REFUND_TOO_LARGE', `At most ${rupeesText(left)} is left to refund on this payment`, 422, { leftPaise: left });
    return tx.refund.create({ data: { paymentId, amountPaise: amount, reason, createdById: userId ?? 'system' } });
  }

  /** Sends recorded refunds to the aggregator, one after another. */
  async sendRefunds(ids: string[]) {
    for (const id of ids) await this.sendRefund(id);
  }

  /**
   * Sends a recorded refund to the aggregator, with the refund's id as its reference, so sending it again cannot refund
   * twice. Only a refusal fails it (the money can then be refunded again). An aggregator that cannot be reached, or an
   * answer we could not save, leaves it PENDING: it may have gone through, so it is sent again later with the same
   * reference, and reconciliation matches it by that reference.
   */
  private async sendRefund(refundId: string) {
    const refund = await this.prisma.refund.findUnique({ where: { id: refundId }, include: { payment: true } });
    if (!refund || refund.status !== 'PENDING' || refund.providerRefundId) return;
    const { payment } = refund;
    try {
      const gw = await this.prisma.paymentGateway.findUniqueOrThrow({ where: { code: payment.gateway } });
      const made = await this.adapter(payment.gateway).refund(payment.providerPaymentId!, refund.amountPaise, refund.id, this.configOf(gw));
      await this.prisma.$transaction(async (tx) => {
        const saved = await tx.refund.updateMany({ where: { id: refund.id, status: 'PENDING', providerRefundId: null }, data: { providerRefundId: made.providerRefundId, error: null } });
        if (!saved.count) return;
        const now = await tx.refund.findUniqueOrThrow({ where: { id: refund.id } });
        if (made.state === 'PROCESSED') await this.refundProcessed(tx, now, payment);
        if (made.state === 'FAILED') await this.refundFailed(tx, now, payment.orderId, 'The aggregator refused the refund');
      });
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      this.logger.warn(`Refund ${refund.id} not made: ${message}`);
      if (err instanceof PaymentError && err.refused) {
        await this.prisma.$transaction((tx) => this.refundFailed(tx, refund, payment.orderId, message));
      } else {
        await this.prisma.refund.updateMany({ where: { id: refund.id, status: 'PENDING' }, data: { error: `Not confirmed yet, will be sent again: ${message}`.slice(0, 300) } });
      }
    }
  }

  private async refundFailed(tx: Tx, refund: Refund, orderId: string, reason: string) {
    const done = await tx.refund.updateMany({ where: { id: refund.id, status: 'PENDING' }, data: { status: 'FAILED', error: reason.slice(0, 300) } });
    if (!done.count) return;
    await this.alert(tx, 'REFUND_FAILED', orderId, refund.id, `A refund of ${rupeesText(refund.amountPaise)} could not be made (${reason.slice(0, 120)}); refund it again from the order.`);
  }

  /**
   * Sends again the refunds recorded but not taken by the aggregator (a crash before sending, an unreachable
   * aggregator). One left unconfirmed for a day is not sent again: finance is asked to check the aggregator.
   */
  async resendRefunds(now = new Date()) {
    const due = await this.prisma.refund.findMany({
      where: { status: 'PENDING', providerRefundId: null, createdAt: { lte: new Date(now.getTime() - RESEND_REFUND_AFTER_MS), gt: new Date(now.getTime() - RESEND_REFUND_FOR_MS) } },
      select: { id: true }, orderBy: { createdAt: 'asc' }, take: 50,
    });
    await this.sendRefunds(due.map((r) => r.id));
    const stale = await this.prisma.refund.findMany({ where: { status: 'PENDING', providerRefundId: null, createdAt: { lte: new Date(now.getTime() - RESEND_REFUND_FOR_MS) } }, include: { payment: { select: { orderId: true } } }, take: 50 });
    for (const r of stale) {
      await this.alert(this.prisma, 'REFUND_UNCONFIRMED', r.payment.orderId, r.id, `A refund of ${rupeesText(r.amountPaise)} was never confirmed by the aggregator; check it in the aggregator's dashboard before refunding again.`);
    }
    return due.length;
  }

  /**
   * A cancelled prepaid booking: everything paid and not yet refunded goes back (the fee is carried like a cash one).
   * Called inside the cancellation's transaction, so the refunds are recorded with it; send them after it commits.
   */
  async recordCancelledRefunds(tx: Tx, orderId: string, userId: string | null): Promise<string[]> {
    const paid = await tx.payment.findMany({ where: { orderId, status: 'PAID' }, select: { id: true } });
    const ids: string[] = [];
    for (const p of paid) {
      const r = await this.recordRefund(tx, p.id, null, 'Booking cancelled', userId);
      if (r) ids.push(r.id);
    }
    return ids;
  }

  // ---------- unpaid bookings ----------

  /** Cancels online bookings not paid in time; their open payment attempts expire. */
  async expireUnpaid(now = new Date()) {
    const due = await this.prisma.order.findMany({ where: { paymentMode: 'ONLINE', paymentStatus: 'AWAITING', status: 'OPEN', payBy: { lte: now } }, select: { id: true, createdById: true }, take: 100 });
    for (const o of due) {
      await this.prisma.$transaction(async (tx) => {
        await lockOrder(tx, o.id);
        const still = await tx.order.findFirst({ where: { id: o.id, paymentStatus: 'AWAITING', status: 'OPEN' } });
        if (!still) return;
        await closeOpenOrder(tx, o.id, o.createdById);
      });
    }
    return due.length;
  }

  @Interval(EXPIRE_EVERY_MS)
  async expireTick() {
    if (process.env.NODE_ENV === 'test' || this.expiring) return;
    this.expiring = true;
    try {
      await this.expireUnpaid();
    } catch (err) {
      this.logger.error(`Expiring unpaid bookings failed: ${(err as Error).message}`);
    } finally {
      this.expiring = false;
    }
  }

  @Interval(EXPIRE_EVERY_MS)
  async resendTick() {
    if (process.env.NODE_ENV === 'test' || this.resending) return;
    this.resending = true;
    try {
      await this.resendRefunds();
    } catch (err) {
      this.logger.error(`Sending refunds again failed: ${(err as Error).message}`);
    } finally {
      this.resending = false;
    }
  }

  // ---------- daily reconciliation (PAY-2) ----------

  /**
   * Asks the aggregator about every payment started on an India day, and every refund made on it. What a lost webhook
   * missed (a payment paid, a refund finished) is applied; anything else is recorded for a person to look at.
   */
  async reconcile(day: string, userId: string | null) {
    const range = dayRange(day);
    // The day's payments and refunds, every refund still pending (card refunds take days), and payments still open
    // from the days before (a customer can pay late).
    const payments = await this.prisma.payment.findMany({
      where: {
        OR: [
          { createdAt: range }, { refunds: { some: { createdAt: range } } }, { refunds: { some: { status: 'PENDING' } } },
          { status: 'CREATED', createdAt: { gte: new Date(range.gte.getTime() - RECHECK_OPEN_PAYMENTS_MS), lt: range.lt } },
        ],
      },
      include: { refunds: true, order: { select: { orderNo: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const mismatches: object[] = [];
    const unreachable: string[] = [];
    let fixed = 0;
    for (const p of payments) {
      const result = await this.reconcileOne(p);
      if (result.error) unreachable.push(`${p.order.orderNo}: ${result.error}`);
      fixed += result.fixed;
      mismatches.push(...result.found.map((m) => ({ paymentId: p.id, orderNo: p.order.orderNo, ...m })));
    }
    const gateways = [...new Set(payments.map((p) => p.gateway))].join(',') || ((await this.active())?.gw.code ?? '');
    return this.prisma.paymentReconciliation.create({
      data: {
        day, gateway: gateways, checked: payments.length, fixed, mismatches: mismatches as Prisma.InputJsonValue,
        error: unreachable.length ? unreachable.join('; ').slice(0, 2000) : null, createdById: userId,
      },
    });
  }

  private async reconcileOne(p: Payment & { refunds: Refund[] }) {
    const gw = await this.prisma.paymentGateway.findUnique({ where: { code: p.gateway } });
    const adapter = this.adapters.get(p.gateway);
    if (!gw || !adapter) return { found: [], fixed: 0, error: 'its gateway is no longer set up' };
    let remote;
    try {
      remote = await adapter.fetchPayment(p.providerOrderId, this.configOf(gw));
    } catch (err) {
      return { found: [], fixed: 0, error: err instanceof Error ? err.message : String(err) };
    }
    await this.matchUnsentRefunds(p, remote.refunds);
    const found = compareWithProvider(p, remote).map((m) => ({ ...m, fixed: false }));
    let fixed = 0;
    for (const m of found) {
      if (!m.fixable) continue;
      if (m.code === 'PAID_NOT_RECORDED') {
        await this.apply(p.gateway, {
          kind: 'PAYMENT_PAID', dedupeKey: `reconcile:${p.providerOrderId}:paid`, providerOrderId: p.providerOrderId, providerPaymentId: remote.providerPaymentId,
          providerRefundId: null, amountPaise: remote.amountPaise, method: remote.method, rawStatus: 'paid (found in reconciliation)',
        }, 'RECONCILE');
      } else {
        for (const r of remote.refunds.filter((x) => p.refunds.some((l) => l.providerRefundId === x.providerRefundId && l.status === 'PENDING' && x.state !== 'PENDING'))) {
          await this.apply(p.gateway, {
            kind: r.state === 'PROCESSED' ? 'REFUND_PROCESSED' : 'REFUND_FAILED', dedupeKey: `reconcile:${r.providerRefundId}:${r.state}`, providerOrderId: p.providerOrderId,
            providerPaymentId: remote.providerPaymentId, providerRefundId: r.providerRefundId, amountPaise: r.amountPaise, method: remote.method, rawStatus: `${r.state.toLowerCase()} (found in reconciliation)`,
          }, 'RECONCILE');
        }
      }
      m.fixed = true;
      fixed++;
    }
    return { found, fixed, error: null };
  }

  /**
   * A refund we sent whose answer was lost has no aggregator id here: found at the aggregator by its reference (our
   * refund's id), it gets that id, so the comparison and the fixes see it.
   */
  private async matchUnsentRefunds(p: Payment & { refunds: Refund[] }, remote: ProviderPaymentStatus['refunds']) {
    for (const local of p.refunds) {
      if (local.status !== 'PENDING' || local.providerRefundId) continue;
      const theirs = remote.find((r) => r.reference === local.id);
      if (!theirs) continue;
      const saved = await this.prisma.refund.updateMany({ where: { id: local.id, providerRefundId: null }, data: { providerRefundId: theirs.providerRefundId, error: null } });
      if (saved.count) local.providerRefundId = theirs.providerRefundId;
    }
  }

  /** Every night, the India day before. */
  @Cron('30 4 * * *', { timeZone: 'Asia/Kolkata' })
  async nightlyReconcile() {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.reconcile(indiaDay(new Date(Date.now() - DAY_MS)), null);
    } catch (err) {
      this.logger.error(`Payment reconciliation failed: ${(err as Error).message}`);
    }
  }

  // ---------- staff views ----------

  async forOrder(orderId: string) {
    return this.prisma.payment.findMany({
      where: { orderId },
      include: { refunds: { orderBy: { createdAt: 'asc' } }, events: { orderBy: { receivedAt: 'asc' }, select: { kind: true, source: true, rawStatus: true, amountPaise: true, receivedAt: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async list(q: PaymentListQuery) {
    const where: Prisma.PaymentWhereInput = { ...(q.status ? { status: q.status } : {}), ...(q.refunds ? { refunds: { some: { status: q.refunds } } } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({ where, include: { refunds: true, order: { select: { orderNo: true, customer: { select: { name: true } } } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.payment.count({ where }),
    ]);
    return { items, total };
  }

  async reconciliations() {
    return this.prisma.paymentReconciliation.findMany({ orderBy: { createdAt: 'desc' }, take: 60 });
  }

  /** The test aggregator's checkout page: the customer pays or fails, and its webhook arrives. Never in production. */
  async testCheckout(providerOrderId: string, outcome: 'PAID' | 'FAILED') {
    const gw = await this.prisma.paymentGateway.findUnique({ where: { code: 'mock' } });
    if (this.config.env === 'production' || !gw?.enabled) throw notFound('Test payment');
    let body;
    try {
      body = MockPayments.settle(providerOrderId, outcome);
    } catch (err) {
      if (err instanceof PaymentError) throw new DomainError('TEST_PAYMENT', err.message, 409);
      throw err;
    }
    for (const n of this.adapter('mock').parseWebhook(body)) await this.apply('mock', n, 'WEBHOOK');
    return { outcome };
  }
}

@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('payment-gateways')
  @Roles(Role.ADMIN, Role.FINANCE)
  gateways() {
    return this.payments.listGateways();
  }

  @Put('payment-gateways/:code')
  @Roles(Role.ADMIN)
  configure(@Param('code') code: string, @Body() dto: ConfigureGatewayDto) {
    if (!CODE.test(code)) throw notFound('Payment gateway');
    return this.payments.configure(code, dto);
  }

  @Get('payments')
  @Roles(Role.ADMIN, Role.FINANCE, Role.OPS)
  list(@Query() q: PaymentListQuery) {
    return this.payments.list(q);
  }

  @Get('orders/:id/payments')
  @Roles(Role.ADMIN, Role.FINANCE, Role.OPS)
  forOrder(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.forOrder(id);
  }

  @Post('payments/:id/refunds')
  @Roles(Role.ADMIN, Role.FINANCE)
  @RateLimit({ name: 'payment-refund', limit: 30, windowSec: 60, by: 'user' })
  refund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto, @CurrentUser() user: AuthUser) {
    return this.payments.refund(id, dto.amountPaise, dto.reason, user.id);
  }

  @Get('payment-reconciliations')
  @Roles(Role.ADMIN, Role.FINANCE)
  reconciliations() {
    return this.payments.reconciliations();
  }

  @Post('payment-reconciliations')
  @Roles(Role.ADMIN, Role.FINANCE)
  @RateLimit({ name: 'payment-reconcile', limit: 10, windowSec: 600, by: 'user' })
  reconcile(@Body() dto: ReconcileDto, @CurrentUser() user: AuthUser) {
    return this.payments.reconcile(dto.day, user.id);
  }

  /** The aggregator's webhook, signed with its secret. */
  @Post('payments/:code/webhook')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'payment-webhook', limit: 600, windowSec: 60 })
  webhook(@Param('code') code: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    if (!CODE.test(code)) throw new DomainError('BAD_SIGNATURE', 'The webhook signature does not match', 401);
    return this.payments.webhook(code, req.rawBody, req.headers, body);
  }

  /** The test aggregator's checkout page (booking app `/book/test-pay`). Not found in production. */
  @Post('payments/test-checkout/:providerOrderId')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'payment-test-checkout', limit: 60, windowSec: 60 })
  testCheckout(@Param('providerOrderId') providerOrderId: string, @Body() dto: TestCheckoutDto) {
    if (!/^mord_[A-Za-z0-9_-]{4,40}$/.test(providerOrderId)) throw notFound('Test payment');
    return this.payments.testCheckout(providerOrderId, dto.outcome);
  }
}
