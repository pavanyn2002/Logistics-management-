import { Ctx, World, inDays, phone, start } from './helpers';

/** The customer booking app and cash orders (PRD BKG-1, BKG-2, BKG-5, BKG-6, PAY-1; task L5). */
describe('booking app and cash orders', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;
  let blr: { id: string };

  const A = () => ctx.api(admin.token);
  const F = () => ctx.api(finance.token);
  const C = (token: string) => ctx.api(token);

  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };

  const quoteBody = (over: object = {}) => ({
    serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE',
    pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003',
    ...over,
  });
  const orderBody = (quoteId: string, over: object = {}) => ({
    quoteId, pickupName: 'Asha', pickupAddress: '12, 2nd Stage, Peenya', dropName: 'Ravi', dropAddress: '4, Sampige Road', consigneePhone: phone(),
    material: 'Household goods', packages: 6, goodsAccepted: 'v1', ...over,
  });

  async function signUp(over: object = {}) {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1', ...over }).expect(200)).body;
    return { phone: ph, token: t.accessToken as string, user: t.user as { id: string; partyId: string; role: string } };
  }

  async function book(token: string) {
    const q = (await C(token).post('/booking/quotes', quoteBody()).expect(200)).body;
    const order = (await C(token).post('/booking/orders', orderBody(q.quoteId)).expect(201)).body;
    return { q, order };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true, cityScheduled: true } }).expect(200);
    blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    await F().post('/fare-rules', {
      cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00,
      perMinPaise: 2_00, minFarePaise: 300_00, helperPaise: 200_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00, validFrom: inDays(-30),
    }).expect(201);
  });
  afterAll(() => ctx.close());

  describe('signing in', () => {
    it('is closed until the booking channel is opened', async () => {
      expect((await ctx.api().post('/booking/auth/otp/request', { phone: phone() }).expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    });

    it('creates an individual customer for a new number once the terms are accepted, and signs it in again later', async () => {
      const ph = phone();
      const first = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      // Without the terms the code is not used up, so the person can accept and try again with it.
      expect((await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: first.devCode }).expect(400)).body.code).toBe('TERMS_REQUIRED');
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: first.devCode === '000000' ? '111111' : '000000', termsVersion: 'v1' }).expect(401);
      const signed = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: first.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
      expect(signed.user).toMatchObject({ role: 'CUSTOMER', phone: ph, name: 'Asha Rao' });
      const party = await ctx.prisma.party.findUniqueOrThrow({ where: { id: signed.user.partyId }, include: { consents: true } });
      expect(party).toMatchObject({ kind: 'PERSON', roles: ['CUSTOMER'], status: 'ACTIVE', gstMode: 'FORWARD', phone: ph });
      expect(party.consents).toEqual([expect.objectContaining({ purpose: 'BOOKING_TERMS', textVersion: 'v1' })]);
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: first.devCode, termsVersion: 'v1' }).expect(401); // used

      const again = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      const back = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: again.devCode }).expect(200)).body;
      expect(back.user.id).toBe(signed.user.id);
      expect(await ctx.prisma.party.count({ where: { phone: ph } })).toBe(1);

      const me = (await C(back.accessToken).get('/booking/me').expect(200)).body;
      expect(me).toMatchObject({ name: 'Asha Rao', account: { id: party.id, kind: 'PERSON' } });
      expect((await C(back.accessToken).patch('/booking/me', { name: 'Asha R' }).expect(200)).body.account.name).toBe('Asha R');
      // The refresh token works as for any login.
      await ctx.api().post('/auth/refresh', { refreshToken: back.refreshToken }).expect(200);
    });

    it('keeps partner and booking logins apart', async () => {
      const driver = await world.ownerDriver();
      const before = ctx.notifier.sent.length;
      const r = (await ctx.api().post('/booking/auth/otp/request', { phone: driver.phone }).expect(200)).body;
      expect(r).toEqual({ sent: true });
      expect(ctx.notifier.sent.slice(before)).toEqual([expect.objectContaining({ to: driver.phone, message: expect.stringMatching(/partner login/) })]);
      // A driver's own login code does not open the booking app, and a customer cannot use the partner login.
      const partnerCode = (await ctx.api().post('/auth/otp/request', { phone: driver.phone }).expect(200)).body.devCode;
      await ctx.api().post('/booking/auth/otp/verify', { phone: driver.phone, code: partnerCode, termsVersion: 'v1' }).expect(401);
      const customer = await signUp();
      expect((await ctx.api().post('/auth/otp/request', { phone: customer.phone }).expect(200)).body).toEqual({ sent: true });
      await ctx.api().post('/booking/auth/otp/request', { phone: '12345' }).expect(400);
      // A wrong code gets the same answer whether or not the number has a login, so numbers cannot be probed.
      for (const p of [phone(), driver.phone, customer.phone]) {
        expect([p, (await ctx.api().post('/booking/auth/otp/verify', { phone: p, code: '000000' })).status]).toEqual([p, 401]);
      }
    });

    it('lets a customer reach only the booking routes', async () => {
      const { token, user } = await signUp();
      for (const path of ['/auth/me', '/trips', `/parties/${user.partyId}`, '/vehicle-types', '/orders', '/settlements', '/cash/me', '/cities']) {
        expect([path, (await C(token).get(path)).status]).toEqual([path, 403]);
      }
      await C(token).post('/orders', {}).expect(403);
      await C(token).post('/fares/quote', {}).expect(403);
      const cat = (await C(token).get('/booking/vehicle-types?serviceType=CITY_ON_DEMAND').expect(200)).body;
      expect(cat.map((t: { code: string }) => t.code)).toContain('TATA_ACE');
      expect(cat.every((t: { photoPath: string | null }) => t.photoPath === null || t.photoPath.endsWith('/photo'))).toBe(true);
      // A staff token cannot use the customer routes.
      await A().get('/booking/orders').expect(403);
    });
  });

  describe('booking', () => {
    it('quotes with the GST to pay, books on the quote in cash, and keeps the quoted price', async () => {
      const { token, user } = await signUp();
      expect((await C(token).post('/booking/quotes', quoteBody({ serviceType: 'INTERCITY_FTL' })).expect(422)).body.code).toBe('SAME_CITY_ONLY');
      expect((await C(token).post('/booking/quotes', quoteBody({ dropPincode: '411001', dropLat: 18.52, dropLng: 73.85 })).expect(422)).body.code).toBe('NOT_SERVICEABLE');
      await C(token).post('/booking/quotes', quoteBody({ distanceKm: 1 })).expect(400); // the app cannot send a distance

      const q = (await C(token).post('/booking/quotes', quoteBody({ helpers: 1 })).expect(200)).body;
      expect(q).toMatchObject({ pricing: 'FARE_ENGINE', vehicleType: 'TATA_ACE', paymentMode: 'CASH', city: 'Bengaluru' });
      expect(Math.abs(q.taxPaise - q.pricePaise * 0.05)).toBeLessThanOrEqual(1); // GTA forward charge at 5% for an individual
      expect(q.totalPayablePaise).toBe(q.pricePaise + q.taxPaise);

      const order = (await C(token).post('/booking/orders', orderBody(q.quoteId)).expect(201)).body;
      expect(order).toMatchObject({ status: 'OPEN', channel: 'BOOKING', paymentMode: 'CASH', pricePaise: q.pricePaise, helpers: 1, weightKg: 300, vehicleType: 'TATA_ACE', trip: null });
      expect(order.fareLines).toEqual(q.lines);
      for (const field of ['hirePricePaise', 'createdById', 'customerId', 'quoteId', 'externalRequestHash', 'taxMode']) expect(order).not.toHaveProperty(field);
      const stored = await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored).toMatchObject({ customerId: user.partyId, createdById: user.id, cityId: blr.id, pickupState: '29', quoteId: q.quoteId });

      expect((await C(token).post('/booking/orders', orderBody(q.quoteId)).expect(409)).body.code).toBe('QUOTE_USED');
      const other = await signUp();
      const q2 = (await C(token).post('/booking/quotes', quoteBody()).expect(200)).body;
      await C(other.token).post('/booking/orders', orderBody(q2.quoteId)).expect(404);

      // A console quote for the same account is not bookable in the app: each channel prices by its own rule.
      const consoleQuote = (await A().post('/fares/quote', { customerId: user.partyId, ...quoteBody() }).expect(200)).body;
      await C(token).post('/booking/orders', orderBody(consoleQuote.quoteId)).expect(404);

      // The booking channel switch stops quotes and bookings.
      await A().put('/settings/channels', { value: { bookingEnabled: false } }).expect(200);
      expect((await C(token).post('/booking/orders', orderBody(q2.quoteId)).expect(403)).body.code).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
      // The same trip again while the first booking is live asks first (PRD BKG-9), then books a second vehicle.
      const dup = (await C(token).post('/booking/orders', orderBody(q2.quoteId)).expect(409)).body;
      expect(dup).toMatchObject({ code: 'POSSIBLE_DUPLICATE', details: { orderId: order.id, orderNo: order.orderNo } });
      await C(token).post('/booking/orders', orderBody(q2.quoteId, { confirmDuplicate: true })).expect(201);
    });

    it('lets the receiver pay the driver at the drop, only with their number and never online (L39)', async () => {
      const { token } = await signUp();
      const q1 = (await C(token).post('/booking/quotes', quoteBody()).expect(200)).body;
      expect((await C(token).post('/booking/orders', orderBody(q1.quoteId, { receiverPays: true, consigneePhone: undefined })).expect(400)).body.code).toBe('RECEIVER_PHONE_NEEDED');
      expect((await C(token).post('/booking/orders', orderBody(q1.quoteId, { receiverPays: true, paymentMode: 'ONLINE' })).expect(400)).body.code).toBe('FARE_AT_DROP_IS_CASH');
      const order = (await C(token).post('/booking/orders', orderBody(q1.quoteId, { receiverPays: true })).expect(201)).body;
      expect(order).toMatchObject({ paymentMode: 'CASH', fareAtDrop: true });
      expect((await C(token).get(`/booking/orders/${order.id}`).expect(200)).body).toMatchObject({ fareAtDrop: true });
      expect(await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { fareAtDrop: true, paymentMode: true } })).toEqual({ fareAtDrop: true, paymentMode: 'CASH' });
      // Paid by the customer, as before: not at the drop.
      const q2 = (await C(token).post('/booking/quotes', quoteBody({ dropPincode: '560010', dropLat: 12.99, dropLng: 77.55 })).expect(200)).body;
      expect((await C(token).post('/booking/orders', orderBody(q2.quoteId, { confirmDuplicate: true })).expect(201)).body).toMatchObject({ fareAtDrop: false });

      // The same trip again by the receiver: the payer is checked first, then the duplicate is asked about (review of L39).
      const q3 = (await C(token).post('/booking/quotes', quoteBody()).expect(200)).body;
      expect((await C(token).post('/booking/orders', orderBody(q3.quoteId, { receiverPays: true, consigneePhone: undefined })).expect(400)).body.code).toBe('RECEIVER_PHONE_NEEDED');
      expect((await C(token).post('/booking/orders', orderBody(q3.quoteId, { receiverPays: true })).expect(409)).body.code).toBe('POSSIBLE_DUPLICATE');
      expect((await C(token).post('/booking/orders', orderBody(q3.quoteId, { receiverPays: true, confirmDuplicate: true })).expect(201)).body).toMatchObject({ fareAtDrop: true });
    });

    it("never asks the receiver for the customer's own earlier cancellation fees (review of L39)", async () => {
      const { token, user } = await signUp();
      const first = await book(token);
      await ctx.prisma.accountAdjustment.create({ data: { partyId: user.partyId, kind: 'CANCELLATION_FEE', amountPaise: 150_00, orderId: first.order.id, stage: 'ASSIGNED', createdById: admin.id } });
      const q = (await C(token).post('/booking/quotes', quoteBody({ dropPincode: '560010', dropLat: 12.99, dropLng: 77.55 })).expect(200)).body;
      expect(q.earlierCancellationsPaise).toBe(150_00);
      expect((await C(token).post('/booking/orders', orderBody(q.quoteId, { receiverPays: true })).expect(409)).body.code).toBe('RECEIVER_PAYS_FEES_OWED');
      // Paid by the customer, the fee is settled on it as before.
      await C(token).post('/booking/orders', orderBody(q.quoteId, { expectedPricePaise: q.bookingPricePaise })).expect(201);
    });

    it('shows a customer only their own bookings, cancels an open one free, and gives a receipt', async () => {
      const mine = await signUp();
      const theirs = await signUp();
      const { q, order } = await book(mine.token);
      const other = await book(theirs.token);

      const list = (await C(mine.token).get('/booking/orders').expect(200)).body;
      expect(list.total).toBe(1);
      expect(list.items[0].id).toBe(order.id);
      await C(mine.token).get(`/booking/orders/${other.order.id}`).expect(404);
      await C(mine.token).post(`/booking/orders/${other.order.id}/cancel`).expect(404);
      await C(mine.token).get(`/booking/orders/${other.order.id}/receipt`).expect(404);

      const receipt = (await C(mine.token).get(`/booking/orders/${order.id}/receipt`).expect(200)).body;
      expect(receipt).toMatchObject({ kind: 'PROVISIONAL', orderNo: order.orderNo, freightPaise: q.pricePaise, totalPaise: q.totalPayablePaise, paidInCashPaise: 0 });
      // An individual's place of supply is the pickup state (Karnataka), not the operator's (Maharashtra here): IGST.
      expect(receipt).toMatchObject({ cgstPaise: 0, sgstPaise: 0, igstPaise: q.taxPaise });

      const cancelled = (await C(mine.token).post(`/booking/orders/${order.id}/cancel`).expect(200)).body;
      expect(cancelled).toMatchObject({ status: 'CANCELLED', cancellationFeePaise: 0 });
      await C(mine.token).post(`/booking/orders/${order.id}/cancel`).expect(200); // a retry is fine
      expect((await C(mine.token).get(`/booking/orders/${order.id}/receipt`).expect(409)).body.code).toBe('NO_RECEIPT');
      expect((await C(mine.token).get('/booking/orders?status=CANCELLED').expect(200)).body.total).toBe(1);
    });

    it('taxes customers without a GSTIN by their own setting, which the accountant chooses', async () => {
      const person = await signUp();
      await A().put('/settings/taxModesUnregistered', { value: { cityOnDemand: 'EXEMPT' } }).expect(200);
      await A().put('/settings/taxModesUnregistered', { value: { cityOnDemand: 'ZERO' } }).expect(422);
      const exempt = await book(person.token);
      expect(exempt.q).toMatchObject({ taxPaise: 0 });
      expect(exempt.q.totalPayablePaise).toBe(exempt.q.pricePaise);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: exempt.order.id } })).taxMode).toBe('EXEMPT');
      // A registered business keeps the general setting.
      const company = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO', gstMode: 'FORWARD' });
      const { externalRef: _r, ...fields } = { externalRef: 'x', serviceType: 'CITY_ON_DEMAND', pickupName: 'Yard', pickupAddress: 'Peenya', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560058', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, dropName: 'Site', dropAddress: 'Sampige Road', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560003', dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, material: 'Tiles', weightKg: 300, vehicleType: 'TATA_ACE', reportingAt: new Date(Date.now() + 30 * 60_000).toISOString() };
      expect((await A().post('/orders', { ...fields, customerId: company.id }).expect(201)).body.taxMode).toBe('GTA');
      await A().put('/settings/taxModesUnregistered', { value: { cityOnDemand: 'GTA' } }).expect(200);
    });

    it('lets staff give a company customer booking logins, which see the company bookings', async () => {
      const company = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
      const driver = await world.ownerDriver();
      expect((await A().post(`/parties/${company.id}/booking-users`, { phone: driver.phone, name: 'Xavier' }).expect(409)).body.code).toBe('PHONE_IN_USE');
      const ops = await ctx.staff('OPS');
      const ph = phone();
      const linked = (await ctx.api(ops.token).post(`/parties/${company.id}/booking-users`, { phone: ph, name: 'Store manager' }).expect(201)).body;
      expect(linked).toMatchObject({ phone: ph, name: 'Store manager', active: true });
      await ctx.api(finance.token).post(`/parties/${company.id}/booking-users`, { phone: phone(), name: 'Yamini' }).expect(403);

      // The linked number signs in without a sign-up and books on the company account, at the company's GST set-up.
      const code = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body.devCode;
      const signed = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code }).expect(200)).body;
      expect(signed.user.partyId).toBe(company.id);
      const { q, order } = await book(signed.accessToken);
      expect(q.taxPaise).toBe(0); // the company pays GST under reverse charge
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).customerId).toBe(company.id);

      // An individual who signed up on their own can be moved to the company, and is signed out.
      const solo = await signUp();
      const soloRefresh = (await ctx.prisma.refreshToken.findFirstOrThrow({ where: { userId: solo.user.id } })).id;
      await A().post(`/parties/${company.id}/booking-users`, { phone: solo.phone, name: 'Buyer' }).expect(201);
      expect((await ctx.prisma.refreshToken.findUniqueOrThrow({ where: { id: soloRefresh } })).revokedAt).not.toBeNull();
      expect((await A().get(`/parties/${company.id}/booking-users`).expect(200)).body).toHaveLength(2);

      await C(signed.accessToken).get('/booking/orders').expect(200);
      await A().post(`/parties/${company.id}/booking-users/${linked.id}/remove`).expect(200);
      // A removed login stops at once, not when its session runs out.
      await C(signed.accessToken).get('/booking/orders').expect(401);
      await C(signed.accessToken).post('/booking/quotes', quoteBody()).expect(401);
      await A().post(`/parties/${company.id}/booking-users/${linked.id}/remove`).expect(404);
      const later = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body.devCode;
      // The number is free again: it may sign up as an individual.
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: later }).expect(400);
    });

    it('reactivating a suspended customer reopens its logins, but not one switched off on its own', async () => {
      const company = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZO' });
      const [kept, off] = [phone(), phone()];
      const keptLogin = (await A().post(`/parties/${company.id}/booking-users`, { phone: kept, name: 'Store manager' }).expect(201)).body;
      const offLogin = (await A().post(`/parties/${company.id}/booking-users`, { phone: off, name: 'Left the company' }).expect(201)).body;
      await A().patch(`/users/${offLogin.id}`, { active: false }).expect(200);
      const activeOf = async (id: string) => (await ctx.prisma.user.findUniqueOrThrow({ where: { id } })).active;

      // Suspended: every login is closed, and none can be switched on around the suspension.
      await A().post(`/parties/${company.id}/status`, { status: 'SUSPENDED' }).expect(201);
      expect([await activeOf(keptLogin.id), await activeOf(offLogin.id)]).toEqual([false, false]);
      expect((await A().patch(`/users/${keptLogin.id}`, { active: true }).expect(409)).body.code).toBe('PARTY_SUSPENDED');

      // Active again: the login the suspension closed signs in; the one staff switched off stays off.
      await A().post(`/parties/${company.id}/status`, { status: 'ACTIVE' }).expect(201);
      expect([await activeOf(keptLogin.id), await activeOf(offLogin.id)]).toEqual([true, false]);
      const code = (await ctx.api().post('/booking/auth/otp/request', { phone: kept }).expect(200)).body.devCode;
      await ctx.api().post('/booking/auth/otp/verify', { phone: kept, code }).expect(200);
      expect((await ctx.api().post('/booking/auth/otp/request', { phone: off }).expect(200)).body.devCode).toBeUndefined();

      // Switched on by hand afterwards, it is an ordinary login again and follows the next suspension both ways.
      await A().patch(`/users/${offLogin.id}`, { active: true }).expect(200);
      await A().post(`/parties/${company.id}/status`, { status: 'SUSPENDED' }).expect(201);
      await A().post(`/parties/${company.id}/status`, { status: 'ACTIVE' }).expect(201);
      expect(await activeOf(offLogin.id)).toBe(true);
    });

    it('erases a customer only with no open bookings, and exports what it holds', async () => {
      const c = await signUp();
      const { order } = await book(c.token);
      await C(c.token).post('/booking/quotes', quoteBody()).expect(200); // an unbooked quote
      const exported = (await A().get(`/parties/${c.user.partyId}/export`).expect(200)).body;
      expect(exported.orders).toEqual([expect.objectContaining({ orderNo: order.orderNo, pickupAddress: expect.stringContaining('Peenya') })]);
      expect(exported.logins).toEqual([expect.objectContaining({ phone: c.phone, role: 'CUSTOMER' })]);

      expect((await A().post(`/parties/${c.user.partyId}/anonymise`).expect(422)).body.code).toBe('HAS_OPEN_ORDERS');
      await C(c.token).post(`/booking/orders/${order.id}/cancel`).expect(200);
      await A().post(`/parties/${c.user.partyId}/anonymise`).expect(201);
      expect(await ctx.prisma.quote.count({ where: { customerId: c.user.partyId, orderId: null } })).toBe(0);
      expect((await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).consigneePhone).toBeNull();
      expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: c.user.id } })).active).toBe(false);
      // The number is free; signing up with it again makes a new account.
      const code = (await ctx.api().post('/booking/auth/otp/request', { phone: c.phone }).expect(200)).body.devCode;
      const fresh = (await ctx.api().post('/booking/auth/otp/verify', { phone: c.phone, code, termsVersion: 'v1' }).expect(200)).body;
      expect(fresh.user.partyId).not.toBe(c.user.partyId);
    });
  });

  describe('cash orders', () => {
    /** A booked cash order assigned to an owner-driver's Tata Ace at a hire price of ₹400. */
    async function cashTrip() {
      const c = await signUp();
      const { q, order } = await book(c.token);
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const assigned = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(201)).body;
      const driver = C(await ctx.tokenForParty(owner.id));
      return { c, q, order, owner, vehicle, tripId: assigned.trip.id as string, driver };
    }

    const move = async (driver: ReturnType<Ctx['api']>, tripId: string, statuses: string[]) => {
      for (const to of statuses) await driver.post(`/trips/${tripId}/transition`, { to }).expect(201);
    };

    async function deliver(t: Awaited<ReturnType<typeof cashTrip>>) {
      await move(t.driver, t.tripId, ['IN_TRANSIT', 'AT_DROP', 'UNLOADED']);
      const otp = (await t.driver.post(`/trips/${t.tripId}/pod/otp`).expect(201)).body;
      await t.driver.post(`/trips/${t.tripId}/pod`, { receiverName: 'Ravi', otp: otp.devCode }).expect(201);
      await A().post(`/trips/${t.tripId}/pod/verify`, { approve: true }).expect(201);
    }

    const driverCashBalance = async (driverId: string) => {
      const rows = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'DRIVER_CASH', partyId: driverId }, _sum: { debitPaise: true, creditPaise: true } });
      return (rows._sum.debitPaise ?? 0) - (rows._sum.creditPaise ?? 0);
    };

    it('has the driver collect the invoice amount, nets it in the settlement, and marks the invoice paid', async () => {
      const t = await cashTrip();
      const due = (await t.driver.get(`/trips/${t.tripId}/cash`).expect(200)).body;
      expect(due).toMatchObject({ paymentMode: 'CASH', toCollectPaise: t.q.totalPayablePaise, collection: null });
      // Another driver cannot see or record it.
      const stranger = await world.ownerDriver();
      await C(await ctx.tokenForParty(stranger.id)).get(`/trips/${t.tripId}/cash`).expect(404);

      expect((await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 100_00 }).expect(409)).body.code).toBe('TRIP_NOT_COLLECTABLE');
      // Not at pickup either: the trip can still be cancelled there.
      await move(t.driver, t.tripId, ['AT_PICKUP']);
      expect((await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 100_00 }).expect(409)).body.code).toBe('TRIP_NOT_COLLECTABLE');
      await move(t.driver, t.tripId, ['LOADED']);
      expect((await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: due.toCollectPaise + 1 }).expect(422)).body.code).toBe('CASH_OVER_DUE');
      const collected = (await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: due.toCollectPaise }).expect(201)).body;
      expect(collected).toEqual({ id: expect.any(String), amountPaise: due.toCollectPaise, mode: 'CASH', collectedAt: expect.any(String) });
      const seen = (await t.driver.get(`/trips/${t.tripId}/cash`).expect(200)).body;
      expect(seen.collection).toEqual({ amountPaise: due.toCollectPaise, mode: 'CASH', collectedAt: collected.collectedAt });
      expect((await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 1 }).expect(409)).body.code).toBe('ALREADY_COLLECTED');
      expect((await t.driver.get('/cash/me').expect(200)).body).toMatchObject({ heldPaise: due.toCollectPaise, atLimit: false });
      expect((await C(t.c.token).get(`/booking/orders/${t.order.id}/receipt`).expect(200)).body).toMatchObject({ kind: 'PROVISIONAL', paidInCashPaise: due.toCollectPaise });

      await deliver(t);
      // ₹400 hire, under the TDS threshold, no advances: all of it is taken from the cash the driver holds.
      const draft = (await F().post(`/trips/${t.tripId}/settlement`).expect(201)).body;
      expect(draft).toMatchObject({ grossPaise: 400_00, tdsPaise: 0, cashNettedPaise: 400_00, netPayablePaise: 0 });
      await A().post(`/settlements/${draft.id}/approve`).expect(201);
      const left = due.toCollectPaise - 400_00;
      expect((await A().get(`/cash/drivers/${t.owner.id}`).expect(200)).body).toMatchObject({ heldPaise: left });
      expect(await driverCashBalance(t.owner.id)).toBe(left);

      const invoice = (await F().post(`/trips/${t.tripId}/invoice`).expect(201)).body;
      expect(invoice).toMatchObject({ totalPaise: due.toCollectPaise, status: 'PAID' });
      const receipt = (await C(t.c.token).get(`/booking/orders/${t.order.id}/receipt`).expect(200)).body;
      expect(receipt).toMatchObject({ kind: 'INVOICE', invoiceNo: invoice.invoiceNo, status: 'PAID', totalPaise: due.toCollectPaise, paidInCashPaise: due.toCollectPaise });
      const receivable = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'CUSTOMER_RECEIVABLE', partyId: t.c.user.partyId }, _sum: { debitPaise: true, creditPaise: true } });
      expect((receivable._sum.debitPaise ?? 0) - (receivable._sum.creditPaise ?? 0)).toBe(0);
      expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);

      // The rest is deposited, never more than is held.
      expect((await F().post('/cash/deposits', { driverId: t.owner.id, amountPaise: left + 1, mode: 'CASH' }).expect(422)).body.code).toBe('DEPOSIT_EXCEEDS_HELD');
      await ctx.api((await ctx.staff('OPS')).token).post('/cash/deposits', { driverId: t.owner.id, amountPaise: left, mode: 'CASH' }).expect(403);
      await F().post('/cash/deposits', { driverId: t.owner.id, amountPaise: left, mode: 'UPI', reference: 'UPI-1' }).expect(201);
      expect((await t.driver.get('/cash/me').expect(200)).body.heldPaise).toBe(0);
      expect(await driverCashBalance(t.owner.id)).toBe(0);
    });

    it("shows the amount to collect to the driver, not to the driver's agency", async () => {
      const c = await signUp();
      const { order } = await book(c.token);
      const agency = await world.agency();
      const driver = await world.agencyDriver(agency.id);
      const vehicle = await world.vehicle(agency.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
      const trip = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: driver.id, hirePricePaise: 400_00 }).expect(201)).body.trip;
      await C(await ctx.tokenForParty(agency.id)).get(`/trips/${trip.id}/cash`).expect(404);
      await C(await ctx.tokenForParty(agency.id)).post(`/trips/${trip.id}/cash`, { amountPaise: 1 }).expect(404);
      expect((await C(await ctx.tokenForParty(driver.id)).get(`/trips/${trip.id}/cash`).expect(200)).body.toCollectPaise).toBeGreaterThan(0);
    });

    it('takes only the rest of a part-cash invoice when it is paid', async () => {
      const t = await cashTrip();
      await move(t.driver, t.tripId, ['AT_PICKUP', 'LOADED']);
      await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 100_00 }).expect(201);
      await deliver(t);
      const invoice = (await F().post(`/trips/${t.tripId}/invoice`).expect(201)).body;
      expect(invoice.status).toBe('ISSUED');
      await F().post(`/invoices/${invoice.id}/pay`, { reference: 'NEFT-9' }).expect(201);
      const bank = await ctx.prisma.ledgerEntry.findFirstOrThrow({ where: { tripId: t.tripId, account: 'BANK', memo: { contains: invoice.invoiceNo } } });
      expect(bank.debitPaise).toBe(invoice.totalPaise - 100_00);
      expect((await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 1 }).expect(409)).body.code).toBe('ALREADY_COLLECTED');
      // Credit orders take no cash.
      const credit = await world.assigned();
      expect((await A().post(`/trips/${credit.trip.id}/cash`, { amountPaise: 1 }).expect(422)).body.code).toBe('NOT_CASH_ORDER');
    });

    it('refuses new cash orders to a driver at the cash limit until they deposit', async () => {
      const t = await cashTrip();
      await move(t.driver, t.tripId, ['AT_PICKUP', 'LOADED']);
      await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: 300_00 }).expect(201);
      await deliver(t);
      await A().put('/settings/cash', { value: { driverCashLimitPaise: 300_00 } }).expect(200);
      await A().put('/settings/cash', { value: { driverCashLimitPaise: -1 } }).expect(422);
      expect((await A().get('/cash/drivers').expect(200)).body).toEqual(expect.arrayContaining([expect.objectContaining({ heldPaise: 300_00, atLimit: true })]));

      const next = await signUp();
      const { order } = await book(next.token);
      const refused = await A().post(`/orders/${order.id}/assign`, { vehicleId: t.vehicle.id, driverId: t.owner.id, hirePricePaise: 400_00 }).expect(422);
      expect(refused.body.code).toBe('CASH_LIMIT');
      await F().post('/cash/deposits', { driverId: t.owner.id, amountPaise: 1_00, mode: 'CASH' }).expect(201);
      await A().post(`/orders/${order.id}/assign`, { vehicleId: t.vehicle.id, driverId: t.owner.id, hirePricePaise: 400_00 }).expect(201);
      await A().put('/settings/cash', { value: { driverCashLimitPaise: 10_000_00 } }).expect(200);
    });

    it('never counts the same cash twice when deposits and an approval race', async () => {
      const t = await cashTrip();
      await move(t.driver, t.tripId, ['AT_PICKUP', 'LOADED']);
      const cash = t.q.totalPayablePaise;
      expect(cash).toBeGreaterThan(400_00);
      await t.driver.post(`/trips/${t.tripId}/cash`, { amountPaise: cash }).expect(201);
      await deliver(t);
      const draft = (await F().post(`/trips/${t.tripId}/settlement`).expect(201)).body;
      expect(draft.cashNettedPaise).toBe(400_00);

      const results = await Promise.all([
        A().post(`/settlements/${draft.id}/approve`),
        F().post('/cash/deposits', { driverId: t.owner.id, amountPaise: cash, mode: 'CASH' }),
        F().post('/cash/deposits', { driverId: t.owner.id, amountPaise: cash, mode: 'CASH' }),
      ]);
      expect(results[0].status).toBe(201);
      const deposits = results.slice(1).map((r) => r.status).sort();
      expect(deposits.filter((s) => s === 201).length).toBeLessThanOrEqual(1);
      expect(deposits.every((s) => s === 201 || s === 422)).toBe(true);

      const held = (await A().get(`/cash/drivers/${t.owner.id}`).expect(200)).body.heldPaise;
      expect(held).toBeGreaterThanOrEqual(0);
      expect(await driverCashBalance(t.owner.id)).toBe(held);
      const approved = await ctx.prisma.settlement.findUniqueOrThrow({ where: { id: draft.id } });
      const deposited = (await ctx.prisma.cashDeposit.aggregate({ where: { driverId: t.owner.id }, _sum: { amountPaise: true } }))._sum.amountPaise ?? 0;
      expect(approved.cashNettedPaise + deposited + held).toBe(cash);
      expect(approved.grossPaise).toBe(approved.tdsPaise + approved.advancesPaise + approved.cashNettedPaise + approved.netPayablePaise);
      expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
    });

    it('lets the console book a cash order too', async () => {
      const customer = await world.customer();
      const cash = await world.order(customer.id, { paymentMode: 'CASH' });
      expect(cash.paymentMode).toBe('CASH');
      expect((await world.order(customer.id)).paymentMode).toBe('CREDIT');
      await A().post('/orders', { paymentMode: 'CHEQUE' }).expect(400);
    });
  });

  describe('limits from the settings (L46)', () => {
    it('allows as many helpers as the settings say', async () => {
      const { token } = await signUp();
      await A().put('/settings/fares', { value: { maxHelpers: 2 } }).expect(200);
      try {
        expect((await C(token).post('/booking/quotes', quoteBody({ helpers: 3 })).expect(422)).body.code).toBe('TOO_MANY_HELPERS');
        await C(token).post('/booking/quotes', quoteBody({ helpers: 2 })).expect(200);
        await A().put('/settings/fares', { value: { maxHelpers: 8 } }).expect(200);
        await C(token).post('/booking/quotes', quoteBody({ helpers: 8 })).expect(200);
      } finally {
        await A().put('/settings/fares', { value: { maxHelpers: 6 } }).expect(200);
      }
    });
  });
});
