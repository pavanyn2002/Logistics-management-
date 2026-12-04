import { MapplsMaps } from './mappls';
import { TEST_PLACES, TEST_ROAD_FACTOR, TestMaps } from './mock';
import { FetchLike, MapsError } from './types';

const TOKEN = 'abcdefghijklmnop1234';
const PEENYA = { lat: 13.0285, lng: 77.5197 };
const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };

/** A fake Mappls: answers each call with the next reply and records the URLs asked. */
function fake(...replies: ({ status: number; body?: unknown } | Error)[]) {
  const urls: string[] = [];
  const http: FetchLike = async (url) => {
    urls.push(url);
    const r = replies.shift();
    if (!r) throw new Error('no reply left');
    if (r instanceof Error) throw r;
    // A 204 carries no body, as a real one does.
    return { status: r.status, text: async () => (r.status === 204 ? '' : typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {})) };
  };
  return { urls, adapter: new MapplsMaps(http, { route: 'https://route.test', search: 'https://search.test' }) };
}

describe('MapplsMaps', () => {
  const config = new MapplsMaps().checkConfig({ accessToken: TOKEN });

  it('checks its settings: a real-looking key, the truck profile on by default, nothing unknown', () => {
    expect(config).toEqual({ accessToken: TOKEN, truckProfile: true });
    expect(new MapplsMaps().checkConfig({ accessToken: TOKEN, truckProfile: false })).toEqual({ accessToken: TOKEN, truckProfile: false });
    expect(() => new MapplsMaps().checkConfig({ accessToken: 'short' })).toThrow(MapsError);
    expect(() => new MapplsMaps().checkConfig({ accessToken: `${TOKEN}&x=1` })).toThrow(MapsError);
    expect(() => new MapplsMaps().checkConfig({ accessToken: TOKEN, region: 'IND' })).toThrow('Unknown setting "region"');
  });

  it('asks route_adv with the trucking profile, longitude first, and reads metres and seconds', async () => {
    const f = fake({ status: 200, body: { code: 'Ok', routes: [{ distance: 6890.4, duration: 1210.6 }, { distance: 1, duration: 1 }] } });
    expect(await f.adapter.route([PEENYA, MALLESWARAM], 'TRUCK', config)).toEqual({ distanceM: 6890, durationS: 1211 });
    expect(f.urls[0]).toBe(`https://route.test/route/direction/route_adv/trucking/77.519700,13.028500;77.570900,13.003500?steps=false&overview=false&access_token=${TOKEN}`);
  });

  it('routes goods vehicles as cars when the truck profile is off, and two-wheelers as bikes', async () => {
    const f = fake({ status: 200, body: { code: 'Ok', routes: [{ distance: 10, duration: 5 }] } }, { status: 200, body: { code: 'Ok', routes: [{ distance: 10, duration: 5 }] } });
    await f.adapter.route([PEENYA, MALLESWARAM], 'TRUCK', { ...config, truckProfile: false });
    await f.adapter.route([PEENYA, MALLESWARAM], 'TWO_WHEELER', config);
    expect(f.urls[0]).toContain('/route_adv/driving/');
    expect(f.urls[1]).toContain('/route_adv/biking/');
  });

  it('gives no route for NoRoute, nothing found, or an answer without numbers', async () => {
    const f = fake({ status: 200, body: { code: 'NoRoute', routes: [] } }, { status: 204 }, { status: 200, body: { code: 'Ok', routes: [{ distance: 'far' }] } });
    expect(await f.adapter.route([PEENYA, MALLESWARAM], 'TRUCK', config)).toBeNull();
    expect(await f.adapter.route([PEENYA, MALLESWARAM], 'TRUCK', config)).toBeNull();
    expect(await f.adapter.route([PEENYA, MALLESWARAM], 'TRUCK', config)).toBeNull();
  });

  it('tells a refusal (bad key, limit) from an unreachable or broken service', async () => {
    const f = fake({ status: 401 }, { status: 403 }, { status: 503 }, new Error('ECONNRESET'), { status: 200, body: '<html>' });
    const refusal = async () => f.adapter.route([PEENYA, MALLESWARAM], 'CAR', config).catch((e: MapsError) => e);
    expect(await refusal()).toMatchObject({ refused: true });
    expect(await refusal()).toMatchObject({ refused: true, message: expect.stringContaining('limit') });
    expect(await refusal()).toMatchObject({ refused: false, message: 'Mappls answered 503' });
    expect(await refusal()).toMatchObject({ refused: false, message: expect.stringContaining('ECONNRESET') });
    expect(await refusal()).toMatchObject({ refused: false, message: expect.stringContaining('not JSON') });
  });

  it('searches the geocoder, keeps answers in India with an address, nearest first', async () => {
    const f = fake({
      status: 200,
      body: {
        copResults: [
          { formattedAddress: 'ITPL Main Road, Whitefield, Bengaluru', latitude: '12.9857', longitude: '77.7337', pincode: '560066', locality: 'Whitefield' },
          { formattedAddress: '8th Cross, Malleswaram, Bengaluru', latitude: 13.0035, longitude: 77.5709, pincode: '560003', street: '8th Cross' },
          { formattedAddress: 'Nowhere', latitude: 0, longitude: 0 },
          { latitude: 13, longitude: 77 },
        ],
      },
    });
    const found = await f.adapter.search('cross road', PEENYA, 5, config);
    expect(found).toEqual([
      { name: '8th Cross', address: '8th Cross, Malleswaram, Bengaluru', lat: 13.0035, lng: 77.5709, pincode: '560003' },
      { name: 'Whitefield', address: 'ITPL Main Road, Whitefield, Bengaluru', lat: 12.9857, lng: 77.7337, pincode: '560066' },
    ]);
    const url = new URL(f.urls[0]);
    expect([url.origin + url.pathname, url.searchParams.get('address'), url.searchParams.get('itemCount'), url.searchParams.get('access_token')]).toEqual(['https://search.test/search/address/geocode', 'cross road', '5', TOKEN]);
  });

  it('takes a single geocode answer given as an object, and nothing for none', async () => {
    const f = fake({ status: 200, body: { copResults: { formattedAddress: 'KR Market, Bengaluru', latitude: 12.9634, longitude: 77.5775, pincode: 'none' } } }, { status: 204 });
    expect(await f.adapter.search('kr market', null, 5, config)).toEqual([{ name: 'KR Market', address: 'KR Market, Bengaluru', lat: 12.9634, lng: 77.5775, pincode: null }]);
    expect(await f.adapter.search('nothing', null, 5, config)).toEqual([]);
  });

  it('reverse geocodes a point to its formatted address and PIN code', async () => {
    const f = fake({ status: 200, body: { responseCode: 200, results: [{ formatted_address: '12, 2nd Stage, Peenya, Bengaluru, Karnataka, 560058', pincode: '560058', poi: '', street: '2nd Stage Main Road' }] } }, { status: 200, body: { results: [] } });
    expect(await f.adapter.reverse(PEENYA, config)).toEqual({ name: '2nd Stage Main Road', address: '12, 2nd Stage, Peenya, Bengaluru, Karnataka, 560058', lat: PEENYA.lat, lng: PEENYA.lng, pincode: '560058' });
    expect(new URL(f.urls[0]).searchParams.get('lat')).toBe('13.0285');
    expect(await f.adapter.reverse(PEENYA, config)).toBeNull();
  });
});

