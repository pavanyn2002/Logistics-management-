import { CityZones, Geometry, PlaceRef, cityAt, normalisePincodes, resolveSameCity, validateGeometry, zoneContains } from './zones';

// A square around central Bengaluru with a hole over the old airport (GeoJSON order: [longitude, latitude]).
const square: Geometry = {
  type: 'Polygon',
  coordinates: [
    [[77.5, 12.9], [77.7, 12.9], [77.7, 13.1], [77.5, 13.1], [77.5, 12.9]],
    [[77.65, 12.94], [77.68, 12.94], [77.68, 12.97], [77.65, 12.97], [77.65, 12.94]],
  ],
};
const MG_ROAD: PlaceRef = { lat: 12.975, lng: 77.606, pincode: '560001' };
const OLD_AIRPORT: PlaceRef = { lat: 12.955, lng: 77.665, pincode: '560017' };
const MYSURU: PlaceRef = { lat: 12.295, lng: 76.639, pincode: '570001' };

const zone = (over: Partial<CityZones['zones'][number]> = {}): CityZones['zones'][number] => ({
  id: 'z1', kind: 'SERVICEABLE', geometry: null, pincodes: [], ...over,
});
const blr = (zones: CityZones['zones']): CityZones => ({ id: 'blr', code: 'bengaluru', name: 'Bengaluru', zones });
const mys = (zones: CityZones['zones']): CityZones => ({ id: 'mys', code: 'mysuru', name: 'Mysuru', zones });

describe('zone geometry', () => {
  it('accepts a closed polygon and gives its bounding box', () => {
    expect(validateGeometry(square)).toEqual({ ok: true, bbox: { minLng: 77.5, minLat: 12.9, maxLng: 77.7, maxLat: 13.1 } });
  });

  it('accepts a multipolygon', () => {
    const multi = { type: 'MultiPolygon', coordinates: [square.coordinates, [[[76.6, 12.2], [76.7, 12.2], [76.7, 12.3], [76.6, 12.2]]]] };
    expect(validateGeometry(multi)).toMatchObject({ ok: true, bbox: { minLng: 76.6, maxLng: 77.7 } });
  });

  it.each([
    ['another geometry type', { type: 'Point', coordinates: [77.5, 12.9] }, /Polygon or MultiPolygon/],
    ['an open ring', { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 12.9], [77.7, 13.1], [77.5, 13.1]]] }, /closed/],
    ['a ring of three points', { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 12.9], [77.5, 12.9]]] }, /at least 4/],
    ['a latitude out of range', { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 95], [77.7, 13.1], [77.5, 12.9]]] }, /longitude, latitude/],
    ['a non-number', { type: 'Polygon', coordinates: [[[77.5, 12.9], ['77.7', 12.9], [77.7, 13.1], [77.5, 12.9]]] }, /longitude, latitude/],
    ['no rings', { type: 'Polygon', coordinates: [] }, /at least one ring/],
  ])('refuses %s', (_name, geometry, message) => {
    const result = validateGeometry(geometry);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(message);
  });

  it('refuses a polygon with too many points', () => {
    const ring = Array.from({ length: 5001 }, (_, i) => [77.5 + i / 1e5, 12.9 + (i % 2) / 1e3]);
    ring.push(ring[0]);
    const result = validateGeometry({ type: 'Polygon', coordinates: [ring] });
    expect(!result.ok && result.message).toMatch(/at most 5000 points/);
  });
});

