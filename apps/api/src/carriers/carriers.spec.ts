import { createHmac } from 'node:crypto';
import { CarriersService } from '../modules/carriers';
import { BorzoCarrier, borzoState } from './borzo';
import { MockCarrier } from './mock';
import { CarrierError, CarrierJob, indianPhone, rupeesToPaise } from './types';

const job: CarrierJob = {
  reference: 'ORD/2026-27/000123', vehicleType: 'TWO_WHEELER', weightKg: 4.5, material: 'Documents', packages: 1,
  pickup: { name: 'Plant A', phone: '98450 12345', address: 'Peenya Phase 2', city: 'Bengaluru', state: 'Karnataka', pincode: '560058', lat: 13.03, lng: 77.52 },
  drop: { name: 'Depot B', phone: '+91 9900011122', address: 'Malleswaram 8th Cross', city: 'Bengaluru', state: 'Karnataka', pincode: '560003', lat: null, lng: null },
  pickupAt: new Date('2026-12-04T10:00:00.000Z'),
};

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

/** A pretend Borzo server: answers each call with the next prepared reply, and remembers what it was sent. */
function fakeBorzo(...replies: Array<{ status: number; body: unknown } | Error>) {
  const calls: Call[] = [];
  const http = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, ...init });
    const r = replies.shift();
    if (!r) throw new Error('no reply prepared');
    if (r instanceof Error) throw r;
    return { status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  return { borzo: new BorzoCarrier(http), calls };
}

describe('carrier helpers', () => {
  it('reads money exactly and writes Indian mobile numbers as carriers want them', () => {
    expect(rupeesToPaise('60.00')).toBe(6000);
    expect(rupeesToPaise('190.5')).toBe(19050);
    expect(rupeesToPaise('0.07')).toBe(7);
    expect(rupeesToPaise(55)).toBe(5500);
    expect(() => rupeesToPaise('-4.90')).toThrow(CarrierError);
    expect(() => rupeesToPaise('12.345')).toThrow(CarrierError);
    expect(() => rupeesToPaise(undefined)).toThrow(CarrierError);
    expect(indianPhone('98450 12345')).toBe('919845012345');
    expect(indianPhone('+91 99000-11122')).toBe('919900011122');
    expect(indianPhone('12345')).toBeNull();
    expect(indianPhone(null)).toBeNull();
  });
});

