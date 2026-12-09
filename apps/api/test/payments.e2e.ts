import request from 'supertest';
import { rupeesText } from '../src/domain/money';
import { DispatchService } from '../src/modules/dispatch';
import { PaymentsService, indiaDay } from '../src/modules/payments';
import { MockPayments } from '../src/payments/mock';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Online payments with the test aggregator: paying, webhooks, refunds, unpaid bookings, reconciliation (PRD PAY-2, PAY-3; task L16). */
describe('online payments', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const C = (token: string) => ctx.api(token);
  const P = () => ctx.app.get(PaymentsService);
  const SECRET = 'mock-payment-secret';
  const DAY = 86_400_000;

  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const quoteBody = { serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003' };
  const orderBody = (quoteId: string, over: object = {}) => ({ quoteId, pickupName: 'Asha', pickupAddress: '12, 2nd Stage, Peenya', dropName: 'Ravi', dropAddress: '4, Sampige Road', material: 'Household goods', goodsAccepted: 'v1', ...over });

  const configure = (over: object = {}) => A().put('/payment-gateways/mock', { enabled: true, config: {}, webhookSecret: SECRET, ...over });

  async function signUp() {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
    return { token: t.accessToken as string, partyId: t.user.partyId as string };
  }
  async function bookOnline(token: string) {
    const q = (await C(token).post('/booking/quotes', quoteBody).expect(200)).body;
    const order = (await C(token).post('/booking/orders', orderBody(q.quoteId, { paymentMode: 'ONLINE', consigneePhone: phone() })).expect(201)).body;
    return { q, order };
  }
  /** Starts paying, then the customer pays on the test aggregator's page; returns its webhook body, not yet sent. */
  async function payAtAggregator(token: string, orderId: string, outcome: 'PAID' | 'FAILED' = 'PAID') {
    const p = (await C(token).post(`/booking/orders/${orderId}/payment`).expect(200)).body;
    const providerOrderId = (await ctx.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).providerOrderId;
    return { payment: p, providerOrderId, body: MockPayments.settle(providerOrderId, outcome) };
  }
  const webhook = (body: object, secret = SECRET) => {
    const raw = JSON.stringify(body);
    return request(ctx.app.getHttpServer()).post('/api/v1/payments/mock/webhook').set('Content-Type', 'application/json').set('X-Mock-Signature', MockPayments.sign(raw, secret)).send(raw);
  };
  const gatewayBalance = async () => {
    const rows = await ctx.prisma.ledgerEntry.findMany({ where: { account: 'PAYMENT_GATEWAY' } });
    return rows.reduce((s, r) => s + r.debitPaise - r.creditPaise, 0);
  };
  /** Staff assign the booking to a new owner-driver; resolves to the response. */
  const assign = async (orderId: string) => {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    return A().post(`/orders/${orderId}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 });
  };

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
    await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    await A().post('/fare-rules', { cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00, minFarePaise: 300_00, validFrom: inDays(-30) }).expect(201);
    await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('the gateway', () => {
    it('lets an admin switch the test aggregator on with a webhook secret, and offers paying online only then', async () => {
      const c = await signUp();
      expect((await C(c.token).post('/booking/quotes', quoteBody).expect(200)).body.paymentModes).toEqual(['CASH']);
      const finance = await ctx.staff('FINANCE');
      const ops = await ctx.staff('OPS');
      await C(ops.token).get('/payment-gateways').expect(403);
      await C(finance.token).put('/payment-gateways/mock', { enabled: true, config: {}, webhookSecret: SECRET }).expect(403);
      expect((await A().put('/payment-gateways/mock', { enabled: true, config: {} }).expect(400)).body.code).toBe('WEBHOOK_SECRET_REQUIRED');
      expect((await configure({ config: { unreachable: 'yes' } }).expect(400)).body.code).toBe('BAD_GATEWAY_CONFIG');
      await A().put('/payment-gateways/nobody', { enabled: true, config: {}, webhookSecret: SECRET }).expect(404);
      expect((await configure().expect(200)).body).toMatchObject({ code: 'mock', enabled: true, hasWebhookSecret: true });
      expect((await C(finance.token).get('/payment-gateways').expect(200)).body).toContainEqual(expect.objectContaining({ code: 'mock', configured: true, enabled: true }));

      // Switched on, but the booking app offers it only once the setting is on too.
      expect((await C(c.token).post('/booking/quotes', quoteBody).expect(200)).body.paymentModes).toEqual(['CASH']);
      const q = (await C(c.token).post('/booking/quotes', quoteBody).expect(200)).body;
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { paymentMode: 'ONLINE' })).expect(409)).body.code).toBe('ONLINE_PAYMENT_OFF');
      await A().put('/settings/payments', { value: { onlineBooking: true } }).expect(200);
      expect((await C(c.token).post('/booking/quotes', quoteBody).expect(200)).body.paymentModes).toEqual(['CASH', 'ONLINE']);
      await A().put('/settings/payments', { value: { payWithinMinutes: 2 } }).expect(422);
    });
  });

  describe('paying for a booking', () => {
    it('holds an online booking until the aggregator says it is paid, then lets it be dispatched', async () => {
      await A().put('/settings/dispatch', { value: { autoCityOnDemand: true } }).expect(200);
      const c = await signUp();
      const { q, order } = await bookOnline(c.token);
      expect(order).toMatchObject({ paymentMode: 'ONLINE', paymentStatus: 'AWAITING', status: 'OPEN' });
      expect(new Date(order.payBy).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
      // Not looked for, not assignable, not for a carrier, and its drop cannot change.
      await ctx.app.get(DispatchService).tick();
      expect(await ctx.prisma.dispatch.findUnique({ where: { orderId: order.id } })).toBeNull();
      expect(await assign(order.id)).toMatchObject({ status: 409, body: { code: 'AWAITING_PAYMENT' } });
      expect((await C(c.token).post(`/booking/orders/${order.id}/drop-change`, { dropName: 'Meena', dropAddress: '9, Jayanagar', dropPincode: '560011', dropLat: 12.925, dropLng: 77.5938 }).expect(422)).body.code).toBe('PREPAID_DROP_LOCKED');

      // The payment is the price the customer was shown, tax included; asking twice gives the same attempt.
      const first = (await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(200)).body;
      expect(first).toMatchObject({ status: 'CREATED', amountPaise: q.totalPayablePaise, checkout: { kind: 'REDIRECT', url: expect.stringMatching(/^\/book\/test-pay\/mord_/) } });
      // The checkout sends the customer back to this booking's page in the booking app.
      expect(decodeURIComponent(new URL(first.checkout.url, 'http://x').searchParams.get('back') ?? '')).toMatch(new RegExp(`/book/bookings/${order.id}$`));
      expect((await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(200)).body.id).toBe(first.id);
      const other = await signUp();
      await C(other.token).post(`/booking/orders/${order.id}/payment`).expect(404);

      // A forged or unsigned webhook changes nothing.
      const providerOrderId = (await ctx.prisma.payment.findUniqueOrThrow({ where: { id: first.id } })).providerOrderId;
      const body = MockPayments.settle(providerOrderId, 'PAID');
      expect((await webhook(body, 'wrong-secret').expect(401)).body.code).toBe('BAD_SIGNATURE');
      await request(ctx.app.getHttpServer()).post('/api/v1/payments/mock/webhook').send(body).expect(401);
      const before = await gatewayBalance();
      expect((await webhook(body).expect(200)).body).toEqual({ received: 1, applied: 1 });
      expect((await webhook(body).expect(200)).body).toEqual({ received: 1, applied: 0 });
      expect(await gatewayBalance()).toBe(before + q.totalPayablePaise);

      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body).toMatchObject({ paymentStatus: 'PAID', payBy: null });
      expect((await C(c.token).get(`/booking/orders/${order.id}/payments`).expect(200)).body[0]).toMatchObject({ status: 'PAID', method: 'UPI', checkout: null });
      expect((await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(409)).body.code).toBe('ALREADY_PAID');
      await ctx.app.get(DispatchService).tick();
      expect(await ctx.prisma.dispatch.findUnique({ where: { orderId: order.id } })).not.toBeNull();
      await A().put('/settings/dispatch', { value: { autoCityOnDemand: false } }).expect(200);
    });

    it('lets the customer try again after a failed payment, and shows staff the history', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const failed = await payAtAggregator(c.token, order.id, 'FAILED');
      await webhook(failed.body).expect(200);
      expect((await ctx.prisma.payment.findUniqueOrThrow({ where: { id: failed.payment.id } })).status).toBe('FAILED');
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.paymentStatus).toBe('AWAITING');
      // The test checkout page pays the second attempt.
      const second = (await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(200)).body;
      expect(second.id).not.toBe(failed.payment.id);
      const ref = (await ctx.prisma.payment.findUniqueOrThrow({ where: { id: second.id } })).providerOrderId;
      await ctx.api().post(`/payments/test-checkout/${ref}`, { outcome: 'PAID' }).expect(200);
      expect((await ctx.api().post(`/payments/test-checkout/${ref}`, { outcome: 'PAID' }).expect(409)).body.code).toBe('TEST_PAYMENT');
      expect((await assign(order.id)).status).toBe(201);
      const history = (await A().get(`/orders/${order.id}/payments`).expect(200)).body;
      expect(history.map((p: { status: string }) => p.status)).toEqual(['PAID', 'FAILED']);
      expect(history[0].events).toEqual([expect.objectContaining({ kind: 'PAYMENT_PAID', source: 'WEBHOOK' })]);
    });
  });

  describe('refunds and unpaid bookings', () => {
    it('refunds a cancelled prepaid booking in full through the aggregator', async () => {
      const c = await signUp();
      const { q, order } = await bookOnline(c.token);
      await webhook((await payAtAggregator(c.token, order.id)).body).expect(200);
      const before = await gatewayBalance();
      await C(c.token).post(`/booking/orders/${order.id}/cancel`, {}).expect(200);
      const [payment] = (await C(c.token).get(`/booking/orders/${order.id}/payments`).expect(200)).body;
      expect(payment.refunds).toEqual([expect.objectContaining({ amountPaise: q.totalPayablePaise, status: 'PENDING' })]);
      // The money leaves the books when the aggregator says the refund went through.
      expect(await gatewayBalance()).toBe(before);
      const refund = await ctx.prisma.refund.findFirstOrThrow({ where: { payment: { orderId: order.id } } });
      const done = MockPayments.finishRefund(refund.providerRefundId!, 'PROCESSED');
      await webhook(done).expect(200);
      await webhook(done).expect(200);
      expect(await gatewayBalance()).toBe(before - q.totalPayablePaise);
      expect((await C(c.token).get(`/booking/orders/${order.id}/payments`).expect(200)).body[0].refunds[0]).toMatchObject({ status: 'PROCESSED', processedAt: expect.any(String) });
    });

    it('cancels a booking not paid in time, and refunds a payment that arrives after that', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const late = await payAtAggregator(c.token, order.id);
      await ctx.prisma.order.update({ where: { id: order.id }, data: { payBy: new Date(Date.now() - 1000) } });
      expect((await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(409)).body.code).toBe('PAYMENT_CLOSED');
      expect(await P().expireUnpaid()).toBeGreaterThanOrEqual(1);
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.status).toBe('CANCELLED');
      expect((await ctx.prisma.payment.findUniqueOrThrow({ where: { id: late.payment.id } })).status).toBe('EXPIRED');

      await webhook(late.body).expect(200);
      const payment = await ctx.prisma.payment.findUniqueOrThrow({ where: { id: late.payment.id }, include: { refunds: true } });
      expect(payment.status).toBe('PAID');
      // Sent to the aggregator at once, not left for the resend job.
      expect(payment.refunds).toEqual([expect.objectContaining({ amountPaise: payment.amountPaise, status: 'PENDING', reason: 'Paid after the booking was cancelled', providerRefundId: expect.stringMatching(/^mref_/) })]);
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.status).toBe('CANCELLED');
    });

    it('lets finance refund part of a payment, never more than is left, and records a refusal for retrying', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      await webhook((await payAtAggregator(c.token, order.id)).body).expect(200);
      const payment = await ctx.prisma.payment.findFirstOrThrow({ where: { orderId: order.id, status: 'PAID' } });
      const finance = await ctx.staff('FINANCE');
      const ops = await ctx.staff('OPS');
      await C(ops.token).post(`/payments/${payment.id}/refunds`, { amountPaise: 100_00, reason: 'Goodwill' }).expect(403);
      expect((await C(finance.token).post(`/payments/${payment.id}/refunds`, { amountPaise: 100_00, reason: 'Goodwill' }).expect(201)).body).toMatchObject({ amountPaise: 100_00, status: 'PENDING' });
      expect((await C(finance.token).post(`/payments/${payment.id}/refunds`, { amountPaise: payment.amountPaise, reason: 'Too much' }).expect(422)).body).toMatchObject({ code: 'REFUND_TOO_LARGE', details: { leftPaise: payment.amountPaise - 100_00 } });

      await configure({ config: { refuseRefunds: true } }).expect(200);
      const refused = (await C(finance.token).post(`/payments/${payment.id}/refunds`, { amountPaise: 50_00, reason: 'Late pickup' }).expect(201)).body;
      expect(refused).toMatchObject({ status: 'FAILED', error: 'The test aggregator refuses refunds' });
      const alerts = (await A().get('/alerts?pageSize=200').expect(200)).body;
      expect((alerts.items ?? alerts).some((a: { type: string; subjectId: string }) => a.type === 'REFUND_FAILED' && a.subjectId === order.id)).toBe(true);
      await configure().expect(200);
      // A failed refund gave nothing back: the whole rest can still be refunded.
      await C(finance.token).post(`/payments/${payment.id}/refunds`, { amountPaise: payment.amountPaise - 100_00, reason: 'Retry' }).expect(201);
      expect((await A().get('/payments?refunds=FAILED').expect(200)).body.items.map((p: { id: string }) => p.id)).toContain(payment.id);
    });
  });

  describe('invoicing an order paid online', () => {
    /** A paid online booking, assigned, delivered and its POD verified. */
    async function deliveredPrepaid() {
      const c = await signUp();
      const { q, order } = await bookOnline(c.token);
      await webhook((await payAtAggregator(c.token, order.id)).body).expect(200);
      const tripId = (await assign(order.id)).body.trip.id as string;
      const ownerId = (await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).driverId as string;
      const driver = C(await ctx.tokenForParty(ownerId));
      for (const to of ['AT_PICKUP', 'LOADED']) await driver.post(`/trips/${tripId}/transition`, { to }).expect(201);
      // Nothing to collect: the driver is not asked for cash.
      expect((await driver.get(`/trips/${tripId}/cash`).expect(200)).body).toMatchObject({ paymentMode: 'ONLINE', toCollectPaise: null });
      expect((await driver.post(`/trips/${tripId}/cash`, { amountPaise: 1 }).expect(422)).body.code).toBe('NOT_CASH_ORDER');
      for (const to of ['IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await driver.post(`/trips/${tripId}/transition`, { to }).expect(201);
      const otp = (await driver.post(`/trips/${tripId}/pod/otp`).expect(201)).body;
      await driver.post(`/trips/${tripId}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(201);
      await A().post(`/trips/${tripId}/pod/verify`, { approve: true }).expect(201);
      return { c, q, order, tripId };
    }
    const receivable = async (partyId: string) => {
      const r = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'CUSTOMER_RECEIVABLE', partyId }, _sum: { debitPaise: true, creditPaise: true } });
      return (r._sum.debitPaise ?? 0) - (r._sum.creditPaise ?? 0);
    };

    it('raises the invoice as paid, so the payment is never received twice', async () => {
      const t = await deliveredPrepaid();
      const invoice = (await A().post(`/trips/${t.tripId}/invoice`).expect(201)).body;
      expect(invoice).toMatchObject({ totalPaise: t.q.totalPayablePaise, status: 'PAID' });
      expect((await A().post(`/invoices/${invoice.id}/pay`, { reference: 'NEFT-1' }).expect(409)).body.code).toBe('NOT_ISSUED');
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}/receipt`).expect(200)).body).toMatchObject({ kind: 'INVOICE', status: 'PAID', paidOnlinePaise: t.q.totalPayablePaise, paidInCashPaise: 0 });
      expect(await receivable(t.c.partyId)).toBe(0);
      expect((await A().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
    });

    it('raises an alert when the invoice comes to less than was paid online', async () => {
      const t = await deliveredPrepaid();
      await ctx.prisma.trip.update({ where: { id: t.tripId }, data: { customerPricePaise: { decrement: 50_00 } } });
      const invoice = (await A().post(`/trips/${t.tripId}/invoice`).expect(201)).body;
      expect(invoice.status).toBe('PAID');
      const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { subjectId: t.order.id, type: 'ORDER_OVERPAID' } });
      expect(alert.message).toContain(`Paid ${rupeesText(t.q.totalPayablePaise - invoice.totalPaise)} more than invoice ${invoice.invoiceNo}`);
    });

    it('leaves only what was refunded due on the invoice, and takes only that when it is paid', async () => {
      const t = await deliveredPrepaid();
      const payment = await ctx.prisma.payment.findFirstOrThrow({ where: { orderId: t.order.id, status: 'PAID' } });
      await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 100_00, reason: 'Goodwill' }).expect(201);
      const refund = await ctx.prisma.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
      await webhook(MockPayments.finishRefund(refund.providerRefundId!, 'PROCESSED')).expect(200);
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}/receipt`).expect(200)).body.paidOnlinePaise).toBe(t.q.totalPayablePaise - 100_00);

      const invoice = (await A().post(`/trips/${t.tripId}/invoice`).expect(201)).body;
      expect(invoice.status).toBe('ISSUED');
      await A().post(`/invoices/${invoice.id}/pay`, { reference: 'NEFT-2' }).expect(201);
      const bank = await ctx.prisma.ledgerEntry.findFirstOrThrow({ where: { tripId: t.tripId, account: 'BANK', memo: { contains: invoice.invoiceNo } } });
      expect(bank.debitPaise).toBe(100_00);
      expect(await receivable(t.c.partyId)).toBe(0);
    });
  });

  describe('paying and refunding safely when things go wrong', () => {
    const paidBooking = async () => {
      const c = await signUp();
      const { q, order } = await bookOnline(c.token);
      const at = await payAtAggregator(c.token, order.id);
      await webhook(at.body).expect(200);
      const payment = await ctx.prisma.payment.findFirstOrThrow({ where: { orderId: order.id, status: 'PAID' } });
      return { c, q, order, at, payment };
    };
    const alertsFor = async (orderId: string) =>
      (await ctx.prisma.alert.findMany({ where: { subjectId: orderId } })).map((a) => a.type);
    /** Makes a recorded refund look older, so the resend job takes it. */
    const age = (refundId: string, ms: number) => ctx.prisma.refund.update({ where: { id: refundId }, data: { createdAt: new Date(Date.now() - ms) } });

    it('applies nothing when the aggregator reports a different amount, and asks finance to look', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const at = await payAtAggregator(c.token, order.id);
      const event = (at.body.events as Record<string, unknown>[])[0];
      const before = await gatewayBalance();
      await webhook({ events: [{ ...event, amountPaise: (event.amountPaise as number) - 1_00 }] }).expect(200);
      expect((await ctx.prisma.payment.findUniqueOrThrow({ where: { id: at.payment.id } })).status).toBe('CREATED');
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.paymentStatus).toBe('AWAITING');
      expect(await gatewayBalance()).toBe(before);
      expect(await alertsFor(order.id)).toContain('PAYMENT_AMOUNT_MISMATCH');
    });

    it('marks a payment paid once when two notices of it arrive together', async () => {
      const c = await signUp();
      const { q, order } = await bookOnline(c.token);
      const at = await payAtAggregator(c.token, order.id);
      const event = (at.body.events as Record<string, unknown>[])[0];
      const before = await gatewayBalance();
      // The same payment told twice under different event ids (two event types, or a webhook and a reconciliation).
      await Promise.all([webhook(at.body), webhook({ events: [{ ...event, id: `${event.id}-again` }] }), webhook({ events: [{ ...event, id: `${event.id}-third` }] })]);
      expect(await gatewayBalance()).toBe(before + q.totalPayablePaise);
      expect(await ctx.prisma.refund.count({ where: { paymentId: at.payment.id } })).toBe(0);
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.paymentStatus).toBe('PAID');
    });

    it('keeps a refund the aggregator did not confirm pending, sends it again with the same reference, and never refunds twice', async () => {
      const { order, payment } = await paidBooking();
      await configure({ config: { unreachable: true } }).expect(200);
      const r = (await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 100_00, reason: 'Timed out' }).expect(201)).body;
      expect(r).toMatchObject({ status: 'PENDING', providerRefundId: null, error: expect.stringContaining('Not confirmed yet') });
      expect(await alertsFor(order.id)).not.toContain('REFUND_FAILED');
      // It still counts: the rest is all that can be refunded meanwhile.
      expect((await A().post(`/payments/${payment.id}/refunds`, { amountPaise: payment.amountPaise, reason: 'Again' }).expect(422)).body.details.leftPaise).toBe(payment.amountPaise - 100_00);
      await configure().expect(200);

      // The aggregator had taken it after all; the answer was lost. Sending again gives back the same refund.
      const adapter = new MockPayments();
      const first = await adapter.refund(payment.providerPaymentId!, 100_00, r.id, adapter.checkConfig({}));
      expect(await P().resendRefunds()).toBe(0); // too fresh to send again
      await age(r.id, 3 * 60_000);
      expect(await P().resendRefunds()).toBe(1);
      expect(await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: 'PENDING', providerRefundId: first.providerRefundId, error: null });
      expect([...MockPayments.payments.values()].find((p) => p.paymentId === payment.providerPaymentId)!.refunds).toHaveLength(1);
      expect(await P().resendRefunds()).toBe(0);
    });

    it('asks finance to check a refund left unconfirmed for a day, and stops sending it', async () => {
      const { order, payment } = await paidBooking();
      await configure({ config: { unreachable: true } }).expect(200);
      const r = (await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 50_00, reason: 'Timed out' }).expect(201)).body;
      await configure().expect(200);
      await age(r.id, 25 * 3_600_000);
      await P().resendRefunds();
      expect(await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: 'PENDING', providerRefundId: null });
      expect(await alertsFor(order.id)).toContain('REFUND_UNCONFIRMED');
    });

    it('records the refund of a payment that came after cancelling, even when the aggregator cannot be reached', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const late = await payAtAggregator(c.token, order.id);
      await C(c.token).post(`/booking/orders/${order.id}/cancel`, {}).expect(200);
      // Cancelling expired the open attempt.
      expect((await ctx.prisma.payment.findUniqueOrThrow({ where: { id: late.payment.id } })).status).toBe('EXPIRED');
      await configure({ config: { unreachable: true } }).expect(200);
      await webhook(late.body).expect(200);
      const [refund] = await ctx.prisma.refund.findMany({ where: { paymentId: late.payment.id } });
      expect(refund).toMatchObject({ status: 'PENDING', providerRefundId: null, reason: 'Paid after the booking was cancelled' });
      await configure().expect(200);
      await age(refund.id, 3 * 60_000);
      await P().resendRefunds();
      expect((await ctx.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).providerRefundId).toMatch(/^mref_/);
    });

    it('raises an alert when the aggregator answers that a refund failed', async () => {
      const { order, payment } = await paidBooking();
      await configure({ config: { failRefunds: true } }).expect(200);
      expect((await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 10_00, reason: 'Goodwill' }).expect(201)).body).toMatchObject({ status: 'FAILED', providerRefundId: expect.stringMatching(/^mref_/) });
      expect(await alertsFor(order.id)).toContain('REFUND_FAILED');
      await configure().expect(200);
    });

    it('asks the aggregator to resend a refund webhook that arrives before the refund is recorded', async () => {
      const { payment } = await paidBooking();
      await configure({ config: { unreachable: true } }).expect(200);
      const r = (await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 20_00, reason: 'Race' }).expect(201)).body;
      await configure().expect(200);
      const adapter = new MockPayments();
      const made = await adapter.refund(payment.providerPaymentId!, 20_00, r.id, adapter.checkConfig({}));
      const done = MockPayments.finishRefund(made.providerRefundId, 'PROCESSED');
      expect((await webhook(done).expect(503)).body.code).toBe('TRY_AGAIN');
      expect(await ctx.prisma.paymentEvent.count({ where: { paymentId: payment.id, kind: 'REFUND_PROCESSED' } })).toBe(0);
      // Reconciliation finds it at the aggregator by its reference.
      await A().post('/payment-reconciliations', { day: indiaDay(new Date()) }).expect(201);
      expect(await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ providerRefundId: made.providerRefundId, status: 'PROCESSED' });
      expect((await webhook(done).expect(200)).body).toEqual({ received: 1, applied: 1 });
    });

    it('takes webhooks from a gateway switched off, and reconciles a refund still pending from days before', async () => {
      const { order, payment } = await paidBooking();
      await C((await ctx.staff('FINANCE')).token).post(`/payments/${payment.id}/refunds`, { amountPaise: 30_00, reason: 'Old' }).expect(201);
      const [r1] = await ctx.prisma.refund.findMany({ where: { paymentId: payment.id } });
      await configure({ enabled: false }).expect(200);
      await webhook(MockPayments.finishRefund(r1.providerRefundId!, 'PROCESSED')).expect(200);
      expect((await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe('PROCESSED');
      await configure().expect(200);

      const r2 = (await A().post(`/payments/${payment.id}/refunds`, { amountPaise: 40_00, reason: 'Older' }).expect(201)).body;
      const fiveDaysAgo = new Date(Date.now() - 5 * DAY);
      // Every refund of the payment is from days before: only its pending one brings it into today's run.
      await ctx.prisma.refund.updateMany({ where: { paymentId: payment.id }, data: { createdAt: fiveDaysAgo } });
      await ctx.prisma.payment.update({ where: { id: payment.id }, data: { createdAt: fiveDaysAgo } });
      MockPayments.finishRefund(r2.providerRefundId, 'PROCESSED');
      const run = (await A().post('/payment-reconciliations', { day: indiaDay(new Date()) }).expect(201)).body;
      expect(run.mismatches).toContainEqual(expect.objectContaining({ orderNo: order.orderNo, code: 'REFUND_NOT_RECORDED', fixed: true }));
      expect((await ctx.prisma.refund.findUniqueOrThrow({ where: { id: r2.id } })).status).toBe('PROCESSED');
    });

    it('keeps online payment to app bookings, and holds an unpaid one from drivers and agencies', async () => {
      const customer = await world.customer();
      await expect(world.order(customer.id, { paymentMode: 'ONLINE' })).rejects.toThrow(/Expected 201, got 400.*paymentMode/);
      expect(await world.order(customer.id, { paymentMode: 'CASH' })).toMatchObject({ paymentMode: 'CASH' });
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      expect((await A().post(`/orders/${order.id}/dispatch/start`).expect(409)).body.code).toBe('AWAITING_PAYMENT');
      const owner = await world.ownerDriver();
      expect((await A().post(`/orders/${order.id}/offers`, { supplierId: owner.id, pricePaise: 400_00 }).expect(409)).body.code).toBe('AWAITING_PAYMENT');
      expect((await A().get(`/orders/${order.id}/carrier-quotes`).expect(409)).body.code).toBe('AWAITING_PAYMENT');
      // An online order not waiting for its payment cannot be paid.
      await ctx.prisma.order.update({ where: { id: order.id }, data: { paymentStatus: 'NOT_DUE' } });
      expect((await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(409)).body.code).toBe('PAYMENT_CLOSED');
    });
  });

  describe('reconciliation', () => {
    it('applies a payment and a refund whose webhooks were lost, and flags what does not match', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const lost = await payAtAggregator(c.token, order.id); // its webhook never arrives
      const c2 = await signUp();
      const second = await bookOnline(c2.token);
      const odd = await payAtAggregator(c2.token, second.order.id);
      MockPayments.payments.get(odd.providerOrderId)!.amountPaise += 1_00;

      const run = (await A().post('/payment-reconciliations', { day: indiaDay(new Date()) }).expect(201)).body;
      expect(run.checked).toBeGreaterThanOrEqual(2);
      const mine = run.mismatches.filter((m: { orderNo: string }) => [order.orderNo, second.order.orderNo].includes(m.orderNo));
      expect(mine).toEqual(expect.arrayContaining([
        expect.objectContaining({ orderNo: order.orderNo, code: 'PAID_NOT_RECORDED', fixable: true, fixed: true }),
        expect.objectContaining({ orderNo: second.order.orderNo, code: 'AMOUNT_DIFFERS', fixable: false, fixed: false }),
        expect.objectContaining({ orderNo: second.order.orderNo, code: 'PAID_NOT_RECORDED', fixable: false, fixed: false }),
      ]));
      expect((await C(c.token).get(`/booking/orders/${order.id}`).expect(200)).body.paymentStatus).toBe('PAID');
      expect((await C(c2.token).get(`/booking/orders/${second.order.id}`).expect(200)).body.paymentStatus).toBe('AWAITING');
      expect((await A().get(`/orders/${order.id}/payments`).expect(200)).body[0].events[0]).toMatchObject({ source: 'RECONCILE' });
      void lost;

      // A refund finished at the aggregator without telling us.
      await C(c.token).post(`/booking/orders/${order.id}/cancel`, {}).expect(200);
      const refund = await ctx.prisma.refund.findFirstOrThrow({ where: { payment: { orderId: order.id } } });
      MockPayments.finishRefund(refund.providerRefundId!, 'PROCESSED');
      const again = (await A().post('/payment-reconciliations', { day: indiaDay(new Date()) }).expect(201)).body;
      expect(again.mismatches).toContainEqual(expect.objectContaining({ orderNo: order.orderNo, code: 'REFUND_NOT_RECORDED', fixed: true }));
      expect((await ctx.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('PROCESSED');
      expect((await A().get('/payment-reconciliations').expect(200)).body[0].id).toBe(again.id);
      const ops = await ctx.staff('OPS');
      await C(ops.token).post('/payment-reconciliations', { day: '2026-12-04' }).expect(403);
      await A().post('/payment-reconciliations', { day: '4 Dec' }).expect(400);
    });

    it('keeps the test checkout closed when the test aggregator is switched off', async () => {
      const c = await signUp();
      const { order } = await bookOnline(c.token);
      const p = (await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(200)).body;
      const ref = (await ctx.prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).providerOrderId;
      await configure({ enabled: false }).expect(200);
      await ctx.api().post(`/payments/test-checkout/${ref}`, { outcome: 'PAID' }).expect(404);
      expect((await C(c.token).post(`/booking/orders/${order.id}/payment`).expect(409)).body.code).toBe('ONLINE_PAYMENT_OFF');
      await configure().expect(200);
    });
  });
});
