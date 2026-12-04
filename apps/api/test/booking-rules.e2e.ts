import { MockPushTransport, PushService } from '../src/modules/push';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Booking rules: cancellation fees and credits, duplicates, restricted goods, liability, pass-through charges (L22). */
describe('booking rules', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;

  const A = () => ctx.api(admin.token);
  const C = (token: string) => ctx.api(token);
  const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const JAYANAGAR = { lat: 12.925, lng: 77.5938 };
  const RULES = { cancelFeeAssignedPaise: 50_00, cancelFeeArrivedPaise: 120_00, cancelGraceMinutes: 3, liabilityFreightMultiple: 10, riskRateBps: 50, restrictedWords: [], duplicateWindowHours: 24, passThroughMaxPaise: 500_00 };

  async function signUp() {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
    return { phone: ph, token: t.accessToken as string, partyId: t.user.partyId as string };
  }

  const quoteBody = (over: object = {}) => ({
    serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE',
    pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003', ...over,
  });
  const orderBody = (quoteId: string, over: object = {}) => ({
    quoteId, pickupName: 'Asha', pickupAddress: '12, 2nd Stage, Peenya', dropName: 'Ravi', dropAddress: '4, Sampige Road', material: 'Household goods', goodsAccepted: 'v1', ...over,
  });

  /** Quotes and books for a customer; `quote` and `order` add to the bodies. */
  async function book(token: string, opts: { quote?: object; order?: object } = {}) {
    const q = (await C(token).post('/booking/quotes', quoteBody(opts.quote)).expect(200)).body;
    const order = (await C(token).post('/booking/orders', orderBody(q.quoteId, opts.order)).expect(201)).body;
    return { q, order };
  }

  /** Assigns a booking to a new owner-driver; `ageMin` backdates the assignment past the grace minutes. */
  async function assign(orderId: string, ageMin = 0) {
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const res = (await A().post(`/orders/${orderId}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(201)).body;
    if (ageMin) await ctx.prisma.trip.update({ where: { id: res.trip.id }, data: { createdAt: new Date(Date.now() - ageMin * 60_000) } });
    return { owner, tripId: res.trip.id as string, D: C(await ctx.tokenForParty(owner.id)) };
  }

  const balance = async (token: string) => (await C(token).get('/booking/me').expect(200)).body.account.balancePaise as number;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    await A().post('/fare-rules', {
      cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00,
      perMinPaise: 2_00, minFarePaise: 300_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00, validFrom: inDays(-30),
    }).expect(201);
    await A().put('/settings/bookingRules', { value: RULES }).expect(200);
    await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('terms and settings', () => {
    it('shows the business, fees, liability and the goods we do not carry before sign-in, in the customer\'s language', async () => {
      await A().put('/settings/company', { value: { legalName: 'Tatva Logistics Pvt Ltd', carePhone: '08040001234', careEmail: 'care@example.in', grievanceOfficerName: 'R. Kumar', grievanceOfficerEmail: 'grievance@example.in' } }).expect(200);
      const terms = (await ctx.api().get('/public/booking-terms?lang=hi').expect(200)).body;
      expect(terms.business).toMatchObject({ legalName: 'Tatva Logistics Pvt Ltd', customerCare: { phone: '08040001234', email: 'care@example.in' }, grievanceOfficer: { name: 'R. Kumar', phone: null, email: 'grievance@example.in' } });
      expect(terms.cancellation).toEqual({ freeUntil: 'ASSIGNED', graceMinutes: 3, afterAssignedPaise: 50_00, afterArrivedPaise: 120_00, operatorCancelCredit: true });
      expect(terms.liability).toEqual({ freightMultiple: 10, carrierRiskOffered: true, carrierRiskRateBps: 50 });
      expect(terms.restrictedGoods.version).toBe('v1');
      expect(terms.restrictedGoods.items).toContainEqual({ code: 'EXPLOSIVES', name: 'विस्फोटक और पटाखे' });
      expect((await ctx.api().get('/public/booking-terms?lang=xx').expect(400)).body.code).toBeDefined();
      expect((await ctx.api().get('/public/booking-terms').expect(200)).body.restrictedGoods.items[0].name).toBe('Explosives and fireworks');
    });

    it('refuses fees and words outside their limits', async () => {
      await A().put('/settings/bookingRules', { value: { cancelFeeAssignedPaise: 200_00, cancelFeeArrivedPaise: 100_00 } }).expect(422);
      await A().put('/settings/bookingRules', { value: { cancelGraceMinutes: 31 } }).expect(422);
      await A().put('/settings/bookingRules', { value: { restrictedWords: ['x'] } }).expect(422);
      await A().put('/settings/bookingRules', { value: { restrictedWords: [12] } }).expect(422);
      await A().put('/settings/bookingRules', { value: { restrictedWords: 'asbestos' } }).expect(422);
      await A().put('/settings/bookingRules', { value: { restrictedWords: Array.from({ length: 201 }, (_, i) => `word${i}`) } }).expect(422);
      await A().put('/settings/bookingRules', { value: { liabilityFreightMultiple: 0 } }).expect(422);
      expect((await A().get('/settings').expect(200)).body.bookingRules).toMatchObject(RULES);
    });
  });

  describe('goods and duplicates', () => {
    it('refuses goods on the list, an older list, and no acceptance', async () => {
      const c = await signUp();
      const q = (await C(c.token).post('/booking/quotes', quoteBody()).expect(200)).body;
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { material: 'Diwali firecrackers' })).expect(422)).body).toMatchObject({ code: 'RESTRICTED_GOODS', details: { word: 'firecrackers' } });
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { material: 'ಪೆಟ್ರೋಲ್ ಕ್ಯಾನ್' })).expect(422)).body.code).toBe('RESTRICTED_GOODS');
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { goodsAccepted: 'v0' })).expect(422)).body).toMatchObject({ code: 'GOODS_TERMS_OUTDATED', details: { version: 'v1' } });
      const { goodsAccepted: _g, ...unaccepted } = orderBody(q.quoteId);
      await C(c.token).post('/booking/orders', unaccepted).expect(400);
      // The install's own words count too.
      await A().put('/settings/bookingRules', { value: { restrictedWords: ['asbestos'] } }).expect(200);
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { material: 'Asbestos sheets' })).expect(422)).body.details.word).toBe('asbestos');
      await A().put('/settings/bookingRules', { value: { restrictedWords: [] } }).expect(200);
      // Gunny bags are not guns; the order books and records the version accepted.
      const order = (await C(c.token).post('/booking/orders', orderBody(q.quoteId, { material: 'Gunny bags' })).expect(201)).body;
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).goodsTermsVersion).toBe('v1');
    });

    it('asks before a second booking of the same trip, but not for another trip or after the first is cancelled', async () => {
      const c = await signUp();
      const first = await book(c.token);
      const again = (await C(c.token).post('/booking/quotes', quoteBody()).expect(200)).body;
      expect((await C(c.token).post('/booking/orders', orderBody(again.quoteId)).expect(409)).body).toMatchObject({ code: 'POSSIBLE_DUPLICATE', details: { orderNo: first.order.orderNo } });
      // About 110 m away is the same place.
      const nearby = (await C(c.token).post('/booking/quotes', quoteBody({ pickupLat: PEENYA.lat + 0.001 })).expect(200)).body;
      expect((await C(c.token).post('/booking/orders', orderBody(nearby.quoteId)).expect(409)).body.code).toBe('POSSIBLE_DUPLICATE');
      // Another drop is another trip.
      await book(c.token, { quote: { dropLat: JAYANAGAR.lat, dropLng: JAYANAGAR.lng, dropPincode: '560011' } });
      // Another customer's booking is not theirs.
      await book((await signUp()).token);
      await C(c.token).post(`/booking/orders/${first.order.id}/cancel`, {}).expect(200);
      await C(c.token).post('/booking/orders', orderBody(again.quoteId)).expect(201);
    });
  });

  describe('liability', () => {
    it('quotes the cap, and adds carrier\'s risk only when the customer chooses it', async () => {
      const c = await signUp();
      const plain = (await C(c.token).post('/booking/quotes', quoteBody({ declaredValueRupees: 100_000 })).expect(200)).body;
      expect(plain.liability).toEqual({ capPaise: plain.pricePaise * 10, riskChargePaise: 0, standardCapPaise: plain.pricePaise * 10 });
      const risk = (await C(c.token).post('/booking/quotes', quoteBody({ declaredValueRupees: 100_000, carrierRisk: true })).expect(200)).body;
      expect(risk.liability).toEqual({ capPaise: 100_000_00, riskChargePaise: 500_00, standardCapPaise: risk.pricePaise * 10 });

      const covered = (await C(c.token).post('/booking/orders', orderBody(risk.quoteId, { declaredValueRupees: 100_000, carrierRisk: true })).expect(201)).body;
      expect(covered).toMatchObject({ pricePaise: risk.pricePaise + 500_00, declaredValueRupees: 100_000, carrierRisk: true, liabilityCapPaise: 100_000_00 });
      expect(covered.fareLines.at(-1)).toMatchObject({ code: 'CARRIER_RISK', amountPaise: 500_00 });

      const uncovered = (await C(c.token).post('/booking/orders', orderBody(plain.quoteId, { declaredValueRupees: 100_000, confirmDuplicate: true })).expect(201)).body;
      expect(uncovered).toMatchObject({ pricePaise: plain.pricePaise, carrierRisk: false, liabilityCapPaise: plain.pricePaise * 10 });
      expect(uncovered.fareLines.map((l: { code: string }) => l.code)).not.toContain('CARRIER_RISK');
    });

    it('offers no carrier\'s risk without a risk rate, and refuses a declared value too large to hold', async () => {
      const c = await signUp();
      await A().put('/settings/bookingRules', { value: { riskRateBps: 0 } }).expect(200);
      try {
        expect((await ctx.api().get('/public/booking-terms').expect(200)).body.liability.carrierRiskOffered).toBe(false);
        const q = (await C(c.token).post('/booking/quotes', quoteBody({ declaredValueRupees: 100_000, carrierRisk: true })).expect(200)).body;
        expect(q.liability).toEqual({ capPaise: q.pricePaise * 10, riskChargePaise: 0, standardCapPaise: q.pricePaise * 10 });
        const order = (await C(c.token).post('/booking/orders', orderBody(q.quoteId, { declaredValueRupees: 100_000, carrierRisk: true })).expect(201)).body;
        expect(order).toMatchObject({ carrierRisk: false, liabilityCapPaise: q.pricePaise * 10, pricePaise: q.pricePaise });
      } finally {
        await A().put('/settings/bookingRules', { value: { riskRateBps: 50 } }).expect(200);
      }
      await C(c.token).post('/booking/quotes', quoteBody({ declaredValueRupees: 30_000_000, carrierRisk: true })).expect(400);
      const ok = (await C(c.token).post('/booking/quotes', quoteBody({ declaredValueRupees: 20_000_000, carrierRisk: true })).expect(200)).body;
      expect(ok.liability).toMatchObject({ capPaise: 20_000_000_00, riskChargePaise: 10_000_000 });
    });

    it('keeps carrier\'s risk on the new price when the drop changes', async () => {
      const c = await signUp();
      const { q, order } = await book(c.token, { quote: { declaredValueRupees: 100_000, carrierRisk: true }, order: { declaredValueRupees: 100_000, carrierRisk: true } });
      await assign(order.id);
      const proposal = (await C(c.token).post(`/booking/orders/${order.id}/drop-change`, { dropName: 'Meena', dropAddress: '9, 4th Block, Jayanagar', dropPincode: '560011', dropLat: JAYANAGAR.lat, dropLng: JAYANAGAR.lng }).expect(201)).body;
      expect(proposal.oldPricePaise).toBe(q.pricePaise + 500_00);
      await C(c.token).post(`/booking/orders/${order.id}/drop-change/${proposal.id}/accept`).expect(201);
      const changed = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      const lines = changed.fareLines as { code: string; amountPaise: number }[];
      expect(lines.at(-1)).toMatchObject({ code: 'CARRIER_RISK', amountPaise: 500_00 });
      expect(changed.pricePaise).toBe(proposal.newPricePaise);
      expect(changed.pricePaise).toBe(lines.reduce((s, l) => s + l.amountPaise, 0));
    });
  });

  describe('cancelling', () => {
    it('is free before a vehicle is assigned and for the grace minutes after', async () => {
      const c = await signUp();
      const open = await book(c.token);
      // A search with an offer out to a driver.
      const driver = await world.ownerDriver();
      const van = await world.vehicle(driver.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const search = await ctx.prisma.dispatch.create({ data: { orderId: open.order.id, status: 'OFFERED' } });
      const offer = await ctx.prisma.driverOffer.create({ data: { dispatchId: search.id, orderId: open.order.id, driverId: driver.id, vehicleId: van.id, distanceM: 900, earningPaise: 300_00, expiresAt: new Date(Date.now() + 60_000) } });
      expect((await C(c.token).get(`/booking/orders/${open.order.id}/cancellation`).expect(200)).body).toEqual({ cancellable: true, stage: 'FREE', feePaise: 0 });
      expect((await C(c.token).post(`/booking/orders/${open.order.id}/cancel`, {}).expect(200)).body).toMatchObject({ status: 'CANCELLED', cancellationFeePaise: 0 });
      expect(await ctx.prisma.driverOffer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({ status: 'WITHDRAWN', note: 'ORDER_CLOSED' });
      expect(await ctx.prisma.dispatch.findUniqueOrThrow({ where: { id: search.id } })).toMatchObject({ status: 'STOPPED', outcome: 'ORDER_CLOSED' });
      expect((await C(c.token).get(`/booking/orders/${open.order.id}/cancellation`).expect(200)).body.cancellable).toBe(false);

      const fresh = await book(c.token);
      const t = await assign(fresh.order.id);
      expect((await C(c.token).get(`/booking/orders/${fresh.order.id}/cancellation`).expect(200)).body).toEqual({ cancellable: true, stage: 'FREE', feePaise: 0 });
      await C(c.token).post(`/booking/orders/${fresh.order.id}/cancel`, {}).expect(200);
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } })).status).toBe('CANCELLED');
      expect(await balance(c.token)).toBe(0);
    });

    it('charges the fee the customer confirmed once the vehicle is on its way, tells the driver, and adds it to the next booking', async () => {
      const c = await signUp();
      const { q: plain, order } = await book(c.token);
      const t = await assign(order.id, 5);
      await t.D.post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/rules-driver', keys: KEYS }).expect(201);
      expect((await C(c.token).get(`/booking/orders/${order.id}/cancellation`).expect(200)).body).toEqual({ cancellable: true, stage: 'ASSIGNED', feePaise: 50_00 });
      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, {}).expect(409)).body).toMatchObject({ code: 'FEE_NOT_CONFIRMED', details: { feePaise: 50_00, stage: 'ASSIGNED' } });
      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, { feePaise: 10_00 }).expect(409)).body.code).toBe('FEE_NOT_CONFIRMED');
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('ASSIGNED');

      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, { feePaise: 50_00 }).expect(200)).body).toMatchObject({ status: 'CANCELLED', cancellationFeePaise: 50_00 });
      expect((await ctx.prisma.trip.findUniqueOrThrow({ where: { id: t.tripId } })).status).toBe('CANCELLED');
      await ctx.app.get(PushService).settled();
      const pushed = MockPushTransport.sent.filter((x) => x.endpoint.endsWith('rules-driver')).map((x) => x.payload);
      expect(pushed).toEqual([expect.objectContaining({ title: 'Trip cancelled' })]);
      // A retry costs nothing more.
      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, {}).expect(200)).body.cancellationFeePaise).toBe(0);
      expect(await balance(c.token)).toBe(50_00);
      // Staff see the same balance and where it came from (the console's customer page); a customer token does not.
      const partyId = (await C(c.token).get('/booking/me').expect(200)).body.account.id as string;
      expect((await A().get(`/parties/${partyId}/booking-account`).expect(200)).body).toEqual({
        balancePaise: 50_00,
        items: [expect.objectContaining({ kind: 'CANCELLATION_FEE', amountPaise: 50_00, stage: 'ASSIGNED', order: { id: order.id, orderNo: order.orderNo }, appliedOrder: null, appliedAt: null })],
      });
      await C(c.token).get(`/parties/${partyId}/booking-account`).expect(403);
      await A().get('/parties/00000000-0000-4000-8000-000000000000/booking-account').expect(404);

      // The quote shows the whole price before booking, and a booking on a price that changed is refused.
      const q = (await C(c.token).post('/booking/quotes', quoteBody()).expect(200)).body;
      expect(q).toMatchObject({ earlierCancellationsPaise: 50_00, bookingPricePaise: q.pricePaise + 50_00 });
      expect(q.totalPayablePaise).toBe(q.bookingPricePaise + q.taxPaise);
      // The GST is on the whole booking price, the fee included.
      expect(plain.taxPaise).toBeGreaterThan(0);
      expect(Math.abs(q.taxPaise - (plain.taxPaise * q.bookingPricePaise) / plain.pricePaise)).toBeLessThanOrEqual(1);
      expect((await C(c.token).post('/booking/orders', orderBody(q.quoteId, { expectedPricePaise: q.pricePaise })).expect(409)).body).toMatchObject({ code: 'PRICE_CHANGED', details: { pricePaise: q.bookingPricePaise } });
      const next = { q, order: (await C(c.token).post('/booking/orders', orderBody(q.quoteId, { expectedPricePaise: q.bookingPricePaise })).expect(201)).body };
      expect(next.order.pricePaise).toBe(next.q.pricePaise + 50_00);
      expect(next.order.fareLines.at(-1)).toMatchObject({ code: 'CANCELLATION_FEE', amountPaise: 50_00 });
      expect(await balance(c.token)).toBe(0);
      expect(await ctx.prisma.accountAdjustment.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ kind: 'CANCELLATION_FEE', stage: 'ASSIGNED', appliedOrderId: next.order.id });
      const settled = (await A().get(`/parties/${partyId}/booking-account`).expect(200)).body;
      expect(settled).toMatchObject({ balancePaise: 0, items: [{ appliedOrder: { id: next.order.id, orderNo: next.order.orderNo } }] });

      // The driver earns on the fare, not on another booking's fee.
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const hired = (await A().post(`/orders/${next.order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id }).expect(201)).body;
      expect(hired.trip.hirePricePaise).toBe(Math.round(next.q.pricePaise * 0.8));
    });

    it('charges the arrival fee at the pickup, and refuses once the goods are loaded', async () => {
      const c = await signUp();
      const { order } = await book(c.token);
      const t = await assign(order.id);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
      expect((await C(c.token).get(`/booking/orders/${order.id}/cancellation`).expect(200)).body).toEqual({ cancellable: true, stage: 'ARRIVED', feePaise: 120_00 });
      // The fee shown before arrival no longer holds.
      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, { feePaise: 50_00 }).expect(409)).body.details).toEqual({ feePaise: 120_00, stage: 'ARRIVED' });

      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED' }).expect(201);
      expect((await C(c.token).get(`/booking/orders/${order.id}/cancellation`).expect(200)).body).toEqual({ cancellable: false, stage: 'LOCKED', feePaise: 0 });
      expect((await C(c.token).post(`/booking/orders/${order.id}/cancel`, { feePaise: 120_00 }).expect(409)).body.code).toBe('NOT_CANCELLABLE');
      // Someone else's booking is not found.
      await C((await signUp()).token).get(`/booking/orders/${order.id}/cancellation`).expect(404);
      expect(await balance(c.token)).toBe(0);
    });

    it('credits the customer when the operator cancels after a vehicle was on its way, or charges them if they asked', async () => {
      const c = await signUp();
      const { order } = await book(c.token);
      const t = await assign(order.id, 5);
      // An assigned order is cancelled by cancelling its trip first.
      expect((await A().post(`/orders/${order.id}/cancel`, {}).expect(409)).body.code).toBe('NOT_CANCELLABLE');
      await A().post(`/trips/${t.tripId}/transition`, { to: 'CANCELLED', note: 'Vehicle broke down' }).expect(201);
      const cancelled = (await A().post(`/orders/${order.id}/cancel`, { reason: 'No other vehicle free' }).expect(201)).body;
      expect(cancelled).toMatchObject({ status: 'CANCELLED', adjustment: { kind: 'CANCELLATION_CREDIT', amountPaise: 50_00, stage: 'ASSIGNED' } });
      expect(await balance(c.token)).toBe(-50_00);

      const asked = await book(c.token, { order: { confirmDuplicate: true } });
      const t2 = await assign(asked.order.id);
      await t2.D.post(`/trips/${t2.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
      await A().post(`/trips/${t2.tripId}/transition`, { to: 'CANCELLED', note: 'Customer called to cancel' }).expect(201);
      expect((await A().post(`/orders/${asked.order.id}/cancel`, { customerAsked: true }).expect(201)).body.adjustment).toEqual({ kind: 'CANCELLATION_FEE', amountPaise: 120_00, stage: 'ARRIVED' });
      // The second booking had used the first one's credit; cancelling it puts the credit back, next to the fee.
      expect(asked.order.fareLines.at(-1)).toMatchObject({ code: 'CANCELLATION_CREDIT', amountPaise: -50_00 });
      expect(await balance(c.token)).toBe(120_00 - 50_00);
      expect(await ctx.prisma.accountAdjustment.findFirstOrThrow({ where: { orderId: asked.order.id, stage: 'RESTORED' } })).toMatchObject({ kind: 'CANCELLATION_CREDIT', amountPaise: 50_00 });

      // A vehicle the operator withdrew earlier is not the customer's doing: no fee when they later ask to cancel.
      const later = await book(c.token, { order: { confirmDuplicate: true } });
      const t3 = await assign(later.order.id);
      await t3.D.post(`/trips/${t3.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
      await A().post(`/trips/${t3.tripId}/transition`, { to: 'CANCELLED', note: 'Vehicle withdrawn' }).expect(201);
      await ctx.prisma.tripEvent.updateMany({ where: { tripId: t3.tripId, toStatus: 'CANCELLED' }, data: { createdAt: new Date(Date.now() - 45 * 60_000) } });
      expect((await A().post(`/orders/${later.order.id}/cancel`, { customerAsked: true }).expect(201)).body.adjustment).toBeNull();

      // Within the grace minutes of the assignment there is nothing to credit either.
      const quick = await book(c.token, { order: { confirmDuplicate: true } });
      const t4 = await assign(quick.order.id);
      await A().post(`/trips/${t4.tripId}/transition`, { to: 'CANCELLED', note: 'Wrong vehicle' }).expect(201);
      expect((await A().post(`/orders/${quick.order.id}/cancel`, {}).expect(201)).body.adjustment).toBeNull();

      // Nothing to settle when no vehicle had set out, and none for an order not booked in the app.
      const unassigned = await book(c.token, { order: { confirmDuplicate: true } });
      expect((await A().post(`/orders/${unassigned.order.id}/cancel`).expect(201)).body.adjustment).toBeNull();
    });

    it('carries forward a credit larger than the next booking', async () => {
      const c = await signUp();
      const first = await book(c.token);
      await C(c.token).post(`/booking/orders/${first.order.id}/cancel`, {}).expect(200);
      await ctx.prisma.accountAdjustment.create({ data: { partyId: c.partyId, kind: 'CANCELLATION_CREDIT', amountPaise: 10_000_00, orderId: first.order.id, stage: 'ASSIGNED', createdById: admin.id } });
      expect(await balance(c.token)).toBe(-10_000_00);
      const next = await book(c.token);
      expect(next.order.pricePaise).toBe(0);
      expect(next.order.fareLines.at(-1)).toMatchObject({ code: 'CANCELLATION_CREDIT', amountPaise: -next.q.pricePaise });
      expect(await balance(c.token)).toBe(-(10_000_00 - next.q.pricePaise));
      expect(await ctx.prisma.accountAdjustment.findFirstOrThrow({ where: { orderId: next.order.id } })).toMatchObject({ stage: 'CARRIED', appliedOrderId: null });

      // Cancelling that booking (free) gives back the credit it used: the whole credit is on the account again.
      await C(c.token).post(`/booking/orders/${next.order.id}/cancel`, {}).expect(200);
      expect(await balance(c.token)).toBe(-10_000_00);
    });

    it('puts a fee settled on a booking back on the account when that booking is cancelled', async () => {
      const c = await signUp();
      const first = await book(c.token);
      await C(c.token).post(`/booking/orders/${first.order.id}/cancel`, {}).expect(200);
      await ctx.prisma.accountAdjustment.create({ data: { partyId: c.partyId, kind: 'CANCELLATION_FEE', amountPaise: 150_00, orderId: first.order.id, stage: 'ASSIGNED', createdById: admin.id } });
      expect(await balance(c.token)).toBe(150_00);
      const next = await book(c.token);
      expect(next.order.pricePaise).toBe(next.q.pricePaise + 150_00);
      expect(await balance(c.token)).toBe(0);
      await C(c.token).post(`/booking/orders/${next.order.id}/cancel`, {}).expect(200);
      expect(await balance(c.token)).toBe(150_00);
      expect(await ctx.prisma.accountAdjustment.findFirstOrThrow({ where: { orderId: next.order.id, stage: 'RESTORED' } })).toMatchObject({ kind: 'CANCELLATION_FEE', amountPaise: 150_00 });
    });

    it('gives back credit a cheaper new drop cannot use, and moves the cap with the fare', async () => {
      const c = await signUp();
      const first = await book(c.token);
      await C(c.token).post(`/booking/orders/${first.order.id}/cancel`, {}).expect(200);
      await ctx.prisma.accountAdjustment.create({ data: { partyId: c.partyId, kind: 'CANCELLATION_CREDIT', amountPaise: 10_000_00, orderId: first.order.id, stage: 'ASSIGNED', createdById: admin.id } });
      const { q, order } = await book(c.token);
      expect(order).toMatchObject({ pricePaise: 0, liabilityCapPaise: q.pricePaise * 10 });
      await assign(order.id);
      const before = await balance(c.token);
      const nearby = { dropName: 'Kiran', dropAddress: '3rd Phase, Peenya', dropPincode: '560058', dropLat: PEENYA.lat + 0.012, dropLng: PEENYA.lng };
      const proposal = (await C(c.token).post(`/booking/orders/${order.id}/drop-change`, nearby).expect(201)).body;
      const newFare = (proposal.lines as { code: string; amountPaise: number }[]).filter((l) => l.code !== 'CANCELLATION_CREDIT').reduce((s, l) => s + l.amountPaise, 0);
      expect(newFare).toBeLessThan(q.pricePaise);
      expect(proposal.newPricePaise).toBe(0);
      await C(c.token).post(`/booking/orders/${order.id}/drop-change/${proposal.id}/accept`).expect(201);
      expect(await balance(c.token)).toBe(before - (q.pricePaise - newFare));
      expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ pricePaise: 0, liabilityCapPaise: newFare * 10 });
    });
  });

  describe('charges the driver pays for the customer', () => {
    it('adds parking with a receipt photo to the customer\'s bill and the driver\'s settlement', async () => {
      const c = await signUp();
      const { order } = await book(c.token);
      const t = await assign(order.id);
      const receipt = (await t.D.upload(`/files?tripId=${t.tripId}`, png, 'parking.png').expect(201)).body;
      const body = { kind: 'PARKING', amountPaise: 60_00, fileId: receipt.id, note: 'Mall basement' };
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, body).expect(409)).body.code).toBe('TRIP_NOT_ACTIVE');
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);

      const pdf = (await t.D.upload(`/files?tripId=${t.tripId}`, Buffer.from('%PDF-1.4\n%test\n'), 'bill.pdf').expect(201)).body;
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, { ...body, fileId: pdf.id }).expect(422)).body.code).toBe('RECEIPT_REQUIRED');
      const elsewhere = (await A().upload('/files', png, 'other.png').expect(201)).body;
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, { ...body, fileId: elsewhere.id }).expect(422)).body.code).toBe('RECEIPT_REQUIRED');
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, { ...body, amountPaise: 600_00 }).expect(422)).body).toMatchObject({ code: 'OVER_LIMIT', details: { maxPaise: 500_00 } });
      await t.D.post(`/trips/${t.tripId}/pass-through`, { ...body, kind: 'BRIBE' }).expect(400);

      const before = (await A().get(`/trips/${t.tripId}/pnl`).expect(200)).body;
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, body).expect(201)).body).toMatchObject({ kind: 'PARKING', amountPaise: 60_00, note: 'Parking by the driver: Mall basement' });
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, body).expect(409)).body.code).toBe('RECEIPT_USED');
      const after = (await A().get(`/trips/${t.tripId}/pnl`).expect(200)).body;
      expect(after.revenuePaise - before.revenuePaise).toBe(60_00);
      expect(after.costPaise - before.costPaise).toBe(60_00);
      expect(await ctx.prisma.tripEvent.findFirstOrThrow({ where: { tripId: t.tripId, type: 'PASS_THROUGH' } })).toMatchObject({ data: { kind: 'PARKING', amountPaise: 60_00, fileId: receipt.id, by: 'DRIVER' } });

      // Staff may add more than the driver's limit.
      const toll = (await t.D.upload(`/files?tripId=${t.tripId}`, png, 'toll.png').expect(201)).body;
      await A().post(`/trips/${t.tripId}/pass-through`, { kind: 'TOLL', amountPaise: 700_00, fileId: toll.id }).expect(201);

      // The customer sees the charges and opens the receipts, and nobody else does.
      const charges = (await C(c.token).get(`/booking/orders/${order.id}/charges`).expect(200)).body;
      expect(charges.map((x: { kind: string; amountPaise: number; hasReceipt: boolean }) => [x.kind, x.amountPaise, x.hasReceipt])).toEqual([['PARKING', 60_00, true], ['TOLL', 700_00, true]]);
      const photo = await C(c.token).get(`/booking/orders/${order.id}/charges/${charges[0].id}/receipt`).expect(200);
      expect(photo.headers['content-type']).toBe('image/png');
      expect(photo.headers['x-content-type-options']).toBe('nosniff');
      const stranger = await signUp();
      await C(stranger.token).get(`/booking/orders/${order.id}/charges`).expect(404);
      await C(stranger.token).get(`/booking/orders/${order.id}/charges/${charges[0].id}/receipt`).expect(404);
      // Not through their own booking either.
      const theirs = await book(stranger.token);
      await C(stranger.token).get(`/booking/orders/${theirs.order.id}/charges/${charges[0].id}/receipt`).expect(404);
      // Another driver cannot add charges to this trip.
      const other = await world.ownerDriver();
      await C(await ctx.tokenForParty(other.id)).post(`/trips/${t.tripId}/pass-through`, body).expect(404);

      // A retried submit adds the receipt once.
      const twice = (await t.D.upload(`/files?tripId=${t.tripId}`, png, 'twice.png').expect(201)).body;
      const both = await Promise.all([1, 2].map(() => t.D.post(`/trips/${t.tripId}/pass-through`, { kind: 'PARKING', amountPaise: 30_00, fileId: twice.id })));
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await ctx.prisma.tripCharge.count({ where: { tripId: t.tripId, fileId: twice.id } })).toBe(2); // one customer and one supplier line

      // Once the fare is collected in cash, the office adds any further charge.
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'LOADED' }).expect(201);
      const due = (await t.D.get(`/trips/${t.tripId}/cash`).expect(200)).body.toCollectPaise;
      await t.D.post(`/trips/${t.tripId}/cash`, { amountPaise: due }).expect(201);
      const late = (await t.D.upload(`/files?tripId=${t.tripId}`, png, 'late.png').expect(201)).body;
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, { kind: 'TOLL', amountPaise: 40_00, fileId: late.id }).expect(409)).body.code).toBe('CASH_COLLECTED');
    });

    it('leaves charges on orders not booked in the app to the office', async () => {
      const company = await world.customer({ stateCode: '29' });
      const placed = (await A().post('/orders', {
        customerId: company.id, serviceType: 'CITY_ON_DEMAND', pickupName: 'Yard', pickupAddress: 'Peenya', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng,
        dropName: 'Site', dropAddress: 'Sampige Road', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, material: 'Tiles', weightKg: 300, vehicleType: 'TATA_ACE',
        reportingAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      }).expect(201)).body;
      const t = await assign(placed.id);
      await t.D.post(`/trips/${t.tripId}/transition`, { to: 'AT_PICKUP' }).expect(201);
      const receipt = (await t.D.upload(`/files?tripId=${t.tripId}`, png, 'parking.png').expect(201)).body;
      expect((await t.D.post(`/trips/${t.tripId}/pass-through`, { kind: 'PARKING', amountPaise: 60_00, fileId: receipt.id }).expect(422)).body.code).toBe('OFFICE_ADDS_CHARGES');
      await A().post(`/trips/${t.tripId}/pass-through`, { kind: 'PARKING', amountPaise: 60_00, fileId: receipt.id }).expect(201);
    });
  });
});
