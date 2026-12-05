import { HubArea, hubServes, normaliseHolidays, rankHubs, validateHubCode, validateOpeningHours } from './hubs';
import type { CityZones, ZoneRef } from './zones';

const square = (minLng: number, minLat: number, maxLng: number, maxLat: number): ZoneRef['geometry'] => ({
  type: 'Polygon',
  coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
});

const north: ZoneRef = { id: 'z-north', kind: 'SERVICEABLE', geometry: square(77.5, 13.0, 77.7, 13.1), pincodes: ['560064'] };
const south: ZoneRef = { id: 'z-south', kind: 'SERVICEABLE', geometry: square(77.5, 12.8, 77.7, 12.9), pincodes: ['560076'] };
const airport: ZoneRef = { id: 'z-air', kind: 'EXCLUDED', geometry: null, pincodes: ['560300'] };
const blr: CityZones = { id: 'blr', code: 'bengaluru', name: 'Bengaluru', zones: [north, south, airport] };

const hub = (over: Partial<HubArea>): HubArea => {
  const h = { id: 'h', code: 'H', cityId: 'blr', priority: 100, lat: 12.97, lng: 77.6, pincodes: [], zones: [], ...over };
  return { wholeCity: h.zones.length === 0 && h.pincodes.length === 0, ...h };
};

describe('hub codes', () => {
  it('takes a merchant code of letters, digits and . _ - up to 40 characters', () => {
    expect(validateHubCode('WH-01')).toEqual({ ok: true, code: 'WH-01' });
    expect(validateHubCode(' 70012345 ')).toEqual({ ok: true, code: '70012345' });
    expect(validateHubCode('a'.repeat(40)).ok).toBe(true);
  });
  it('refuses empty, long and path-like codes', () => {
    for (const bad of ['', ' ', 'a'.repeat(41), 'WH/01', 'WH 01', '../x']) expect(validateHubCode(bad).ok).toBe(false);
  });
});

describe('opening hours', () => {
  it('keeps up to three windows a day, sorted, and leaves missing days closed', () => {
    const r = validateOpeningHours({ mon: [{ from: '14:00', to: '21:00' }, { from: '09:00', to: '13:00' }], sat: [{ from: '10:00', to: '24:00' }] });
    expect(r).toEqual({
      ok: true,
      hours: { mon: [{ from: '09:00', to: '13:00' }, { from: '14:00', to: '21:00' }], tue: [], wed: [], thu: [], fri: [], sat: [{ from: '10:00', to: '24:00' }], sun: [] },
    });
  });
  it('refuses a window that ends before it starts, overlaps another, or is not a time', () => {
    expect(validateOpeningHours({ mon: [{ from: '21:00', to: '09:00' }] }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '09:00', to: '09:00' }] }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '09:00', to: '13:00' }, { from: '12:59', to: '15:00' }] }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '9:00', to: '13:00' }] }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '09:00', to: '24:30' }] }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '24:00', to: '24:00' }] }).ok).toBe(false);
  });
  it('lets one window end exactly when the next starts', () => {
    expect(validateOpeningHours({ mon: [{ from: '09:00', to: '13:00' }, { from: '13:00', to: '15:00' }] }).ok).toBe(true);
  });
  it('refuses unknown days, more than three windows and stray fields', () => {
    expect(validateOpeningHours({ monday: [] }).ok).toBe(false);
    const four = ['06', '09', '12', '15'].map((h) => ({ from: `${h}:00`, to: `${h}:30` }));
    expect(validateOpeningHours({ mon: four }).ok).toBe(false);
    expect(validateOpeningHours({ mon: [{ from: '09:00', to: '10:00', note: 'x' }] }).ok).toBe(false);
    expect(validateOpeningHours(null).ok).toBe(false);
    expect(validateOpeningHours([]).ok).toBe(false);
  });
});

describe('holidays', () => {
  it('keeps real dates, unique and sorted', () => {
    expect(normaliseHolidays(['2026-12-25', '2026-01-26', '2026-12-25'])).toEqual({ ok: true, holidays: ['2026-01-26', '2026-12-25'] });
  });
  it('refuses dates that do not exist and other formats', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '25-12-2026', '2026-1-1', 'tomorrow']) expect(normaliseHolidays([bad]).ok).toBe(false);
  });
  it('refuses more than two years of holidays', () => {
    const many = Array.from({ length: 731 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    expect(normaliseHolidays(many).ok).toBe(false);
  });
});

describe('which hubs serve a place', () => {
  const inNorth = { lat: 13.05, lng: 77.6 };
  const inSouth = { lat: 12.85, lng: 77.6 };

  it('serves the whole city when the hub names no zones and no PIN codes', () => {
    const h = hub({});
    expect(hubServes(h, blr, inNorth)).toBe(true);
    expect(hubServes(h, blr, { pincode: '560076' })).toBe(true);
  });
  it('serves only its own zones when it names some', () => {
    const h = hub({ zones: [north] });
    expect(hubServes(h, blr, inNorth)).toBe(true);
    expect(hubServes(h, blr, inSouth)).toBe(false);
    expect(hubServes(h, blr, { pincode: '560064' })).toBe(true);
    expect(hubServes(h, blr, { pincode: '560076' })).toBe(false);
  });
  it('serves its own PIN codes and prefixes', () => {
    const h = hub({ pincodes: ['560076', '5601'] });
    expect(hubServes(h, blr, { pincode: '560076' })).toBe(true);
    expect(hubServes(h, blr, { pincode: '560102' })).toBe(false);
    expect(hubServes(h, blr, { pincode: '560103', ...inNorth })).toBe(true);
  });
  it('serves nothing, not the whole city, when the only zone it named was switched off', () => {
    const h = hub({ zones: [], wholeCity: false });
    expect(hubServes(h, blr, inNorth)).toBe(false);
    expect(hubServes(h, blr, { pincode: '560064' })).toBe(false);
  });
  it('never serves what its city does not: outside every zone, or in an excluded one', () => {
    expect(hubServes(hub({}), blr, { lat: 12.3, lng: 76.6 })).toBe(false);
    expect(hubServes(hub({ pincodes: ['560'] }), blr, { pincode: '560300' })).toBe(false);
  });
  it('cannot decide a place with neither a PIN code nor a point, so it does not serve it', () => {
    expect(hubServes(hub({}), blr, {})).toBe(false);
  });
});

describe('ranking hubs', () => {
  const near = hub({ id: 'near', code: 'NEAR', lat: 13.04, lng: 77.6 });
  const far = hub({ id: 'far', code: 'FAR', lat: 12.85, lng: 77.6 });
  const first = hub({ id: 'first', code: 'FIRST', lat: 12.85, lng: 77.61, priority: 10 });

  it('puts the lowest priority number first, then the nearest, and gives the distance', () => {
    const ranked = rankHubs([far, near, first], { lat: 13.05, lng: 77.6 });
    expect(ranked.map((r) => r.hub.id)).toEqual(['first', 'near', 'far']);
    expect(ranked[1].distanceKm).toBeCloseTo(1.1, 1);
  });
  it('orders by priority then code when the place has no point', () => {
    const ranked = rankHubs([near, far, first], { pincode: '560064' });
    expect(ranked.map((r) => r.hub.id)).toEqual(['first', 'far', 'near']);
    expect(ranked[0].distanceKm).toBeNull();
  });
  it('does not change the list it was given', () => {
    const list = [far, near];
    rankHubs(list, { lat: 13.05, lng: 77.6 });
    expect(list.map((h) => h.id)).toEqual(['far', 'near']);
  });
});