describe('what a zone contains', () => {
  it('uses the polygon when the place has coordinates, holes excluded', () => {
    const z = zone({ geometry: square, pincodes: ['560'] });
    expect(zoneContains(z, MG_ROAD)).toBe(true);
    expect(zoneContains(z, OLD_AIRPORT)).toBe(false);
    // Coordinates outside decide even when the PIN code matches.
    expect(zoneContains(z, { ...MYSURU, pincode: '560001' })).toBe(false);
  });

  it('uses the PIN code when the place has no coordinates or the zone no polygon', () => {
    expect(zoneContains(zone({ geometry: square, pincodes: ['560'] }), { pincode: '560017' })).toBe(true);
    expect(zoneContains(zone({ pincodes: ['560017'] }), OLD_AIRPORT)).toBe(true);
    expect(zoneContains(zone({ pincodes: ['560017'] }), { pincode: '560018' })).toBe(false);
  });

  it('contains nothing it cannot decide', () => {
    expect(zoneContains(zone({ geometry: square }), { pincode: '560001' })).toBe(false);
    expect(zoneContains(zone({ pincodes: ['560'] }), { lat: 12.97, lng: 77.6 })).toBe(false);
    expect(zoneContains(zone({ pincodes: ['560'] }), { pincode: 'abc' })).toBe(false);
  });
});

describe('PIN code lists', () => {
  it('keeps unique 3 to 6 digit prefixes, sorted', () => {
    expect(normalisePincodes([' 560', '560001', '560', '5621'])).toEqual({ ok: true, pincodes: ['560', '560001', '5621'] });
  });

  it('refuses anything else', () => {
    expect(normalisePincodes(['56'])).toMatchObject({ ok: false });
    expect(normalisePincodes(['060001'])).toMatchObject({ ok: false });
    expect(normalisePincodes(['5600011'])).toMatchObject({ ok: false });
  });
});

describe('a same-city trip', () => {
  const cities = [
    blr([zone({ geometry: square, pincodes: ['560'] }), zone({ id: 'z2', kind: 'EXCLUDED', pincodes: ['560300'] })]),
    mys([zone({ id: 'z3', pincodes: ['570'] })]),
  ];

  it('is served when both ends are in one city', () => {
    expect(resolveSameCity(cities, MG_ROAD, { pincode: '560038' })).toEqual({ ok: true, city: cities[0] });
  });

  it('is refused when an end is in an excluded zone', () => {
    const result = resolveSameCity(cities, MG_ROAD, { pincode: '560300' });
    expect(result).toMatchObject({ ok: false, code: 'NOT_SERVICEABLE' });
    expect(!result.ok && result.message).toMatch(/drop/i);
  });

  it('is refused when an end is outside every zone, naming the end', () => {
    const result = resolveSameCity(cities, { pincode: '400001' }, MG_ROAD);
    expect(!result.ok && result.message).toMatch(/pickup/i);
  });

  it('is refused across two cities', () => {
    const result = resolveSameCity(cities, MG_ROAD, MYSURU);
    expect(result).toMatchObject({ ok: false, code: 'CROSS_CITY' });
    expect(!result.ok && result.message).toMatch(/Bengaluru.*Mysuru/);
  });

  it('asks for a PIN code or coordinates when an end has neither', () => {
    expect(resolveSameCity(cities, {}, MG_ROAD)).toMatchObject({ ok: false, code: 'PLACE_REQUIRED' });
  });

  it('picks the city both ends share when zones of two cities overlap', () => {
    const overlap = [mys([zone({ id: 'm', pincodes: ['560001', '570'] })]), ...cities.slice(0, 1)];
    expect(resolveSameCity(overlap, { pincode: '560001' }, { pincode: '560038' })).toMatchObject({ ok: true, city: { code: 'bengaluru' } });
  });
});

describe('the city a position is in (driver presence)', () => {
  const cities = [blr([zone({ geometry: square })]), mys([zone({ id: 'z3', pincodes: ['570'] })])];

  it('finds the city whose zone shape holds a GPS position, and none outside or in a hole', () => {
    expect(cityAt(cities, { lat: MG_ROAD.lat, lng: MG_ROAD.lng })?.id).toBe('blr');
    expect(cityAt(cities, { lat: OLD_AIRPORT.lat, lng: OLD_AIRPORT.lng })).toBeNull();
    // A position alone cannot be placed in a zone of PIN codes only (geocoding comes with maps, L17).
    expect(cityAt(cities, { lat: MYSURU.lat, lng: MYSURU.lng })).toBeNull();
    expect(cityAt(cities, MYSURU)?.id).toBe('mys');
  });
});