describe('Borzo adapter', () => {
  const config = new BorzoCarrier().checkConfig({ authToken: 'borzo-test-token' });

  it('checks its settings and fills sensible defaults', () => {
    expect(config).toEqual({ authToken: 'borzo-test-token', environment: 'test', apiVersion: '1.6', paymentMethod: 'balance', vehicleTypes: { TWO_WHEELER: 8, THREE_WHEELER: 1, TATA_ACE: 3, PICKUP_8FT: 2 } });
    const b = new BorzoCarrier();
    expect(() => b.checkConfig({})).toThrow('authToken');
    expect(() => b.checkConfig({ authToken: 'borzo-test-token', environment: 'live' })).toThrow('environment');
    expect(() => b.checkConfig({ authToken: 'borzo-test-token', vehicleTypes: { TATA_ACE: 99 } })).toThrow('vehicleTypes.TATA_ACE');
    expect(() => b.checkConfig({ authToken: 'borzo-test-token', paymentMethod: 'cash' })).toThrow('paymentMethod');
  });

  it('says which jobs it cannot take before calling out', () => {
    const b = new BorzoCarrier();
    expect(b.unservedReason(job, config)).toBeNull();
    expect(b.unservedReason({ ...job, weightKg: 25 }, config)).toContain('at most 20 kg');
    expect(b.unservedReason({ ...job, vehicleType: 'TRUCK_22FT' }, config)).toContain('TRUCK_22FT');
    expect(b.unservedReason({ ...job, drop: { ...job.drop, phone: null } }, config)).toContain('mobile number');
  });

  // The job's pickup is a fixed date; the clock is held the day before so the pickup time is always ahead.
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-03T09:00:00.000Z').getTime()));
  afterEach(() => jest.restoreAllMocks());

  it('leaves out a pickup time that is past or within the minute, so Borzo collects as soon as it can', async () => {
    const quoted = { status: 200, body: { is_successful: true, order: { payment_amount: '55.00' }, warnings: [] } };
    const { borzo, calls } = fakeBorzo(quoted, quoted, quoted);
    await borzo.quote({ ...job, pickupAt: new Date('2026-12-03T08:00:00.000Z') }, config);
    await borzo.quote({ ...job, pickupAt: new Date('2026-12-03T09:01:00.000Z') }, config);
    await borzo.quote({ ...job, pickupAt: new Date('2026-12-03T09:01:01.000Z') }, config);
    const starts = calls.map((c) => JSON.parse(c.body!).points[0].required_start_datetime);
    expect(starts).toEqual([undefined, undefined, '2026-12-03T09:01:01Z']);
  });

  it('prices a job on the test server with the token, both points, the vehicle and our reference', async () => {
    const { borzo, calls } = fakeBorzo({ status: 200, body: { is_successful: true, order: { payment_amount: '55.00' }, warnings: [], parameter_warnings: null } });
    expect(await borzo.quote(job, config)).toEqual({ costPaise: 5500 });
    expect(calls[0].url).toBe('https://robotapitest-in.borzodelivery.com/api/business/1.6/calculate-order');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['X-DV-Auth-Token']).toBe('borzo-test-token');
    const sent = JSON.parse(calls[0].body!);
    expect(sent).toMatchObject({ matter: 'Documents', vehicle_type_id: 8, total_weight_kg: 5, payment_method: 'balance' });
    expect(sent.points[0]).toEqual({
      address: 'Peenya Phase 2, 560058', latitude: 13.03, longitude: 77.52, contact_person: { phone: '919845012345', name: 'Plant A' },
      client_order_id: 'ORD/2026-27/000123', required_start_datetime: '2026-12-04T10:00:00Z',
    });
    expect(sent.points[1]).toEqual({ address: 'Malleswaram 8th Cross, 560003', contact_person: { phone: '919900011122', name: 'Depot B' }, client_order_id: 'ORD/2026-27/000123' });
  });

  it('turns a price with warnings into a refusal, and uses the production host when told to', async () => {
    const { borzo, calls } = fakeBorzo({ status: 200, body: { is_successful: true, order: { payment_amount: '0.00' }, warnings: ['invalid_parameters'], parameter_warnings: { points: [{ address: ['address_not_found'] }] } } });
    await expect(borzo.quote(job, { ...config, environment: 'production' })).rejects.toMatchObject({ refused: true, message: expect.stringContaining('address_not_found') });
    expect(calls[0].url.startsWith('https://robot-in.borzodelivery.com/api/business/1.6/')).toBe(true);
  });

  it('books, reading the order id, price, status and tracking link', async () => {
    const { borzo } = fakeBorzo({
      status: 200,
      body: { is_successful: true, order: { order_id: 263042, status: 'new', payment_amount: '60.00', points: [{ tracking_url: 'https://t/1' }, { tracking_url: 'https://t/2', delivery: { status: 'planned' } }] } },
    });
    expect(await borzo.book(job, config)).toEqual({ externalRef: '263042', costPaise: 6000, rawStatus: 'new/planned', state: 'SEARCHING', trackingUrl: 'https://t/2' });
  });

  it("tells a refusal (Borzo said no) from a failure (Borzo broke or was not reached)", async () => {
    const refused = fakeBorzo({ status: 400, body: { is_successful: false, errors: ['insufficient_balance'], parameter_errors: null } });
    await expect(refused.borzo.book(job, config)).rejects.toMatchObject({ refused: true, message: expect.stringContaining('insufficient_balance') });
    const limited = fakeBorzo({ status: 400, body: { is_successful: false, errors: ['requests_limit_exceeded'] } });
    await expect(limited.borzo.book(job, config)).rejects.toMatchObject({ refused: false });
    const broken = fakeBorzo({ status: 502, body: '<html>bad gateway</html>' });
    await expect(broken.borzo.book(job, config)).rejects.toMatchObject({ refused: false });
    const down = fakeBorzo(new Error('connect ECONNREFUSED'));
    await expect(down.borzo.book(job, config)).rejects.toMatchObject({ refused: false, message: expect.stringContaining('ECONNREFUSED') });
    const noId = fakeBorzo({ status: 200, body: { is_successful: true, order: { status: 'new' } } });
    await expect(noId.borzo.book(job, config)).rejects.toMatchObject({ refused: false });
  });

  it('cancels and looks an order up', async () => {
    const { borzo, calls } = fakeBorzo(
      { status: 200, body: { is_successful: true, order: { order_id: 7, status: 'canceled' } } },
      { status: 200, body: { is_successful: true, orders: [{ order_id: 7, status: 'active', courier: { name: 'Ravi', surname: 'K' }, points: [{}, { delivery: { status: 'parcel_picked_up' }, tracking_url: 'https://t/7' }] }] } },
      { status: 200, body: { is_successful: true, orders: [] } },
    );
    await borzo.cancel('7', config);
    expect(calls[0].url.endsWith('/cancel-order')).toBe(true);
    expect(JSON.parse(calls[0].body!)).toEqual({ order_id: 7 });
    expect(await borzo.track('7', config)).toMatchObject({ externalRef: '7', state: 'PICKED_UP', courierName: 'Ravi K', trackingUrl: 'https://t/7', dedupeKey: 'poll:active/parcel_picked_up' });
    expect(calls[1].method).toBe('GET');
    expect(calls[1].url.endsWith('/orders?order_id=7')).toBe(true);
    await expect(borzo.track('7', config)).rejects.toMatchObject({ refused: true });
  });

  it("maps Borzo's order and delivery statuses onto ours", () => {
    expect(borzoState('new', 'planned')).toBe('SEARCHING');
    expect(borzoState('active', 'courier_departed')).toBe('COURIER_ASSIGNED');
    expect(borzoState('active', 'courier_at_pickup')).toBe('AT_PICKUP');
    expect(borzoState('active', 'parcel_picked_up')).toBe('PICKED_UP');
    expect(borzoState('active', 'courier_arrived')).toBe('AT_DROP');
    expect(borzoState('completed', 'finished')).toBe('DELIVERED');
    expect(borzoState('active', 'return_courier_picked_up')).toBe('RETURNED');
    expect(borzoState('canceled', 'parcel_picked_up')).toBe('CANCELLED');
    expect(borzoState('delayed', 'delayed')).toBeNull();
    expect(borzoState('active', 'reattempt_courier_departed')).toBeNull();
    expect(borzoState('completed', null)).toBe('DELIVERED');
  });

  it('accepts callbacks signed with the callback secret (hex or base64) and nothing else', () => {
    const b = new BorzoCarrier();
    const raw = Buffer.from('{"event_type":"order_changed"}');
    const mac = createHmac('sha256', 'cb-secret').update(raw).digest();
    expect(b.verifyWebhook(raw, { 'x-dv-signature': mac.toString('hex') }, 'cb-secret')).toBe(true);
    expect(b.verifyWebhook(raw, { 'x-dv-signature': mac.toString('base64') }, 'cb-secret')).toBe(true);
    expect(b.verifyWebhook(raw, { 'x-dv-signature': mac.toString('hex') }, 'other-secret')).toBe(false);
    expect(b.verifyWebhook(Buffer.from('{"event_type":"order_changed" }'), { 'x-dv-signature': mac.toString('hex') }, 'cb-secret')).toBe(false);
    expect(b.verifyWebhook(raw, {}, 'cb-secret')).toBe(false);
  });

  it('reads order and delivery callbacks, keyed so a repeat is applied once', () => {
    const b = new BorzoCarrier();
    const [o] = b.parseWebhook({
      event_type: 'order_changed', event_datetime: '2026-12-03T17:32:10+05:30',
      order: { order_id: 263042, status: 'completed', courier: { name: 'Ravi' }, points: [{}, { delivery: { status: 'finished' }, place_photo_url: 'https://p/1.jpg' }] },
    });
    expect(o).toMatchObject({ externalRef: '263042', state: 'DELIVERED', podUrl: 'https://p/1.jpg', courierName: 'Ravi', dedupeKey: 'order_changed:completed/finished:2026-12-03T17:32:10+05:30' });
    const [d] = b.parseWebhook({ event_type: 'delivery_changed', event_datetime: 'x', delivery: { order_id: 5, status: 'courier_arrived', tracking_url: 'https://t/5' } });
    expect(d).toMatchObject({ externalRef: '5', state: 'AT_DROP', trackingUrl: 'https://t/5' });
    expect(b.parseWebhook({ event_type: 'something_else' })).toEqual([]);
  });
});

