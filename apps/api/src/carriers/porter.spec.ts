import { PORTER_ADVANCE_MIN, PorterCarrier, porterPaise, porterState } from './porter';
import { CarrierJob } from './types';

const NOW = new Date('2026-12-04T10:00:00.000Z').getTime();
const job: CarrierJob = {
  reference: 'ORD/2026-27/000123', vehicleType: 'TWO_WHEELER', weightKg: 4.5, material: 'Documents', packages: 1,
  pickup: { name: 'Plant A', phone: '98450 12345', address: 'Peenya Phase 2', city: 'Bengaluru', state: 'Karnataka', pincode: '560058', lat: 13.03, lng: 77.52 },
  drop: { name: 'Depot B', phone: '+91 9900011122', address: 'Malleswaram 8th Cross', city: 'Bengaluru', state: 'Karnataka', pincode: '560003', lat: 13.0, lng: 77.57 },
  pickupAt: new Date(NOW + 5 * 60_000),
};

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

/** A pretend Porter server: answers each call with the next prepared reply, and remembers what it was sent. */
function fakePorter(...replies: Array<{ status: number; body: unknown } | Error>) {
  const calls: Call[] = [];
  const http = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, ...init });
    const r = replies.shift();
    if (!r) throw new Error('no reply prepared');
    if (r instanceof Error) throw r;
    return {
      status: r.status,
      text: async () => {
        if (r.body instanceof Error) throw r.body;
        return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      },
    };
  };
  return { porter: new PorterCarrier(http, () => NOW), calls };
}

const QUOTE = {
  status: 200,
  body: { vehicles: [
    { type: '3 Wheeler', fare: { currency: 'INR', minor_amount: 25000 } },
    { type: '2 Wheeler', eta: null, fare: { currency: 'INR', minor_amount: 6550 }, capacity: { value: 20, unit: 'kg' } },
  ] },
};

