import { describe, expect, it } from 'vitest';
import { type CityForm, type ZoneForm, cityBody, parseGeometry, parsePincodes, pointCount, validateCity, validateZone, zoneBody, zoneContentError } from './zones';

const square = { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 12.9], [77.7, 13.1], [77.5, 13.1], [77.5, 12.9]]] };
const zoneForm = (over: Partial<ZoneForm> = {}): ZoneForm => ({ name: 'Central', kind: 'SERVICEABLE', pincodes: '', geometry: '', active: true, ...over });
const cityForm = (over: Partial<CityForm> = {}): CityForm => ({
  code: 'bengaluru', name: 'Bengaluru', stateCode: '29', timezone: 'Asia/Kolkata', centreLat: '12.97', centreLng: '77.59', scheduledTransitDays: '1', active: true, ...over,
});

describe('parsePincodes', () => {
  it('accepts PIN codes and 3 to 5 digit prefixes separated by commas, spaces or lines, sorted as text (as the API) and unique', () => {
    expect(parsePincodes('560017, 560\n5601 560017;560034')).toEqual({ ok: true, pincodes: ['560', '560017', '560034', '5601'] });
  });

  it('treats blank as no PIN codes', () => {
    expect(parsePincodes('  ')).toEqual({ ok: true, pincodes: [] });
  });

  it('names the first bad entry', () => {
    expect(parsePincodes('560017, 56, 0560')).toEqual({ ok: false, message: expect.stringContaining('"56"') });
    expect(parsePincodes('0560')).toEqual({ ok: false, message: expect.stringContaining('"0560"') });
    expect(parsePincodes('5600171')).toEqual({ ok: false, message: expect.stringContaining('"5600171"') });
  });

  it('refuses more than 2,000 PIN codes', () => {
    const many = Array.from({ length: 2001 }, (_, i) => String(100000 + i)).join(',');
    expect(parsePincodes(many)).toEqual({ ok: false, message: expect.stringMatching(/at most 2000/) });
  });
});

describe('parseGeometry', () => {
  it('treats blank as no shape', () => {
    expect(parseGeometry('')).toEqual({ ok: true, geometry: null });
  });

  it('accepts a Polygon, and unwraps a Feature or a one-feature FeatureCollection', () => {
    expect(parseGeometry(JSON.stringify(square))).toMatchObject({ ok: true, geometry: { type: 'Polygon' } });
    expect(parseGeometry(JSON.stringify({ type: 'Feature', geometry: square }))).toMatchObject({ ok: true });
    expect(parseGeometry(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: square }] }))).toMatchObject({ ok: true });
  });

  it('refuses a FeatureCollection with more than one feature', () => {
    const fc = { type: 'FeatureCollection', features: [{ geometry: square }, { geometry: square }] };
    expect(parseGeometry(JSON.stringify(fc))).toEqual({ ok: false, message: expect.stringMatching(/exactly one/) });
  });

  it('refuses text that is not JSON, and shapes that are not polygons', () => {
    expect(parseGeometry('{ nope')).toEqual({ ok: false, message: expect.stringMatching(/not valid JSON/) });
    expect(parseGeometry(JSON.stringify({ type: 'Point', coordinates: [77.5, 12.9] }))).toEqual({ ok: false, message: expect.stringMatching(/Polygon or MultiPolygon/) });
  });

  it('refuses open rings, short rings and points out of range', () => {
    const open = { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 12.9], [77.7, 13.1], [77.5, 13.1]]] };
    expect(parseGeometry(JSON.stringify(open))).toEqual({ ok: false, message: expect.stringMatching(/closed/) });
    const short = { type: 'Polygon', coordinates: [[[77.5, 12.9], [77.7, 12.9], [77.5, 12.9]]] };
    expect(parseGeometry(JSON.stringify(short))).toEqual({ ok: false, message: expect.stringMatching(/at least 4 points/) });
    const swapped = { type: 'Polygon', coordinates: [[[12.9, 177.5], [12.9, 177.7], [13.1, 177.7], [12.9, 177.5]]] };
    expect(parseGeometry(JSON.stringify(swapped))).toEqual({ ok: false, message: expect.stringMatching(/longitude, latitude/) });
  });

  it('counts the points of a stored shape', () => {
    expect(pointCount(square as never)).toBe(5);
    expect(pointCount(null)).toBe(0);
  });
});

