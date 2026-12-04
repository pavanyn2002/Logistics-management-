import { describe, expect, it } from 'vitest';
import { type LiveTrip, escapeHtml, mapsBody, minutesAgo, onMap, riskCounts, tripLabel, usableTiles } from './maps';

describe('maps provider settings', () => {
  it('sends the settings as JSON, the name only when given, and refuses a masked key', () => {
    expect(mapsBody({ name: '', enabled: true, config: '{"accessToken":"abcdefghijklmnop1234"}' })).toEqual({ body: { enabled: true, config: { accessToken: 'abcdefghijklmnop1234' } }, errors: null });
    expect(mapsBody({ name: 'Mappls', enabled: false, config: '' }).body).toEqual({ name: 'Mappls', enabled: false, config: {} });
    expect(mapsBody({ name: '', enabled: true, config: '{"accessToken":"…1234"}' }).errors).toHaveProperty('config');
    expect(mapsBody({ name: '', enabled: true, config: '[1]' }).errors).toHaveProperty('config');
  });
});

describe('the live view', () => {
  const trip = (over: Partial<LiveTrip>): LiveTrip => ({
    tripId: 't', tripNo: 'T1', status: 'IN_TRANSIT', orderId: 'o', orderNo: 'O1', customer: 'C', vehicleType: 'TATA_ACE', vehicleRegNo: null, driver: null, position: null,
    pickup: { address: 'a', lat: null, lng: null }, drop: { address: 'b', lat: null, lng: null }, reportingAt: '2026-12-04T09:00:00Z', deliverBy: null, etaAt: null,
    risk: { level: 'OK', reasons: [] }, openAlerts: 0, ...over,
  });

  it('labels a trip as plain text and escapes text bound for HTML', () => {
    expect(tripLabel(trip({ vehicleRegNo: 'KA01AB1234', driver: { name: '<img src=x onerror=alert(1)>', phone: null } }))).toBe('T1 · KA01AB1234 · <img src=x onerror=alert(1)>');
    expect(tripLabel(trip({}))).toBe('T1 · TATA_ACE');
    expect(escapeHtml(`<a href="x" onclick='y'>Tiles & co</a>`)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;Tiles &amp; co&lt;/a&gt;');
  });

  it('counts the trips at each level', () => {
    const trips = [trip({ risk: { level: 'HIGH', reasons: ['PAST_DELIVERY'] } }), trip({ risk: { level: 'HIGH', reasons: ['LATE_TO_PICKUP'] } }), trip({})];
    expect(riskCounts(trips)).toEqual({ HIGH: 2, MEDIUM: 0, OK: 1 });
  });

  it('says how long ago a vehicle was seen, never negative', () => {
    const now = new Date('2026-12-04T10:00:00Z');
    expect(minutesAgo('2026-12-04T09:55:30Z', now)).toBe(4);
    expect(minutesAgo('2026-12-04T10:01:00Z', now)).toBe(0);
    expect(minutesAgo(null, now)).toBeNull();
  });

  it('loads map tiles only from an https tile address', () => {
    expect(usableTiles('https://tile.example.in/{z}/{x}/{y}.png')).toBe(true);
    expect(usableTiles('http://tile.example.in/{z}/{x}/{y}.png')).toBe(false);
    expect(usableTiles('https://tile.example.in/map.png')).toBe(false);
    expect(usableTiles('https://tile.example.in/{z}/{x}/{y}.png" onerror="x')).toBe(false);
    expect(usableTiles('')).toBe(false);
  });

  it('puts on the map only the trips with a position', () => {
    const seen = trip({ tripId: 'seen', position: { lat: 13, lng: 77.5, at: null } });
    expect(onMap([trip({}), seen]).map((t) => t.tripId)).toEqual(['seen']);
  });
});