describe('test carrier', () => {
  it('is refused in production', async () => {
    const service = new CarriersService(null as never, null as never, null as never, null as never, null as never, { env: 'production' } as never);
    await expect(service.configure('mock', { enabled: true, config: {} })).rejects.toMatchObject({ code: 'TEST_CARRIER' });
    const dev = new CarriersService(null as never, null as never, null as never, null as never, null as never, { env: 'development' } as never);
    await expect(dev.configure('nobody', { enabled: true, config: {} })).rejects.toMatchObject({ status: 404 });
  });

  it('cannot be booked or send callbacks in production, even if an account was left switched on', async () => {
    const account = { code: 'mock', enabled: true, configEnc: 'x', webhookSecretEnc: 'x' };
    const prisma = { carrierAccount: { findUnique: async () => account } };
    const service = new CarriersService(prisma as never, null as never, null as never, null as never, null as never, { env: 'production' } as never);
    await expect(service.book('order-1', 'mock', null)).rejects.toMatchObject({ code: 'TEST_CARRIER' });
    await expect(service.webhook('mock', Buffer.from('{}'), {}, {})).rejects.toMatchObject({ code: 'TEST_CARRIER' });
  });

  it('checks its signature', () => {
    const m = new MockCarrier();
    const body = '{"ref":"MOCK-1","status":"assigned","eventId":"1"}';
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockCarrier.sign(body, 's') }, 's')).toBe(true);
    expect(m.verifyWebhook(Buffer.from(body), { 'x-mock-signature': MockCarrier.sign(body, 't') }, 's')).toBe(false);
    expect(() => m.parseWebhook({ ref: 'MOCK-1' })).toThrow(CarrierError);
  });
});