describe('Porter adapter', () => {
  const porter = new PorterCarrier(undefined, () => NOW);
  const config = porter.checkConfig({ apiKey: 'porter-test-key-1' });

  it('checks its settings and fills sensible defaults', () => {
    expect(config).toEqual({ apiKey: 'porter-test-key-1', environment: 'test', vehicleTypes: { TWO_WHEELER: '2 Wheeler' }, maxKg: 20, trackVersion: 'v1', webhookHeader: 'authorization' });
    expect(porter.checkConfig({ apiKey: ' porter-live-key ', environment: 'production', vehicleTypes: { BIKE: ' 2 Wheeler ' }, maxKg: 15, trackVersion: 'v1.1', webhookHeader: 'X-Porter-Token' }))
      .toEqual({ apiKey: 'porter-live-key', environment: 'production', vehicleTypes: { BIKE: '2 Wheeler' }, maxKg: 15, trackVersion: 'v1.1', webhookHeader: 'x-porter-token' });
    const bad = [
      {}, { apiKey: 'short' }, { apiKey: 'porter-test-key-1', environment: 'uat' }, { apiKey: 'porter-test-key-1', vehicleTypes: [] },
      { apiKey: 'porter-test-key-1', vehicleTypes: {} }, { apiKey: 'porter-test-key-1', vehicleTypes: { TWO_WHEELER: 8 } },
      { apiKey: 'porter-test-key-1', maxKg: 0 }, { apiKey: 'porter-test-key-1', maxKg: '20' }, { apiKey: 'porter-test-key-1', trackVersion: 'v2' },
      { apiKey: 'porter-test-key-1', webhookHeader: 'bad header' },
    ];
    for (const c of bad) expect(() => porter.checkConfig(c)).toThrow(expect.objectContaining({ refused: true }));
  });

  it('says which jobs it cannot take before calling out: two-wheelers, light, with map points and mobiles, for now', () => {
    expect(porter.unservedReason(job, config)).toBeNull();
    expect(porter.unservedReason({ ...job, vehicleType: 'TATA_ACE' }, config)).toContain('two-wheelers only');
    expect(porter.unservedReason({ ...job, weightKg: 20 }, config)).toBeNull();
    expect(porter.unservedReason({ ...job, weightKg: 20.5 }, config)).toContain('at most 20 kg');
    expect(porter.unservedReason({ ...job, drop: { ...job.drop, lat: null } }, config)).toContain('map point');
    expect(porter.unservedReason({ ...job, pickup: { ...job.pickup, lng: null } }, config)).toContain('map point');
    expect(porter.unservedReason({ ...job, drop: { ...job.drop, phone: null } }, config)).toContain('mobile');
    expect(porter.unservedReason({ ...job, pickupAt: new Date(NOW + PORTER_ADVANCE_MIN * 60_000) }, config)).toBeNull();
    expect(porter.unservedReason({ ...job, pickupAt: new Date(NOW + PORTER_ADVANCE_MIN * 60_000 + 1000) }, config)).toContain('collects now only');
    // A reporting time already past (an order handed over after a long search) is fine: Porter collects now.
    expect(porter.unservedReason({ ...job, pickupAt: new Date(NOW - 3_600_000) }, config)).toBeNull();
  });

  it('prices a job from the quote for its vehicle, in paise exactly, with both points and the sender', async () => {
    const { porter: p, calls } = fakePorter(QUOTE);
    expect(await p.quote(job, config)).toEqual({ costPaise: 6550 });
    expect(calls[0].url).toBe('https://pfe-apigw-uat.porter.in/v1/get_quote');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['x-api-key']).toBe('porter-test-key-1');
    expect(JSON.parse(calls[0].body!)).toEqual({
      pickup_details: { lat: 13.03, lng: 77.52 }, drop_details: { lat: 13.0, lng: 77.57 },
      customer: { name: 'Plant A', mobile: { country_code: '+91', number: '9845012345' } },
    });
  });

  it('refuses when Porter offers no such vehicle there, and fails on a fare it cannot read', async () => {
    const none = fakePorter({ status: 200, body: { vehicles: [{ type: '3 Wheeler', fare: { currency: 'INR', minor_amount: 25000 } }] } });
    await expect(none.porter.quote(job, config)).rejects.toMatchObject({ refused: true, message: expect.stringContaining('no 2 Wheeler') });
    for (const fare of [{ currency: 'INR', minor_amount: 65.5 }, { currency: 'USD', minor_amount: 6550 }, { currency: 'INR', minor_amount: 0 }, { currency: 'INR', minor_amount: '6550' }, null]) {
      const odd = fakePorter({ status: 200, body: { vehicles: [{ type: '2 wheeler', fare }] } });
      await expect(odd.porter.quote(job, config)).rejects.toMatchObject({ refused: false });
    }
  });

  it('books: quotes first, then places the order with addresses, contacts and a request id carrying our order number', async () => {
    const { porter: p, calls } = fakePorter(QUOTE, {
      status: 200,
      body: { request_id: 'x', order_id: 'CRN1732081876717', status: 'open', tracking_url: 'https://porter.in/track/CRN1732081876717', estimated_fare_details: { currency: 'INR', minor_amount: 6800 } },
    });
    expect(await p.book(job, config)).toEqual({ externalRef: 'CRN1732081876717', costPaise: 6800, rawStatus: 'open', state: 'SEARCHING', trackingUrl: 'https://porter.in/track/CRN1732081876717' });
    expect(calls.map((c) => c.url)).toEqual(['https://pfe-apigw-uat.porter.in/v1/get_quote', 'https://pfe-apigw-uat.porter.in/v1/orders/create']);
    const sent = JSON.parse(calls[1].body!);
    expect(sent.request_id).toBe(`ORD-2026-27-000123-${NOW.toString(36)}`);
    expect(sent.request_id.length).toBeLessThanOrEqual(32);
    expect(sent.pickup_details.address).toEqual({
      apartment_address: '', street_address1: 'Peenya Phase 2', street_address2: '', landmark: '', city: 'Bengaluru', state: 'Karnataka', pincode: '560058', country: 'India',
      lat: 13.03, lng: 77.52, contact_details: { name: 'Plant A', phone_number: '+919845012345' },
    });
    expect(sent.drop_details.address).toMatchObject({ street_address1: 'Malleswaram 8th Cross', contact_details: { name: 'Depot B', phone_number: '+919900011122' } });
    expect(sent.additional_comments).toBe('Order ORD/2026-27/000123');
    expect(sent.delivery_instructions.instructions_list[0].description).toBe('Documents, 1 package(s), 4.5 kg');
  });

  it('takes the quoted fare when the order answer has none, and keeps only an https tracking link', async () => {
    const { porter: p } = fakePorter(QUOTE, { status: 201, body: { order_id: 'CRN2', tracking_url: 'javascript:alert(1)' } });
    expect(await p.book(job, config)).toEqual({ externalRef: 'CRN2', costPaise: 6550, rawStatus: 'open', state: 'SEARCHING', trackingUrl: null });
    const noId = fakePorter(QUOTE, { status: 200, body: { status: 'open' } });
    await expect(noId.porter.book(job, config)).rejects.toMatchObject({ refused: false, message: expect.stringContaining('dashboard') });
  });

  it("tells a refusal (Porter said no) from a failure (Porter broke, was not reached, or may hold the order already)", async () => {
    const cases: Array<[{ status: number; body: unknown } | Error, boolean, string]> = [
      [{ status: 400, body: { message: 'Pickup location not serviceable' } }, true, 'not serviceable'],
      [{ status: 422, body: { error: { message: 'Insufficient wallet balance', code: 'insufficient_balance' } } }, true, 'Insufficient wallet balance'],
      [{ status: 401, body: { message: 'Unauthorized' } }, true, 'API key'],
      [{ status: 409, body: { error: { code: 'duplicate_request' } } }, false, 'duplicate_request'],
      [{ status: 429, body: { message: 'Too many requests' } }, false, 'Too many'],
      [{ status: 502, body: '<html>bad gateway</html>' }, false, 'HTTP 502'],
      [new Error('connect ETIMEDOUT'), false, 'ETIMEDOUT'],
      [{ status: 200, body: 'not json' }, false, 'not JSON'],
    ];
    for (const [reply, refused, text] of cases) {
      const { porter: p } = fakePorter(reply);
      await expect(p.quote(job, config)).rejects.toMatchObject({ refused, message: expect.stringContaining(text) });
    }
  });

  it('books: a failure while placing is a failure (Porter may hold the order), a failure while pricing is a refusal', async () => {
    const placing: Array<{ status: number; body: unknown } | Error> = [
      new Error('socket hang up'),
      { status: 503, body: 'unavailable' },
      { status: 200, body: new Error('aborted') },
      { status: 409, body: { message: 'duplicate request_id' } },
    ];
    for (const reply of placing) {
      const { porter: p } = fakePorter(QUOTE, reply);
      await expect(p.book(job, config)).rejects.toMatchObject({ refused: false });
    }
    const cut = fakePorter(QUOTE, { status: 200, body: new Error('aborted') });
    await expect(cut.porter.book(job, config)).rejects.toMatchObject({ message: expect.stringContaining('cut off') });
    // Pricing failed: nothing was placed, and the message says so.
    for (const reply of [new Error('connect ETIMEDOUT'), { status: 502, body: 'bad gateway' }, { status: 200, body: new Error('aborted') }]) {
      const { porter: p, calls } = fakePorter(reply);
      await expect(p.book(job, config)).rejects.toMatchObject({ refused: true, message: expect.stringContaining('nothing was placed') });
      expect(calls).toHaveLength(1);
    }
    // A refusal while pricing stays as it was said.
    const refused = fakePorter({ status: 400, body: { message: 'Pickup location not serviceable' } });
    await expect(refused.porter.book(job, config)).rejects.toMatchObject({ refused: true, message: 'Porter refused: Pickup location not serviceable' });
  });

  it('does not believe a fare of 0 in the order answer: the quote is kept', async () => {
    const zero = fakePorter(QUOTE, { status: 200, body: { order_id: 'CRN3', estimated_fare_details: { currency: 'INR', minor_amount: 0 }, estimated_price: { currency: 'INR', minor_amount: 0 } } });
    expect((await zero.porter.book(job, config)).costPaise).toBe(6550);
    const second = fakePorter(QUOTE, { status: 200, body: { order_id: 'CRN3', estimated_fare_details: { currency: 'INR', minor_amount: 0 }, estimated_price: { currency: 'INR', minor_amount: 7000 } } });
    expect((await second.porter.book(job, config)).costPaise).toBe(7000);
  });

  it("reads Porter's own code in a 2xx answer: a body saying 4xx is a refusal, 5xx a failure", async () => {
    const no = fakePorter({ status: 200, body: { code: 400, message: 'Order cannot be cancelled now' } });
    await expect(no.porter.cancel('CRN7', config)).rejects.toMatchObject({ refused: true, message: expect.stringContaining('cannot be cancelled') });
    const broke = fakePorter({ status: 200, body: { code: 500, message: 'Internal error' } });
    await expect(broke.porter.cancel('CRN7', config)).rejects.toMatchObject({ refused: false });
    const key = fakePorter({ status: 200, body: { code: 401, message: 'Unauthorized' } });
    await expect(key.porter.cancel('CRN7', config)).rejects.toMatchObject({ refused: true, message: expect.stringContaining('API key') });
    const ok = fakePorter({ status: 200, body: { code: 201, message: 'ok' } });
    await expect(ok.porter.cancel('CRN7', config)).resolves.toBeUndefined();
  });

  it('cancels, and looks an order up on the track path set, with the rider', async () => {
    const { porter: p, calls } = fakePorter(
      { status: 200, body: { code: 200, message: 'order got cancelled successfully!!' } },
      { status: 200, body: { order_id: 'CRN7', status: 'live', partner_info: { name: 'Ravi K', vehicle_number: 'KA01AB1234', mobile: { country_code: '+91', mobile_number: '9000000000' } }, tracking_url: 'https://porter.in/t/7' } },
      { status: 200, body: { order_id: 'CRN7', status: 'ended' } },
      { status: 404, body: { message: 'Order not found' } },
      { status: 200, body: { order_id: 'CRN7' } },
    );
    await p.cancel('CRN7', config);
    expect(calls[0]).toMatchObject({ url: 'https://pfe-apigw-uat.porter.in/v1/orders/CRN7/cancel', method: 'POST' });
    expect(await p.track('CRN7', config)).toMatchObject({ externalRef: 'CRN7', rawStatus: 'live', state: 'PICKED_UP', courierName: 'Ravi K', courierVehicle: 'KA01AB1234', trackingUrl: 'https://porter.in/t/7', dedupeKey: 'poll:live:KA01AB1234' });
    expect(calls[1]).toMatchObject({ url: 'https://pfe-apigw-uat.porter.in/v1/orders/CRN7', method: 'GET' });
    expect(await p.track('CRN7', { ...config, trackVersion: 'v1.1', environment: 'production' })).toMatchObject({ state: 'DELIVERED' });
    expect(calls[2].url).toBe('https://pfe-apigw.porter.in/v1.1/orders/CRN7');
    await expect(p.track('CRN7', config)).rejects.toMatchObject({ refused: true });
    await expect(p.track('CRN7', config)).rejects.toMatchObject({ refused: false, message: expect.stringContaining('without a status') });
  });

  it("maps Porter's statuses and webhook events onto ours", () => {
    expect(['open', 'reopened', 'order_reopen'].map(porterState)).toEqual(['SEARCHING', 'SEARCHING', 'SEARCHING']);
    expect(['accepted', 'order_accepted', 'Accepted'].map(porterState)).toEqual(['COURIER_ASSIGNED', 'COURIER_ASSIGNED', 'COURIER_ASSIGNED']);
    expect(['live', 'order_start_trip'].map(porterState)).toEqual(['PICKED_UP', 'PICKED_UP']);
    expect(['ended', 'order_end_job', 'Order Ended'].map(porterState)).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED']);
    expect(['cancelled', 'order_cancel'].map(porterState)).toEqual(['CANCELLED', 'CANCELLED']);
    expect(porterState('scheduled')).toBeNull();
    expect(porterState(null)).toBeNull();
  });

  it('reads money only as whole paise in rupees', () => {
    expect(porterPaise({ currency: 'INR', minor_amount: 6550 })).toBe(6550);
    expect(porterPaise({ minor_amount: 100 })).toBe(100);
    expect(porterPaise({ currency: 'INR', minor_amount: -1 })).toBeNull();
    expect(porterPaise({ currency: 'INR', minor_amount: 1.5 })).toBeNull();
    expect(porterPaise(6550)).toBeNull();
  });

  it('accepts callbacks carrying the webhook secret in the header set up, and nothing else', () => {
    const raw = Buffer.from('{"order_id":"CRN1","event":"order_accepted"}');
    expect(porter.verifyWebhook(raw, { authorization: 'cb-secret-123' }, 'cb-secret-123', config)).toBe(true);
    expect(porter.verifyWebhook(raw, { authorization: 'Bearer cb-secret-123' }, 'cb-secret-123', config)).toBe(true);
    expect(porter.verifyWebhook(raw, { authorization: 'Bearer cb-secret-12' }, 'cb-secret-123', config)).toBe(false);
    expect(porter.verifyWebhook(raw, { 'x-porter-token': 'cb-secret-123' }, 'cb-secret-123', config)).toBe(false);
    expect(porter.verifyWebhook(raw, { 'x-porter-token': 'cb-secret-123' }, 'cb-secret-123', { ...config, webhookHeader: 'x-porter-token' })).toBe(true);
    expect(porter.verifyWebhook(raw, {}, 'cb-secret-123', config)).toBe(false);
    // No secret set up: nothing is accepted, not even an empty header.
    expect(porter.verifyWebhook(raw, { authorization: 'Bearer ' }, '', config)).toBe(false);
    expect(porter.verifyWebhook(raw, { authorization: 'x' }, '', config)).toBe(false);
    expect(porter.verifyWebhook(raw, { authorization: '' }, '', config)).toBe(false);
    expect(porter.verifyWebhook(raw, { authorization: '  ' }, '', config)).toBe(false);
  });

  it('reads webhook events, keyed by event and time so a repeat is applied once', () => {
    const [u] = porter.parseWebhook({ order_id: 'CRN1', event: 'order_accepted', event_ts: 1733300000, partner_info: { name: 'Ravi', vehicle_number: 'KA01' } });
    expect(u).toMatchObject({ externalRef: 'CRN1', rawStatus: 'order_accepted', state: 'COURIER_ASSIGNED', courierName: 'Ravi', courierVehicle: 'KA01', dedupeKey: 'webhook:order_accepted:1733300000' });
    const [s] = porter.parseWebhook({ order_details: { order_id: 'CRN2' }, status: 'order_end_job' });
    expect(s.dedupeKey).toMatch(/^webhook:order_end_job:[0-9a-f]{16}$/);
    expect(s).toMatchObject({ externalRef: 'CRN2', state: 'DELIVERED' });
    // Without a time, the same body is the same event, and a different body (another rider after a reopen) is not.
    const [again] = porter.parseWebhook({ order_details: { order_id: 'CRN2' }, status: 'order_end_job' });
    expect(again.dedupeKey).toBe(s.dedupeKey);
    const [first] = porter.parseWebhook({ order_id: 'CRN4', event: 'order_accepted', partner_info: { name: 'Ravi', vehicle_number: 'KA01' } });
    const [second] = porter.parseWebhook({ order_id: 'CRN4', event: 'order_accepted', partner_info: { name: 'Suma', vehicle_number: 'KA02' } });
    expect(first.dedupeKey).not.toBe(second.dedupeKey);
    expect(porter.parseWebhook({ event: 'order_accepted' })).toEqual([]);
    expect(porter.parseWebhook({ order_id: 'CRN3' })).toEqual([]);
    expect(porter.parseWebhook(null)).toEqual([]);
  });
});
