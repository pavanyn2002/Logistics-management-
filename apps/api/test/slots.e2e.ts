import { localDate, localInstant, weekdayOf } from '../src/domain/slots';
import { SlotsService } from '../src/modules/slots';
import { Ctx, World, phone, start, uniq } from './helpers';

/** Delivery slots: templates per hub, the slots offered for an address, holds during checkout, orders and moves (PRD SLT-1 to SLT-4, task L28). */
describe('delivery slots', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let south: { id: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const JAYANAGAR = { lat: 12.93, lng: 77.58 };
  const BTM = { lat: 12.91, lng: 77.61 };
  const HEBBAL = { lat: 13.04, lng: 77.59 };

  /** Local (IST) dates: slots are planned by them. */
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const TODAY = () => day(0);
  const TOMORROW = () => day(1);
  const at = (date: string, hhmm: string) => localInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))).toISOString();

  const A = () => ctx.api(admin.token);
  const dbNow = async () => (await ctx.prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0].now.getTime();
  const code = (r: { body: { code: string } }) => r.body.code;

  async function merchant() {
    const customer = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    await A().post('/lane-rates', { customerId: customer.id, originCity: 'Bengaluru', destCity: 'Bengaluru', vehicleType: 'THREE_WHEELER', basis: 'PER_TRIP', ratePaise: 300_00, validFrom: new Date(Date.now() - 10 * 86_400_000).toISOString() }).expect(201);
    return customer as { id: string };
  }

  async function hub(ownerId: string, over: object = {}) {
    return (await A().post('/hubs', {
      ownerId, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', ...JAYANAGAR,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id], ...over,
    }).expect(201)).body as { id: string; code: string };
  }

  /** A template on the weekday of `date`, in force from yesterday (so today's slots exist too). */
  async function template(hubId: string, date: string, over: object = {}) {
    const body = { weekday: weekdayOf(date), from: '10:00', to: '12:00', capacity: 5, cutoffMinutes: 60, validFrom: at(day(-1), '00:00'), ...over };
    return (await A().post(`/hubs/${hubId}/slot-templates`, body).expect(201)).body as { id: string };
  }

  async function platformKey(customerId: string) {
    const client = (await A().post('/api-clients', { name: `Store ${uniq()}`, customerId }).expect(201)).body;
    const setupAdmin = await ctx.staff('ADMIN');
    const key = (await ctx.api(setupAdmin.token).post(`/api-clients/${client.id}/keys`, { label: 'store' }).expect(201)).body.key as string;
    const api = ctx.api();
    return {
      get: (p: string) => api.get(p).set('X-Api-Key', key),
      post: (p: string, b: object = {}) => api.post(p, b).set('X-Api-Key', key),
      del: (p: string) => api.del(p).set('X-Api-Key', key),
    };
  }

  /** A same-city order from the hub to BTM, reporting at 08:00 on the slot's day. */
  const order = (hubCode: string, slotId: string | undefined, over: object = {}) => ({
    hubCode, slotId, serviceType: 'CITY_SCHEDULED',
    dropName: 'Customer', dropAddress: '2nd Stage, BTM', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: BTM.lat, dropLng: BTM.lng,
    material: 'Groceries', weightKg: 20, vehicleType: 'THREE_WHEELER', reportingAt: at(slotId?.split('@')[1] ?? TOMORROW(), '08:00'),
    ...over,
  });
  const staffOrder = (customerId: string, hubCode: string, slotId: string | undefined, over: object = {}) => ({ customerId, ...order(hubCode, slotId, over) });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    await A().post(`/cities/${blr.id}/zones`, { name: 'North', geometry: box(77.5, 13.0, 77.7, 13.15), pincodes: ['560024'] }).expect(201);
    south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
  });
  afterAll(() => ctx.close());

  describe('slot templates', () => {
    it('lets admins and operations add, change and end templates, staff read them, and refuses everyone else', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const ops = await ctx.staff('OPS');
      const finance = await ctx.staff('FINANCE');
      const body = { weekday: 'tue', from: '18:00', to: '21:00', capacity: 30, cutoffMinutes: 120 };
      const t = (await ctx.api(ops.token).post(`/hubs/${h.id}/slot-templates`, body).expect(201)).body;
      expect(t).toMatchObject({ hubId: h.id, weekday: 'tue', from: '18:00', to: '21:00', capacity: 30, cutoffMinutes: 120, validTo: null, current: true });
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, weekday: 'mon', from: '10:00', to: '12:00' }).expect(201);
      const listed = (await ctx.api(finance.token).get(`/hubs/${h.id}/slot-templates`).expect(200)).body.items;
      expect(listed.map((x: { weekday: string; from: string }) => `${x.weekday} ${x.from}`)).toEqual(['mon 10:00', 'tue 18:00']);

      await ctx.api(finance.token).post(`/hubs/${h.id}/slot-templates`, body).expect(403);
      await ctx.api(finance.token).patch(`/slot-templates/${t.id}`, { capacity: 1 }).expect(403);
      const driver = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(driver.id));
      await D.get(`/hubs/${h.id}/slot-templates`).expect(403);
      await D.get(`/hubs/${h.id}/slots`).expect(403);

      expect((await A().patch(`/slot-templates/${t.id}`, { capacity: 40, cutoffMinutes: 30 }).expect(200)).body).toMatchObject({ capacity: 40, cutoffMinutes: 30 });
      const ended = (await A().patch(`/slot-templates/${t.id}`, { validTo: new Date(Date.now() + 1000).toISOString() }).expect(200)).body;
      expect(ended.validTo).not.toBeNull();
      // The window and weekday never change: end the template and add another.
      await A().patch(`/slot-templates/${t.id}`, { weekday: 'wed' }).expect(400);
      await A().patch(`/slot-templates/${t.id}`, { capacity: null }).expect(400);
    });

    it('refuses a backwards window, a bad weekday or time, a capacity or cut-off out of range, and an end before the start', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const body = { weekday: 'tue', from: '10:00', to: '12:00', capacity: 5, cutoffMinutes: 60 };
      expect(code(await A().post(`/hubs/${h.id}/slot-templates`, { ...body, from: '12:00', to: '10:00' }).expect(422))).toBe('BAD_SLOT');
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, weekday: 'tuesday' }).expect(400);
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, from: '9:00' }).expect(400);
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, capacity: 0 }).expect(400);
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, cutoffMinutes: 20_000 }).expect(400);
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, validFrom: '2026-12-10T00:00:00Z', validTo: '2026-12-09T00:00:00Z' }).expect(400);
      await A().post(`/hubs/00000000-0000-4000-8000-000000000000/slot-templates`, body).expect(404);
      // A date alone would be read as midnight UTC, 05:30 in India: a time is required.
      await A().post(`/hubs/${h.id}/slot-templates`, { ...body, validFrom: '2026-12-10' }).expect(400);
    });
  });

  describe('slots offered', () => {
    it('shows staff every slot of a hub with its places taken, closed past the cut-off and gone on a holiday', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW(), { capacity: 3 });
      // Today's slot from midnight with no cut-off is already closed.
      const past = await template(h.id, TODAY(), { from: '00:00', to: '00:30', cutoffMinutes: 0 });
      const res = (await A().get(`/hubs/${h.id}/slots?days=2`).expect(200)).body;
      expect(res.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ slotId: `${t.id}@${TOMORROW()}`, from: '10:00', to: '12:00', capacity: 3, taken: 0, state: 'OPEN' }),
        expect.objectContaining({ slotId: `${past.id}@${TODAY()}`, state: 'CLOSED' }),
      ]));
      await A().patch(`/hubs/${h.id}`, { holidays: [TOMORROW()] }).expect(200);
      const onHoliday = (await A().get(`/hubs/${h.id}/slots?days=2`).expect(200)).body.items;
      expect(onHoliday.map((s: { slotId: string }) => s.slotId)).not.toContain(`${t.id}@${TOMORROW()}`);
    });

    it('offers a storefront the open slots of its hub for an address, without counts of places', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW());
      await template(h.id, TODAY(), { from: '00:00', to: '00:30', cutoffMinutes: 0 });
      const store = await platformKey(owner.id);
      const res = (await store.get(`/platform/slots?hubCode=${h.code}&pincode=560076&days=2`).expect(200)).body;
      expect(res.hub).toMatchObject({ code: h.code });
      expect(res.slots).toEqual([{
        slotId: `${t.id}@${TOMORROW()}`, date: TOMORROW(), from: '10:00', to: '12:00',
        startsAt: at(TOMORROW(), '10:00'), endsAt: at(TOMORROW(), '12:00'), cutoffAt: at(TOMORROW(), '09:00'), feePaise: 0,
      }]);
      // An address the hub does not deliver to, and a hub of another merchant.
      expect(code(await store.get(`/platform/slots?hubCode=${h.code}&lat=${HEBBAL.lat}&lng=${HEBBAL.lng}`).expect(422))).toBe('HUB_DOES_NOT_SERVE');
      const other = await merchant();
      const theirs = await hub(other.id);
      expect(code(await store.get(`/platform/slots?hubCode=${theirs.code}`).expect(422))).toBe('HUB_NOT_FOUND');
      await store.get('/platform/slots').expect(400);
      await A().put('/settings/channels', { value: { apiEnabled: false } }).expect(200);
      expect(code(await store.get(`/platform/slots?hubCode=${h.code}`).expect(403))).toBe('CHANNEL_CLOSED');
      await A().put('/settings/channels', { value: { apiEnabled: true } }).expect(200);
    });

    it('without a hub, offers the slots of the best hub for the address that has one free', async () => {
      const owner = await merchant();
      const first = await hub(owner.id, { priority: 10 });
      const second = await hub(owner.id, { priority: 20 });
      const full = await template(first.id, TOMORROW(), { capacity: 1 });
      const t = await template(second.id, TOMORROW());
      const store = await platformKey(owner.id);
      const res1 = (await store.get('/platform/slots?pincode=560076&days=2').expect(200)).body;
      expect(res1.hub.code).toBe(first.code);
      // Once the first hub's only slot is full, the next hub serves.
      await store.post('/platform/slots/holds', { slotId: `${full.id}@${TOMORROW()}` }).expect(201);
      const res2 = (await store.get('/platform/slots?pincode=560076&days=2').expect(200)).body;
      expect(res2).toMatchObject({ hub: { code: second.code }, slots: [expect.objectContaining({ slotId: `${t.id}@${TOMORROW()}` })] });
      expect((await store.get('/platform/slots?pincode=560024').expect(200)).body).toEqual({ hub: null, slots: [] });
    });
  });

  describe('holds and orders', () => {
    it('holds places until the slot is full, frees a place let go, and leaves a full slot out of the list', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW(), { capacity: 2 });
      const slotId = `${t.id}@${TOMORROW()}`;
      const store = await platformKey(owner.id);
      // Holds run on the database's clock, which may be a little off this machine's: measure against it.
      const before = await dbNow();
      const first = (await store.post('/platform/slots/holds', { slotId }).expect(201)).body;
      const after = await dbNow();
      expect(first).toMatchObject({ slotId, holdId: expect.any(String) });
      const expires = new Date(first.expiresAt).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 10 * 60_000);
      expect(expires).toBeLessThanOrEqual(after + 10 * 60_000);
      await store.post('/platform/slots/holds', { slotId }).expect(201);
      expect(code(await store.post('/platform/slots/holds', { slotId }).expect(409))).toBe('SLOT_FULL');
      expect((await store.get(`/platform/slots?hubCode=${h.code}&days=2`).expect(200)).body.slots).toEqual([]);
      await store.del(`/platform/slots/holds/${first.holdId}`).expect(200);
      await store.del(`/platform/slots/holds/${first.holdId}`).expect(200);
      const taken = (await store.post('/platform/slots/holds', { slotId }).expect(201)).body;
      // A hold an order has taken cannot be let go.
      await store.post('/platform/orders', { ...order(h.code, slotId), slotHoldId: taken.holdId, externalRef: `shop-${uniq()}` }).expect(201);
      await store.del(`/platform/slots/holds/${taken.holdId}`).expect(404);
      // Another storefront cannot let go of this one's hold.
      const otherStore = await platformKey(owner.id);
      await otherStore.del(`/platform/slots/holds/${first.holdId}`).expect(404);
    });

    it('gives the last place to exactly one of two racing checkouts, and to exactly one of two racing orders', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const store = await platformKey(owner.id);
      const t1 = await template(h.id, TOMORROW(), { capacity: 1 });
      const holds = await Promise.all([1, 2].map(() => store.post('/platform/slots/holds', { slotId: `${t1.id}@${TOMORROW()}` })));
      expect(holds.map((r) => r.status).sort()).toEqual([201, 409]);

      const t2 = await template(h.id, TOMORROW(), { capacity: 1, from: '14:00', to: '16:00' });
      const slotId = `${t2.id}@${TOMORROW()}`;
      const orders = await Promise.all([1, 2].map((i) => store.post('/platform/orders', { ...order(h.code, slotId), externalRef: `race-${uniq()}-${i}` })));
      expect(orders.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(orders.find((r) => r.status === 409)!.body.code).toBe('SLOT_FULL');
      expect(await ctx.prisma.slotBooking.count({ where: { templateId: t2.id, status: 'CONFIRMED' } })).toBe(1);
    });

    it('books an order on its checkout hold, once, and expects it by the slot\'s end', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW(), { capacity: 1 });
      const slotId = `${t.id}@${TOMORROW()}`;
      const store = await platformKey(owner.id);
      const { holdId } = (await store.post('/platform/slots/holds', { slotId }).expect(201)).body;
      const body = { ...order(h.code, slotId), slotHoldId: holdId, externalRef: `shop-${uniq()}` };
      const created = (await store.post('/platform/orders', body).expect(201)).body;
      expect(created.slot).toEqual({ slotId, date: TOMORROW(), from: '10:00', to: '12:00', startsAt: at(TOMORROW(), '10:00'), endsAt: at(TOMORROW(), '12:00') });
      expect(created.expectedDeliveryAt).toBe(at(TOMORROW(), '12:00'));
      // A repeat of the same request answers with the same order and takes no second place.
      expect((await store.post('/platform/orders', body).expect(200)).body.id).toBe(created.id);
      expect(code(await store.post('/platform/orders', { ...body, externalRef: `shop-${uniq()}` }).expect(409))).toBe('HOLD_EXPIRED');
      const staffView = (await A().get(`/orders/${created.id}`).expect(200)).body;
      expect(staffView.slot).toMatchObject({ slotId });
      expect((await A().get(`/hubs/${h.id}/slots?days=2`).expect(200)).body.items.find((s: { slotId: string }) => s.slotId === slotId)).toMatchObject({ taken: 1, state: 'FULL' });
    });

    it('ends a hold at the slot cut-off, and offers or takes no slot beyond the horizon', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const store = await platformKey(owner.id);
      // Today, starting in 5 minutes with no cut-off: the hold may not outlive the cut-off.
      const soon = new Date(Date.now() + 5 * 60_000);
      const hhmm = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16);
      if (localDate(soon) === TODAY() && hhmm(soon) < '23:50') {
        const t = await template(h.id, TODAY(), { from: hhmm(soon), to: '23:59', cutoffMinutes: 0 });
        const hold = (await store.post('/platform/slots/holds', { slotId: `${t.id}@${TODAY()}` }).expect(201)).body;
        expect(new Date(hold.expiresAt).getTime()).toBeLessThanOrEqual(localInstant(TODAY(), Number(hhmm(soon).slice(0, 2)) * 60 + Number(hhmm(soon).slice(3))).getTime());
      }
      // The horizon is 14 days: a slot 21 days ahead is not offered, held or booked.
      const far = day(21);
      const t = await template(h.id, far);
      expect(code(await store.post('/platform/slots/holds', { slotId: `${t.id}@${far}` }).expect(422))).toBe('SLOT_NOT_FOUND');
      expect(code(await A().post('/orders', staffOrder(owner.id, h.code, `${t.id}@${far}`)).expect(422))).toBe('SLOT_NOT_FOUND');
    });

    it('stops counting a lapsed hold, and refuses an order on it', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW(), { capacity: 1 });
      const slotId = `${t.id}@${TOMORROW()}`;
      const store = await platformKey(owner.id);
      const { holdId } = (await store.post('/platform/slots/holds', { slotId }).expect(201)).body;
      await ctx.prisma.slotBooking.update({ where: { id: holdId }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
      expect(code(await store.post('/platform/orders', { ...order(h.code, slotId), slotHoldId: holdId, externalRef: `shop-${uniq()}` }).expect(409))).toBe('HOLD_EXPIRED');
      // The lapsed hold's place is free again.
      await store.post('/platform/slots/holds', { slotId }).expect(201);
    });

    it('refuses a slot without a hub, at another hub, past its cut-off, on a day it does not run, or ending before the pickup', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const other = await hub(owner.id);
      const t = await template(h.id, TOMORROW());
      const slotId = `${t.id}@${TOMORROW()}`;
      const past = await template(h.id, TODAY(), { from: '00:00', to: '00:30', cutoffMinutes: 0 });
      const { hubCode: _h, ...noHub } = staffOrder(owner.id, h.code, slotId);
      const pickup = { pickupName: 'Depot', pickupAddress: '1 Hosur Road', pickupCity: 'Bengaluru', pickupState: '29', pickupPincode: '560011', pickupLat: JAYANAGAR.lat, pickupLng: JAYANAGAR.lng };
      expect(code(await A().post('/orders', { ...noHub, ...pickup }).expect(400))).toBe('SLOT_NEEDS_HUB');
      expect(code(await A().post('/orders', staffOrder(owner.id, other.code, slotId)).expect(422))).toBe('SLOT_NOT_AT_HUB');
      expect(code(await A().post('/orders', staffOrder(owner.id, h.code, `${past.id}@${TODAY()}`, { reportingAt: at(TODAY(), '00:00') })).expect(409))).toBe('SLOT_CLOSED');
      expect(code(await A().post('/orders', staffOrder(owner.id, h.code, `${t.id}@${day(2)}`)).expect(422))).toBe('SLOT_NOT_FOUND');
      expect(code(await A().post('/orders', staffOrder(owner.id, h.code, slotId, { reportingAt: at(TOMORROW(), '12:00') })).expect(422))).toBe('SLOT_BEFORE_PICKUP');
      await A().post('/orders', staffOrder(owner.id, h.code, 'not-a-slot')).expect(400);
      await A().post('/orders', staffOrder(owner.id, h.code, undefined, { slotHoldId: '00000000-0000-4000-8000-000000000000' })).expect(400);
      // Another storefront's hold is no hold of this one.
      const store = await platformKey(owner.id);
      const otherStore = await platformKey(owner.id);
      const { holdId } = (await otherStore.post('/platform/slots/holds', { slotId }).expect(201)).body;
      expect(code(await store.post('/platform/orders', { ...order(h.code, slotId), slotHoldId: holdId, externalRef: `shop-${uniq()}` }).expect(409))).toBe('HOLD_EXPIRED');
      // Staff book without a hold; the order shows the slot.
      const booked = (await A().post('/orders', staffOrder(owner.id, h.code, slotId)).expect(201)).body;
      expect((await A().get(`/orders/${booked.id}`).expect(200)).body.slot).toMatchObject({ slotId });
    });

    it('frees the place of a cancelled order', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW(), { capacity: 1 });
      const slotId = `${t.id}@${TOMORROW()}`;
      const store = await platformKey(owner.id);
      const ref = `shop-${uniq()}`;
      await store.post('/platform/orders', { ...order(h.code, slotId), externalRef: ref }).expect(201);
      expect(code(await store.post('/platform/orders', { ...order(h.code, slotId), externalRef: `shop-${uniq()}` }).expect(409))).toBe('SLOT_FULL');
      await store.post(`/platform/orders/${ref}/cancel`).expect(201);
      await store.post('/platform/orders', { ...order(h.code, slotId), externalRef: `shop-${uniq()}` }).expect(201);
    });
  });

  describe('moving an order to another slot', () => {
    it('lets a storefront move an order before the cut-off, freeing the old place, and never into a full slot', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const morning = await template(h.id, TOMORROW(), { capacity: 1 });
      const afternoon = await template(h.id, TOMORROW(), { capacity: 1, from: '14:00', to: '16:00' });
      const evening = await template(h.id, TOMORROW(), { capacity: 1, from: '18:00', to: '20:00' });
      const [m, a, e] = [morning, afternoon, evening].map((t) => `${t.id}@${TOMORROW()}`);
      const store = await platformKey(owner.id);
      const ref = `shop-${uniq()}`;
      await store.post('/platform/orders', { ...order(h.code, m), externalRef: ref }).expect(201);
      await store.post('/platform/orders', { ...order(h.code, e), externalRef: `shop-${uniq()}` }).expect(201);

      const moved = (await store.post(`/platform/orders/${ref}/slot`, { slotId: a }).expect(200)).body;
      expect(moved.slot).toMatchObject({ slotId: a, from: '14:00' });
      expect(moved.expectedDeliveryAt).toBe(at(TOMORROW(), '16:00'));
      // The morning place is free again; the evening slot is full.
      await store.post('/platform/slots/holds', { slotId: m }).expect(201);
      expect(code(await store.post(`/platform/orders/${ref}/slot`, { slotId: e }).expect(409))).toBe('SLOT_FULL');
      expect((await store.get(`/platform/orders/${ref}`).expect(200)).body.slot.slotId).toBe(a);
      // Moving with a hold on the new slot confirms the hold.
      const late = await template(h.id, TOMORROW(), { capacity: 1, from: '20:00', to: '22:00' });
      const { holdId } = (await store.post('/platform/slots/holds', { slotId: `${late.id}@${TOMORROW()}` }).expect(201)).body;
      expect((await store.post(`/platform/orders/${ref}/slot`, { slotId: `${late.id}@${TOMORROW()}`, slotHoldId: holdId }).expect(200)).body.slot.from).toBe('20:00');
      expect(await ctx.prisma.slotBooking.count({ where: { order: { externalRef: ref }, status: 'CONFIRMED' } })).toBe(1);
      // A move to the slot the order already has gives back a hold sent with it.
      const spare = (await store.post('/platform/slots/holds', { slotId: a }).expect(201)).body;
      await store.post(`/platform/orders/${ref}/slot`, { slotId: `${late.id}@${TOMORROW()}`, slotHoldId: spare.holdId }).expect(200);
      expect((await ctx.prisma.slotBooking.findUniqueOrThrow({ where: { id: spare.holdId } })).status).toBe('RELEASED');
    });

    it('refuses a storefront once the order\'s slot is past its cut-off, but lets staff move it, and locks it once picked up', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const t = await template(h.id, TOMORROW());
      const later = await template(h.id, TOMORROW(), { from: '14:00', to: '16:00' });
      const store = await platformKey(owner.id);
      const ref = `shop-${uniq()}`;
      const created = (await store.post('/platform/orders', { ...order(h.code, `${t.id}@${TOMORROW()}`), externalRef: ref }).expect(201)).body;
      // The operator lengthens the cut-off to a week: the order's slot is now past it.
      await A().patch(`/slot-templates/${t.id}`, { cutoffMinutes: 7 * 1440 }).expect(200);
      expect(code(await store.post(`/platform/orders/${ref}/slot`, { slotId: `${later.id}@${TOMORROW()}` }).expect(409))).toBe('SLOT_CUTOFF_PASSED');
      const ops = await ctx.staff('OPS');
      const finance = await ctx.staff('FINANCE');
      await ctx.api(finance.token).post(`/orders/${created.id}/slot`, { slotId: `${later.id}@${TOMORROW()}` }).expect(403);
      // Staff may move it, even into a slot past its cut-off.
      await A().patch(`/slot-templates/${later.id}`, { cutoffMinutes: 7 * 1440 }).expect(200);
      await ctx.api(ops.token).post(`/orders/${created.id}/slot`, { slotId: `${later.id}@${TOMORROW()}` }).expect(201);
      expect((await A().get(`/orders/${created.id}`).expect(200)).body.slot.from).toBe('14:00');
      // Not into a slot that has already ended.
      const yesterday = await template(h.id, day(-1), { from: '00:00', to: '00:30', validFrom: at(day(-2), '00:00') });
      await ctx.prisma.order.update({ where: { id: created.id }, data: { reportingAt: new Date(at(day(-1), '00:00')) } });
      expect(code(await A().post(`/orders/${created.id}/slot`, { slotId: `${yesterday.id}@${day(-1)}` }).expect(409))).toBe('SLOT_CLOSED');
      await ctx.prisma.order.update({ where: { id: created.id }, data: { status: 'IN_PROGRESS' } });
      expect(code(await A().post(`/orders/${created.id}/slot`, { slotId: `${t.id}@${TOMORROW()}` }).expect(409))).toBe('SLOT_LOCKED');
    });
  });

  describe('booked orders left in slots that no longer run (L39)', () => {
    it('lists them after a holiday, an ended slot or the hub closing, with why, until they are moved', async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const d2 = day(2);
      const d3 = day(3);
      const t2 = await template(h.id, d2);
      const t3 = await template(h.id, d3, { from: '14:00', to: '16:00' });
      const spare = await template(h.id, d2, { from: '16:00', to: '18:00' });
      const o2 = (await A().post('/orders', staffOrder(owner.id, h.code, `${t2.id}@${d2}`)).expect(201)).body;
      const o3 = (await A().post('/orders', staffOrder(owner.id, h.code, `${t3.id}@${d3}`)).expect(201)).body;
      const picked = (await A().post('/orders', staffOrder(owner.id, h.code, `${t2.id}@${d2}`)).expect(201)).body;
      await ctx.prisma.order.update({ where: { id: picked.id }, data: { status: 'IN_PROGRESS' } });
      const cancelled = (await A().post('/orders', staffOrder(owner.id, h.code, `${t2.id}@${d2}`)).expect(201)).body;
      await A().post(`/orders/${cancelled.id}/cancel`, { reason: 'Customer changed their mind' }).expect((r) => expect([200, 201]).toContain(r.status));
      const list = async () => (await A().get(`/hubs/${h.id}/stranded-bookings`).expect(200)).body as { items: { orderId: string; reason: string; date: string; from: string; to: string; orderNo: string }[]; truncated: boolean };

      expect(await list()).toEqual({ items: [], truncated: false });
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).get(`/hubs/${h.id}/stranded-bookings`).expect(200);
      const driver = await world.ownerDriver();
      await ctx.api(await ctx.tokenForParty(driver.id)).get(`/hubs/${h.id}/stranded-bookings`).expect(403);
      await A().get('/hubs/00000000-0000-4000-8000-000000000000/stranded-bookings').expect(404);

      // A holiday on the first day: its order is listed, the picked-up and cancelled ones are not.
      await A().patch(`/hubs/${h.id}`, { holidays: [d2] }).expect(200);
      expect((await list()).items).toEqual([{ orderId: o2.id, orderNo: o2.orderNo, externalRef: null, status: 'OPEN', date: d2, from: '10:00', to: '12:00', reason: 'HOLIDAY' }]);

      // The second day's slot ended: its order is listed too, in time order.
      await A().patch(`/slot-templates/${t3.id}`, { validTo: new Date().toISOString() }).expect(200);
      expect((await list()).items.map((i) => [i.orderId, i.reason])).toEqual([[o2.id, 'HOLIDAY'], [o3.id, 'SLOT_ENDED']]);

      // The holiday lifted and the first order moved: only the second is left.
      await A().patch(`/hubs/${h.id}`, { holidays: [] }).expect(200);
      await A().post(`/orders/${o2.id}/slot`, { slotId: `${spare.id}@${d2}` }).expect(201);
      expect((await list()).items.map((i) => i.orderId)).toEqual([o3.id]);

      // Closing the hub strands every booked order still ahead.
      await A().patch(`/hubs/${h.id}`, { active: false }).expect(200);
      expect((await list()).items.map((i) => [i.orderId, i.reason])).toEqual([[o2.id, 'HUB_CLOSED'], [o3.id, 'HUB_CLOSED']]);
      // A list that reaches its cap says so and keeps the earliest (review of L39).
      const capped = await ctx.app.get(SlotsService).stranded(h.id, new Date(), 1);
      expect(capped).toMatchObject({ truncated: true, items: [expect.objectContaining({ orderId: o2.id })] });
      expect(capped.items).toHaveLength(1);
      expect((await ctx.app.get(SlotsService).stranded(h.id, new Date(), 2)).truncated).toBe(false);
    });

    it("is not used up by the hub's ordinary bookings: only bookings that can be stranded are read (review of L39)", async () => {
      const owner = await merchant();
      const h = await hub(owner.id);
      const d2 = day(2);
      const t2 = await template(h.id, d2);
      const ok = await template(h.id, day(3), { from: '14:00', to: '16:00' });
      await A().post('/orders', staffOrder(owner.id, h.code, `${ok.id}@${day(3)}`)).expect(201);
      const o2 = (await A().post('/orders', staffOrder(owner.id, h.code, `${t2.id}@${d2}`)).expect(201)).body;
      await A().patch(`/slot-templates/${t2.id}`, { validTo: new Date().toISOString() }).expect(200);
      // With room for one booking, the stranded one is the one read, though an ordinary booking comes before it in time.
      expect(await ctx.app.get(SlotsService).stranded(h.id, new Date(), 1)).toEqual({ truncated: false, items: [expect.objectContaining({ orderId: o2.id, reason: 'SLOT_ENDED' })] });
    });
  });
});