describe('TestMaps', () => {
  const t = new TestMaps();
  const config = t.checkConfig({});

  it('makes roads longer than the straight line through every point, at city speed', async () => {
    const r = await t.route([PEENYA, MALLESWARAM], 'TRUCK', config);
    expect(r!.distanceM).toBeGreaterThan(6000 * TEST_ROAD_FACTOR);
    expect(r!.durationS).toBe(Math.round((r!.distanceM / 1000 / 20) * 3600));
    const via = await t.route([PEENYA, MALLESWARAM, PEENYA], 'TRUCK', config);
    expect(via!.distanceM).toBeCloseTo(2 * r!.distanceM, -1);
  });

  it('finds its places by every word typed, nearest first, and the address near a point', async () => {
    expect((await t.search('bengaluru', MALLESWARAM, 2, config)).map((p) => p.name)).toEqual(['Malleswaram 8th Cross', 'Yeshwanthpur APMC Yard']);
    expect(await t.search('peenya 560058', null, 5, config)).toEqual([TEST_PLACES[0]]);
    expect(await t.search('mumbai', null, 5, config)).toEqual([]);
    expect(await t.reverse({ lat: 13.029, lng: 77.52 }, config)).toMatchObject({ name: 'Peenya 2nd Stage', pincode: '560058', lat: 13.029 });
    expect(await t.reverse({ lat: 15, lng: 75 }, config)).toBeNull();
  });

  it('tries the failure paths on request and refuses unknown settings', async () => {
    await expect(t.route([PEENYA, MALLESWARAM], 'CAR', t.checkConfig({ unreachable: true }))).rejects.toMatchObject({ refused: false });
    expect(await t.route([PEENYA, MALLESWARAM], 'CAR', t.checkConfig({ noRoute: true }))).toBeNull();
    expect(() => t.checkConfig({ fast: true })).toThrow('Unknown setting "fast"');
    expect(() => t.checkConfig({ noRoute: 'yes' })).toThrow(MapsError);
  });
});
