import { Ctx, World, inDays, phone, start } from './helpers';

/** Customer help desk: tickets with the 48-hour and one-month clocks, and damage and loss claims (L23). */
describe('help desk', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;

  const A = () => ctx.api(admin.token);
  const C = (token: string) => ctx.api(token);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
  const PEENYA = { lat: 13.0285, lng: 77.5197 };
  const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
  const HOUR = 3_600_000;

  async function signUp() {
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1' }).expect(200)).body;
    return { phone: ph, token: t.accessToken as string, partyId: t.user.partyId as string };
  }

  /** A booking by the customer, carried to the drop and delivered with a shortage noted. */
  async function delivered(c: { token: string }, opts: { declaredValueRupees?: number; carrierRisk?: boolean; deliver?: boolean } = {}) {
    const extra = opts.declaredValueRupees != null ? { declaredValueRupees: opts.declaredValueRupees, carrierRisk: !!opts.carrierRisk } : {};
    const q = (await C(c.token).post('/booking/quotes', {
      serviceType: 'CITY_ON_DEMAND', weightKg: 300, vehicleType: 'TATA_ACE', pickupLat: PEENYA.lat, pickupLng: PEENYA.lng, pickupPincode: '560058',
      dropLat: MALLESWARAM.lat, dropLng: MALLESWARAM.lng, dropPincode: '560003', ...extra,
    }).expect(200)).body;
    const order = (await C(c.token).post('/booking/orders', {
      quoteId: q.quoteId, pickupName: 'Asha', pickupAddress: 'Peenya', dropName: 'Ravi', dropAddress: 'Sampige Road', material: 'Glassware', goodsAccepted: 'v1', confirmDuplicate: true, ...extra,
    }).expect(201)).body;
    const owner = await world.ownerDriver();
    const vehicle = await world.vehicle(owner.id, { over: { vehicleType: 'TATA_ACE', gvwKg: 2500 } });
    const tripId = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: 400_00 }).expect(201)).body.trip.id as string;
    const D = C(await ctx.tokenForParty(owner.id));
    if (opts.deliver !== false) {
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await D.post(`/trips/${tripId}/transition`, { to }).expect(201);
      const photo = (await D.upload(`/files?tripId=${tripId}`, png, 'pod.png').expect(201)).body;
      await D.post(`/trips/${tripId}/pod`, { receiverName: 'Ravi', fileIds: [photo.id], shortageNote: 'Two glasses broken in box 3' }).expect(201);
    }
    return { q, order, tripId, owner, D };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityOnDemand: true } }).expect(200);
    await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'Urban', pincodes: ['560'] }).expect(201);
    await A().post('/fare-rules', {
      cityId: blr.id, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00,
      perMinPaise: 2_00, minFarePaise: 300_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00, validFrom: inDays(-30),
    }).expect(201);
    await A().put('/settings/bookingRules', { value: { riskRateBps: 50 } }).expect(200);
    await A().put('/settings/company', { value: { grievanceOfficerName: 'R. Iyer', grievanceOfficerEmail: 'grievance@example.com' } }).expect(200);
  });
  afterAll(() => ctx.close());

  describe('tickets', () => {
    it('takes a complaint about a booking with photos, sets the clocks and tells the customer', async () => {
      const c = await signUp();
      const { order } = await delivered(c, { deliver: false });
      const photo = (await C(c.token).upload('/booking/files', png, 'driver.png').expect(201)).body;
      const before = Date.now();
      const t = (await C(c.token).post('/booking/tickets', { category: 'DRIVER_CONDUCT', orderId: order.id, description: 'The driver was rude and asked for extra money.', fileIds: [photo.id] }).expect(201)).body;
      expect(t).toMatchObject({ ticketNo: expect.stringMatching(/^TKT\//), status: 'OPEN', category: 'DRIVER_CONDUCT', channel: 'APP', subject: 'The driver was rude and asked for extra money.', order: { orderNo: order.orderNo }, overdue: null, claim: null });
      expect(new Date(t.ackDueAt).getTime() - before).toBeGreaterThanOrEqual(48 * HOUR - 5000);
      expect(new Date(t.ackDueAt).getTime() - before).toBeLessThanOrEqual(48 * HOUR + 5000);
      expect(Math.round((new Date(t.resolveDueAt).getTime() - new Date(t.ackDueAt).getTime()) / HOUR)).toBe(30 * 24 - 48);
      expect(t.messages).toEqual([expect.objectContaining({ side: 'CUSTOMER', fileIds: [photo.id] })]);
      expect(ctx.notifier.sent.filter((m) => m.to === c.phone && m.kind === 'TICKET_RECEIVED')).toEqual([expect.objectContaining({ message: expect.stringContaining(t.ticketNo) })]);

      // Their list and the ticket; nobody else's.
      expect((await C(c.token).get('/booking/tickets').expect(200)).body).toMatchObject({ total: 1, items: [{ id: t.id, status: 'OPEN' }], grievanceOfficer: { name: 'R. Iyer' } });
      const other = await signUp();
      await C(other.token).get(`/booking/tickets/${t.id}`).expect(404);
      await C(other.token).post(`/booking/tickets/${t.id}/messages`, { body: 'hello' }).expect(404);
      await C(other.token).post('/booking/tickets', { category: 'DELAY', orderId: order.id, description: 'Not my booking but let me try.' }).expect(404);
      // The customer opens the photo through the ticket; others cannot, and staff notes' files stay hidden.
      const got = await C(c.token).get(`/booking/tickets/${t.id}/files/${photo.id}`).expect(200);
      expect(got.headers['content-type']).toBe('image/png');
      await C(other.token).get(`/booking/tickets/${t.id}/files/${photo.id}`).expect(404);
      await C(c.token).get(`/files/${photo.id}`).expect(403);
      const staffPhoto = (await A().upload('/files', png, 'note.png').expect(201)).body;
      await A().post(`/tickets/${t.id}/messages`, { body: 'Internal: driver photo from the depot.', internal: true, fileIds: [staffPhoto.id] }).expect(201);
      await C(c.token).get(`/booking/tickets/${t.id}/files/${staffPhoto.id}`).expect(404);
      // Someone else's file cannot be attached.
      expect((await C(other.token).post('/booking/tickets', { category: 'OTHER', description: 'Here is a photo for you.', fileIds: [photo.id] }).expect(422)).body.code).toBe('BAD_FILE');
    });

    it('asks for the booking when the complaint is about one, and for the amount on a claim', async () => {
      const c = await signUp();
      expect((await C(c.token).post('/booking/tickets', { category: 'FARE_DISPUTE', description: 'I was charged too much for my trip.' }).expect(422)).body.code).toBe('ORDER_REQUIRED');
      const general = (await C(c.token).post('/booking/tickets', { category: 'OTHER', subject: 'GST invoice', description: 'Please send invoices to my office email.' }).expect(201)).body;
      expect(general).toMatchObject({ subject: 'GST invoice', order: null });
      const { order } = await delivered(c);
      expect((await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: order.id, description: 'Two glasses arrived broken.' }).expect(422)).body.code).toBe('CLAIM_AMOUNT_REQUIRED');
      expect((await C(c.token).post('/booking/tickets', { category: 'DELAY', orderId: order.id, description: 'The truck came an hour late.', claimedRupees: 100 }).expect(422)).body.code).toBe('NOT_A_CLAIM');
      await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'short' }).expect(400);
    });

    it('is acknowledged by a staff reply, keeps internal notes from the customer, and resolves', async () => {
      const c = await signUp();
      const { order } = await delivered(c, { deliver: false });
      const t = (await C(c.token).post('/booking/tickets', { category: 'LOST_ITEM', orderId: order.id, description: 'I left my phone charger in the truck cabin.' }).expect(201)).body;
      const ops = await ctx.staff('OPS');
      const O = ctx.api(ops.token);
      expect((await O.get('/tickets?status=OPEN').expect(200)).body.items.map((x: { id: string }) => x.id)).toContain(t.id);
      await O.post(`/tickets/${t.id}/messages`, { body: 'Driver says he has it; check his number.', internal: true }).expect(201);
      expect((await O.get(`/tickets/${t.id}`).expect(200)).body.status).toBe('OPEN'); // a note does not acknowledge
      const replied = (await O.post(`/tickets/${t.id}/messages`, { body: 'We found it. The driver will drop it tomorrow.' }).expect(201)).body;
      expect(replied).toMatchObject({ status: 'ACKNOWLEDGED', acknowledgedAt: expect.any(String) });
      const seen = (await C(c.token).get(`/booking/tickets/${t.id}`).expect(200)).body;
      expect(seen.messages.map((m: { side: string }) => m.side)).toEqual(['CUSTOMER', 'STAFF']);
      expect(JSON.stringify(seen)).not.toContain('check his number');
      expect(ctx.notifier.sent.filter((m) => m.to === c.phone && m.kind === 'TICKET_REPLY')).toHaveLength(1);

      await C(c.token).post(`/booking/tickets/${t.id}/messages`, { body: 'Thank you, tomorrow evening is fine.' }).expect(201);
      await O.post(`/tickets/${t.id}/resolve`, { resolution: 'no' }).expect(400);
      const done = (await O.post(`/tickets/${t.id}/resolve`, { resolution: 'Charger returned to the customer on 5 Dec.' }).expect(201)).body;
      expect(done).toMatchObject({ status: 'RESOLVED', resolution: 'Charger returned to the customer on 5 Dec.' });
      expect((await O.post(`/tickets/${t.id}/resolve`, { resolution: 'Again, resolved twice.' }).expect(409)).body.code).toBe('TICKET_RESOLVED');
      expect((await C(c.token).post(`/booking/tickets/${t.id}/messages`, { body: 'one more thing' }).expect(409)).body.code).toBe('TICKET_RESOLVED');

      // Not satisfied: reopened, with the resolve clock still running; then closed by the customer.
      const reopened = (await C(c.token).post(`/booking/tickets/${t.id}/reopen`, { body: 'It never arrived.' }).expect(201)).body;
      expect(reopened).toMatchObject({ status: 'ACKNOWLEDGED', resolution: null, resolveDueAt: t.resolveDueAt });
      await O.post(`/tickets/${t.id}/resolve`, { resolution: 'Delivered by hand on 6 Dec, signed for.' }).expect(201);
      expect((await C(c.token).post(`/booking/tickets/${t.id}/close`).expect(201)).body.status).toBe('CLOSED');
      expect((await C(c.token).post(`/booking/tickets/${t.id}/reopen`, { body: 'again' }).expect(409)).body.code).toBe('NOT_RESOLVED');
      expect((await C(c.token).post(`/booking/tickets/${t.id}/messages`, { body: 'one more thing' }).expect(409)).body.code).toBe('TICKET_CLOSED');
    });

    it('lets a ticket be reopened only for a while after it was resolved', async () => {
      const c = await signUp();
      const t = (await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'Please change my account name.' }).expect(201)).body;
      await A().post(`/tickets/${t.id}/resolve`, { resolution: 'Name changed as asked.' }).expect(201);
      await ctx.prisma.ticket.update({ where: { id: t.id }, data: { resolvedAt: new Date(Date.now() - 15 * 24 * HOUR) } });
      expect((await C(c.token).post(`/booking/tickets/${t.id}/reopen`, { body: 'Still wrong.' }).expect(409)).body.code).toBe('REOPEN_CLOSED');
    });

    it('raises an alert for each clock that runs out, and lists overdue tickets', async () => {
      const c = await signUp();
      const late = (await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'Nobody answered me yet.' }).expect(201)).body;
      const slow = (await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'Answered but never fixed.' }).expect(201)).body;
      await A().post(`/tickets/${slow.id}/acknowledge`).expect(201);
      await ctx.prisma.ticket.update({ where: { id: late.id }, data: { ackDueAt: new Date(Date.now() - HOUR) } });
      await ctx.prisma.ticket.update({ where: { id: slow.id }, data: { resolveDueAt: new Date(Date.now() - HOUR) } });
      await A().post('/alerts/scan').expect(201);
      const alerts = (await A().get('/alerts?status=OPEN&pageSize=200').expect(200)).body.items.filter((a: { subjectType: string }) => a.subjectType === 'TICKET');
      expect(alerts.map((a: { type: string; subjectId: string }) => [a.type, a.subjectId]).sort()).toEqual([['TICKET_ACK_OVERDUE', late.id], ['TICKET_RESOLVE_OVERDUE', slow.id]].sort());
      await A().post('/alerts/scan').expect(201); // once each
      expect((await A().get('/alerts?status=OPEN&pageSize=200').expect(200)).body.items.filter((a: { subjectType: string }) => a.subjectType === 'TICKET')).toHaveLength(2);
      expect((await A().get('/tickets?overdue=ACK').expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([late.id]);
      expect((await A().get(`/tickets?overdue=ANY&customerId=${c.partyId}`).expect(200)).body.total).toBe(2);
      expect((await C(c.token).get(`/booking/tickets/${late.id}`).expect(200)).body.overdue).toBe('ACK');
      // The overdue and status filters both apply: an acknowledged ticket is never late for acknowledgement.
      await ctx.prisma.ticket.update({ where: { id: slow.id }, data: { ackDueAt: new Date(Date.now() - HOUR) } });
      expect((await A().get(`/tickets?overdue=ACK&status=ACKNOWLEDGED&customerId=${c.partyId}`).expect(200)).body.total).toBe(0);
      expect((await A().get(`/tickets?overdue=RESOLVE&status=ACKNOWLEDGED&customerId=${c.partyId}`).expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([slow.id]);
      // Resolved, then reopened while still past its date: the alert is raised again.
      await A().post(`/tickets/${slow.id}/resolve`, { resolution: 'Fixed the address on file.' }).expect(201);
      await C(c.token).post(`/booking/tickets/${slow.id}/reopen`, { body: 'It is still wrong.' }).expect(201);
      await A().post('/alerts/scan').expect(201);
      const again = (await A().get('/alerts?pageSize=200').expect(200)).body.items.filter((a: { type: string; subjectId: string }) => a.type === 'TICKET_RESOLVE_OVERDUE' && a.subjectId === slow.id);
      expect(again).toHaveLength(2);
      // Its acknowledgement date has passed too, but it was acknowledged: no acknowledgement alert.
      expect((await A().get('/alerts?pageSize=200').expect(200)).body.items.filter((a: { type: string; subjectId: string }) => a.type === 'TICKET_ACK_OVERDUE' && a.subjectId === slow.id)).toHaveLength(0);
    });

    it('takes a complaint by phone for a customer, and keeps the desk to staff', async () => {
      const c = await signUp();
      const own = (await A().upload('/files', png, 'call-notes.png').expect(201)).body;
      const theirs = (await C(c.token).upload('/booking/files', png, 'receipt.png').expect(201)).body;
      const stranger = (await C((await signUp()).token).upload('/booking/files', png, 'other.png').expect(201)).body;
      const desc = 'Customer called about a refund for a cancelled booking.';
      expect((await A().post('/tickets', { customerId: c.partyId, channel: 'PHONE', category: 'OTHER', description: desc, fileIds: [stranger.id] }).expect(422)).body.code).toBe('BAD_FILE');
      const t = (await A().post('/tickets', { customerId: c.partyId, channel: 'PHONE', category: 'OTHER', description: desc, fileIds: [own.id, theirs.id] }).expect(201)).body;
      // Taken on the phone, the call itself is the acknowledgement; staff get the staff view.
      expect(t).toMatchObject({ channel: 'PHONE', status: 'ACKNOWLEDGED', partyId: c.partyId, messages: [expect.objectContaining({ side: 'STAFF', internal: false })] });
      expect(t.acknowledgedAt).toBeTruthy();
      expect((await A().post(`/tickets/${t.id}/messages`, { body: 'Attaching the other file.', fileIds: [stranger.id] }).expect(422)).body.code).toBe('BAD_FILE');
      await A().post(`/tickets/${t.id}/messages`, { body: 'Receipt the customer sent earlier.', fileIds: [theirs.id] }).expect(201);
      expect((await C(c.token).get('/booking/tickets').expect(200)).body.total).toBe(1);
      expect((await C(c.token).get(`/booking/tickets/${t.id}`).expect(200)).body.grievanceOfficer).toMatchObject({ name: 'R. Iyer' });
      await C(c.token).get('/tickets').expect(403);
      const driver = await world.ownerDriver();
      await C(await ctx.tokenForParty(driver.id)).get('/tickets').expect(403);
      await C(await ctx.tokenForParty(driver.id)).post('/booking/tickets', { category: 'OTHER', description: 'A driver trying the customer desk.' }).expect(403);
      // Assigning goes to a desk login only.
      const ops = await ctx.staff('OPS');
      expect((await A().post(`/tickets/${t.id}/assign`, { userId: ops.id }).expect(201)).body.assignedToId).toBe(ops.id);
      const supply = await ctx.staff('SUPPLY');
      expect((await A().post(`/tickets/${t.id}/assign`, { userId: supply.id }).expect(422)).body.code).toBe('NOT_STAFF');
    });
  });

  describe('damage and loss claims', () => {
    it('caps a claim at the liability, settles it to the ledger, and recovers part from the supplier', async () => {
      const c = await signUp();
      const { order, tripId } = await delivered(c);
      const photo = (await C(c.token).upload('/booking/files', png, 'broken.png').expect(201)).body;
      const t = (await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: order.id, description: 'Two boxes of glasses arrived broken.', claimedRupees: 50_000, fileIds: [photo.id] }).expect(201)).body;
      const cap = order.pricePaise * 10;
      expect(t.claim).toMatchObject({ status: 'SUBMITTED', claimedPaise: 50_000_00, capPaise: cap, carrierRisk: false });
      expect((await C(c.token).post('/booking/tickets', { category: 'LOSS', orderId: order.id, description: 'And a box is missing too.', claimedRupees: 100 }).expect(409)).body.code).toBe('CLAIM_EXISTS');

      // A ticket with an undecided claim cannot be resolved.
      expect((await A().post(`/tickets/${t.id}/resolve`, { resolution: 'Closing it now.' }).expect(409)).body.code).toBe('CLAIM_UNDECIDED');
      const finance = await ctx.staff('FINANCE');
      const F = ctx.api(finance.token);
      expect((await F.post(`/tickets/${t.id}/claim/decide`, { approvedPaise: cap + 1, note: 'Full value as asked.' }).expect(422)).body).toMatchObject({ code: 'BAD_DECISION', details: { capPaise: cap } });
      expect((await F.post(`/tickets/${t.id}/claim/decide`, { approvedPaise: cap + 1, note: 'Above the cap, finance.', aboveCap: true }).expect(403)).body.code).toBe('ADMIN_ONLY');
      await ctx.api((await ctx.staff('OPS')).token).post(`/tickets/${t.id}/claim/decide`, { approvedPaise: cap, note: 'Ops cannot decide.' }).expect(403);
      const decided = (await F.post(`/tickets/${t.id}/claim/decide`, { approvedPaise: cap, note: 'Limited to ten times the freight: no higher value declared.' }).expect(201)).body;
      expect(decided).toMatchObject({ status: 'ACKNOWLEDGED', claim: { status: 'PART_APPROVED', approvedPaise: cap } });
      expect((await F.post(`/tickets/${t.id}/claim/decide`, { approvedPaise: 0, note: 'Changed my mind.' }).expect(409)).body.code).toBe('CLAIM_DECIDED');

      // Whoever approved it does not pay it.
      expect((await F.post(`/tickets/${t.id}/claim/settle`, { mode: 'BANK', reference: 'NEFT123' }).expect(403)).body.code).toBe('MAKER_CHECKER');
      // Paid by bank; part taken back from the supplier's settlement, never more than it can absorb (the ₹400 hire
      // less the ₹50 already deducted for the shortage).
      await A().post(`/trips/${tripId}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'SHORTAGE', amountPaise: 50_00, note: 'Two glasses short' }).expect(201);
      expect((await A().post(`/tickets/${t.id}/claim/settle`, { mode: 'BANK', reference: 'NEFT123', recoverPaise: cap + 1 }).expect(422)).body.code).toBe('BAD_RECOVERY');
      expect((await A().post(`/tickets/${t.id}/claim/settle`, { mode: 'BANK', reference: 'NEFT123', recoverPaise: 350_01 }).expect(422)).body).toMatchObject({ code: 'BAD_RECOVERY', details: { maxPaise: 350_00 } });
      const settled = (await A().post(`/tickets/${t.id}/claim/settle`, { mode: 'BANK', reference: 'NEFT123', recoverPaise: 100_00 }).expect(201)).body;
      expect(settled.claim).toMatchObject({ status: 'SETTLED', recoveredPaise: 100_00, paidMode: 'BANK', paidReference: 'NEFT123' });
      expect((await A().post(`/tickets/${t.id}/claim/settle`, { mode: 'BANK' }).expect(409)).body.code).toBe('CLAIM_NOT_APPROVED');
      const ledger = await ctx.prisma.ledgerEntry.findMany({ where: { memo: { contains: t.ticketNo } } });
      expect(ledger.filter((l) => l.account === 'CLAIMS_EXPENSE').reduce((s, l) => s + l.debitPaise, 0)).toBe(cap);
      expect(ledger.filter((l) => l.account === 'BANK').reduce((s, l) => s + l.creditPaise, 0)).toBe(cap);
      expect(await ctx.prisma.tripCharge.findFirstOrThrow({ where: { tripId, kind: 'DAMAGE_RECOVERY' } })).toMatchObject({ side: 'SUPPLIER', effect: 'DEDUCT', amountPaise: 100_00 });
      // The customer sees the outcome but not the recovery.
      const seen = (await C(c.token).get(`/booking/tickets/${t.id}`).expect(200)).body;
      expect(seen.claim).toMatchObject({ status: 'SETTLED', approvedPaise: cap });
      expect(seen.claim.recoveredPaise).toBeUndefined();
      await A().post(`/tickets/${t.id}/resolve`, { resolution: 'Claim paid by bank transfer.' }).expect(201);
    });

    it('uses the declared value under carrier\'s risk, and lets an admin go above the cap', async () => {
      const c = await signUp();
      const { order, tripId } = await delivered(c, { declaredValueRupees: 45_000, carrierRisk: true }); // under the e-way bill threshold
      const t = (await C(c.token).post('/booking/tickets', { category: 'LOSS', orderId: order.id, description: 'One carton never arrived.', claimedRupees: 60_000 }).expect(201)).body;
      expect(t.claim).toMatchObject({ capPaise: 45_000_00, declaredValueRupees: 45_000, carrierRisk: true });
      const decided = (await A().post(`/tickets/${t.id}/claim/decide`, { approvedPaise: 50_000_00, note: 'Goodwill above the declared value.', aboveCap: true }).expect(201)).body;
      expect(decided.claim).toMatchObject({ status: 'PART_APPROVED', approvedPaise: 50_000_00 });
      expect((await A().post(`/tickets/${t.id}/claim/decide`, { approvedPaise: 0, note: 'Again.' }).expect(409)).body.code).toBe('CLAIM_DECIDED');
      // ₹50,000 is above the daily cash cap (₹35,000): paid by bank instead.
      const F = ctx.api((await ctx.staff('FINANCE')).token);
      expect((await F.post(`/tickets/${t.id}/claim/settle`, { mode: 'CASH' }).expect(422)).body.code).toBe('CASH_CAP');
      // The trip is closed, so what is taken back from the supplier is booked as owed by them.
      await ctx.prisma.trip.update({ where: { id: tripId }, data: { status: 'CLOSED' } });
      expect((await F.post(`/tickets/${t.id}/claim/settle`, { mode: 'UPI', recoverPaise: 50_000_01 }).expect(422)).body.code).toBe('BAD_RECOVERY');
      await F.post(`/tickets/${t.id}/claim/settle`, { mode: 'UPI', reference: 'UPI-77', recoverPaise: 5_000_00 }).expect(201);
      const trip = await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
      const owed = await ctx.prisma.ledgerEntry.findMany({ where: { memo: { contains: `${t.ticketNo}: recoverable` } } });
      expect(owed.find((l) => l.account === 'SUPPLIER_RECOVERABLE')).toMatchObject({ debitPaise: 5_000_00, partyId: trip.supplierId });
      expect(owed.find((l) => l.account === 'CLAIMS_EXPENSE')).toMatchObject({ creditPaise: 5_000_00 });
      expect(await ctx.prisma.tripCharge.count({ where: { tripId, kind: 'DAMAGE_RECOVERY' } })).toBe(0);
    });

    it('takes one claim per booking even when the customer submits twice at once', async () => {
      const c = await signUp();
      const { order } = await delivered(c);
      const body = { category: 'DAMAGE', orderId: order.id, description: 'The table top is cracked.', claimedRupees: 1_500 };
      const answers = await Promise.all([C(c.token).post('/booking/tickets', body), C(c.token).post('/booking/tickets', body)]);
      expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await ctx.prisma.damageClaim.count({ where: { orderId: order.id } })).toBe(1);
    });

    it('keeps the claim window open for goods still on the road or lost', async () => {
      const c = await signUp();
      const { order, tripId, D } = await delivered(c, { deliver: false });
      for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT']) await D.post(`/trips/${tripId}/transition`, { to }).expect(201);
      await ctx.prisma.order.update({ where: { id: order.id }, data: { createdAt: new Date(Date.now() - 60 * 24 * HOUR) } });
      const t = (await C(c.token).post('/booking/tickets', { category: 'LOSS', orderId: order.id, description: 'The goods never arrived.', claimedRupees: 3_000 }).expect(201)).body;
      expect(t.claim.status).toBe('SUBMITTED');
    });

    it('refuses a claim before pickup or after the claim window, and allows a new one after a rejection', async () => {
      const c = await signUp();
      const early = await delivered(c, { deliver: false });
      expect((await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: early.order.id, description: 'Nothing picked up yet.', claimedRupees: 100 }).expect(422)).body.code).toBe('NOTHING_CARRIED');

      const old = await delivered(c);
      await ctx.prisma.pod.update({ where: { tripId: old.tripId }, data: { submittedAt: new Date(Date.now() - 40 * 24 * HOUR) } });
      expect((await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: old.order.id, description: 'Found it broken later.', claimedRupees: 100 }).expect(422)).body.code).toBe('CLAIM_WINDOW_CLOSED');

      const recent = await delivered(c);
      const first = (await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: recent.order.id, description: 'A chair leg is broken.', claimedRupees: 2_000 }).expect(201)).body;
      expect((await A().post(`/tickets/${first.id}/claim/decide`, { approvedPaise: 0, note: 'The photos show old damage.' }).expect(201)).body.claim.status).toBe('REJECTED');
      expect((await A().post(`/tickets/${first.id}/claim/settle`, { mode: 'BANK' }).expect(409)).body.code).toBe('CLAIM_NOT_APPROVED');
      await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: recent.order.id, description: 'New photos of the fresh break.', claimedRupees: 2_000 }).expect(201);
    });

    it('gives the customer a certificate of facts for their insurer', async () => {
      const c = await signUp();
      const { order } = await delivered(c);
      const photo = (await C(c.token).upload('/booking/files', png, 'broken.png').expect(201)).body;
      const t = (await C(c.token).post('/booking/tickets', { category: 'DAMAGE', orderId: order.id, description: 'Two glasses arrived broken.', claimedRupees: 500, fileIds: [photo.id] }).expect(201)).body;
      const cert = (await C(c.token).get(`/booking/tickets/${t.id}/certificate`).expect(200)).body;
      expect(cert).toMatchObject({
        customerPhotos: 1,
        ticketNo: t.ticketNo, category: 'DAMAGE', order: { orderNo: order.orderNo, material: 'Glassware', freightPaise: order.pricePaise },
        trip: { tripNo: expect.any(String), delivery: { receiverName: 'Ravi', shortageNote: 'Two glasses broken in box 3' }, photosOnRecord: 1 },
        liability: { capPaise: order.pricePaise * 10, carrierRisk: false }, claim: { claimedPaise: 500_00, status: 'SUBMITTED' },
      });
      await C((await signUp()).token).get(`/booking/tickets/${t.id}/certificate`).expect(404);
      expect((await A().get(`/tickets/${t.id}/claim/certificate`).expect(200)).body.ticketNo).toBe(t.ticketNo);
      const plain = (await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'Not a claim at all, a question.' }).expect(201)).body;
      await C(c.token).get(`/booking/tickets/${plain.id}/certificate`).expect(404);
    });
  });

  it('sets the clocks from the settings, defaulting to the law and kept to sane ranges (L46)', async () => {
    // The rule's limits are the defaults, not a ceiling in code: a changed rule needs no code (a second person approves).
    await A().put('/settings/helpdesk', { value: { ackHours: 721 } }).expect(422);
    await A().put('/settings/helpdesk', { value: { resolveDays: 366 } }).expect(422);
    await A().put('/settings/helpdesk', { value: { ackHours: 72 } }).expect(200);
    await A().put('/settings/helpdesk', { value: { ackHours: 24, resolveDays: 15 } }).expect(200);
    const c = await signUp();
    const t = (await C(c.token).post('/booking/tickets', { category: 'OTHER', description: 'Shorter clocks for this one.' }).expect(201)).body;
    expect(Math.round((new Date(t.ackDueAt).getTime() - new Date(t.createdAt).getTime()) / HOUR)).toBe(24);
    expect(Math.round((new Date(t.resolveDueAt).getTime() - new Date(t.createdAt).getTime()) / HOUR)).toBe(15 * 24);
    await A().put('/settings/helpdesk', { value: { ackHours: 48, resolveDays: 30 } }).expect(200);
  });
});