describe('zones', () => {
  it('needs a shape or PIN codes, and an excluded zone needs PIN codes', () => {
    expect(zoneContentError('SERVICEABLE', false, 0)).toMatch(/shape, PIN codes, or both/);
    expect(zoneContentError('SERVICEABLE', true, 0)).toBeNull();
    expect(zoneContentError('EXCLUDED', true, 0)).toMatch(/excluded zone needs its PIN codes/);
    expect(zoneContentError('EXCLUDED', false, 3)).toBeNull();
  });

  it('puts each problem on the field to fix', () => {
    expect(validateZone(zoneForm())).toEqual({ geometry: expect.stringMatching(/shape, PIN codes/) });
    expect(validateZone(zoneForm({ kind: 'EXCLUDED', geometry: JSON.stringify(square) }))).toEqual({ pincodes: expect.stringMatching(/excluded/) });
    expect(validateZone(zoneForm({ name: 'X', pincodes: '12' }))).toEqual({ name: expect.any(String), pincodes: expect.any(String) });
  });

  it('builds a body with clean PIN codes and the shape, or null for no shape', () => {
    expect(zoneBody(zoneForm({ name: ' Central ', pincodes: '560017 560001' }))).toEqual({
      name: 'Central', kind: 'SERVICEABLE', active: true, pincodes: ['560001', '560017'], geometry: null,
    });
  });
});

describe('cities', () => {
  it('accepts a full city and builds its body', () => {
    expect(validateCity(cityForm(), 'create')).toEqual({});
    expect(cityBody(cityForm(), 'create')).toEqual({
      code: 'bengaluru', name: 'Bengaluru', stateCode: '29', timezone: 'Asia/Kolkata', centreLat: 12.97, centreLng: 77.59, scheduledTransitDays: 1, active: true,
    });
  });

  it('checks the code only when creating', () => {
    expect(validateCity(cityForm({ code: 'Bengaluru' }), 'create')).toEqual({ code: expect.any(String) });
    expect(validateCity(cityForm({ code: 'Bengaluru' }), 'edit')).toEqual({});
    expect(cityBody(cityForm(), 'edit')).not.toHaveProperty('code');
  });

  it('needs both centre coordinates or neither, each in range', () => {
    expect(validateCity(cityForm({ centreLng: '' }), 'create')).toEqual({ centreLng: expect.stringMatching(/both/) });
    expect(validateCity(cityForm({ centreLat: '', centreLng: '' }), 'create')).toEqual({});
    expect(validateCity(cityForm({ centreLat: '91' }), 'create')).toEqual({ centreLat: expect.any(String) });
  });

  it('does not pretend to remove a saved centre: the API keeps it when none is sent', () => {
    expect(validateCity(cityForm({ centreLat: '', centreLng: '' }), 'edit', true)).toEqual({ centreLat: expect.stringMatching(/moved but not removed/) });
    expect(validateCity(cityForm({ centreLat: '', centreLng: '' }), 'edit', false)).toEqual({});
    expect(validateCity(cityForm({ centreLat: '13.0', centreLng: '77.6' }), 'edit', true)).toEqual({});
  });

  it('refuses an unknown time zone, a bad state and transit days outside 1 to 30', () => {
    expect(validateCity(cityForm({ timezone: 'Mars/Olympus', stateCode: '', scheduledTransitDays: '31' }), 'create')).toEqual({
      timezone: expect.any(String), stateCode: expect.any(String), scheduledTransitDays: expect.any(String),
    });
  });
});
