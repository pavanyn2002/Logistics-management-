import { DEFAULT_SETTINGS } from './settings';
import { LiveTripFacts, byRisk, delayRisk, kmOf, minutesOf, roadKey, routeProfile } from './maps';

describe('routing a vehicle', () => {
  it('routes two-wheelers as bikes, small goods vehicles as cars and larger ones as trucks', () => {
    expect(routeProfile({ code: 'TWO_WHEELER', payloadKg: 20 }, DEFAULT_SETTINGS.routing)).toBe('TWO_WHEELER');
    expect(routeProfile({ code: 'BIKE_XL', payloadKg: 50 }, DEFAULT_SETTINGS.routing)).toBe('TWO_WHEELER');
    expect(routeProfile({ code: 'TATA_ACE', payloadKg: 750 }, DEFAULT_SETTINGS.routing)).toBe('CAR');
    expect(routeProfile({ code: 'PICKUP_8FT', payloadKg: 1499 }, DEFAULT_SETTINGS.routing)).toBe('CAR');
    expect(routeProfile({ code: 'TRUCK_14FT', payloadKg: 1500 }, DEFAULT_SETTINGS.routing)).toBe('TRUCK');
    // The bands are settings (L46).
    expect(routeProfile({ code: 'TRUCK_14FT', payloadKg: 1500 }, { twoWheelerMaxPayloadKg: 50, truckMinPayloadKg: 2000 })).toBe('CAR');
  });

  it('rounds a road up to whole minutes and kilometres, never to zero', () => {
    expect([minutesOf(61), minutesOf(60), minutesOf(0)]).toEqual([2, 1, 1]);
    expect([kmOf(6001), kmOf(6000), kmOf(10)]).toEqual([7, 6, 1]);
  });

  it('caches a road by its points to about eleven metres and its profile', () => {
    const a = roadKey([{ lat: 13.02851, lng: 77.51972 }, { lat: 13.0035, lng: 77.5709 }], 'CAR');
    expect(a).toBe('CAR:13.0285,77.5197;13.0035,77.5709');
    expect(roadKey([{ lat: 13.028549, lng: 77.519749 }, { lat: 13.0035, lng: 77.5709 }], 'CAR')).toBe(a);
    expect(roadKey([{ lat: 13.0287, lng: 77.5197 }, { lat: 13.0035, lng: 77.5709 }], 'CAR')).not.toBe(a);
    expect(roadKey([{ lat: 13.02851, lng: 77.51972 }, { lat: 13.0035, lng: 77.5709 }], 'TRUCK')).not.toBe(a);
  });
});

describe('the risk of a trip on the road being late', () => {
  const now = new Date('2026-12-04T10:00:00Z');
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  const base: LiveTripFacts = { status: 'IN_TRANSIT', reportingAt: ago(120), deliverBy: ago(-60), lastLocationAt: ago(1), assignedAt: ago(150), secondsToDrop: 600 };

  it('sees nothing wrong with a vehicle on time with a fresh position', () => {
    expect(delayRisk(base, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'OK', reasons: [] });
    expect(delayRisk({ ...base, deliverBy: null, secondsToDrop: null }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'OK', reasons: [] });
  });

  it('flags a vehicle not at the pickup a quarter of an hour after reporting time', () => {
    const assigned = { ...base, status: 'ASSIGNED' as const, reportingAt: ago(16) };
    expect(delayRisk(assigned, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'HIGH', reasons: ['LATE_TO_PICKUP'] });
    expect(delayRisk({ ...assigned, reportingAt: ago(15) }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
    expect(delayRisk({ ...assigned, status: 'AT_PICKUP' }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
  });

  it('flags goods past their delivery time, and those the road says will be', () => {
    expect(delayRisk({ ...base, deliverBy: ago(1) }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'HIGH', reasons: ['PAST_DELIVERY'] });
    expect(delayRisk({ ...base, status: 'AT_DROP', deliverBy: ago(1) }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual(['PAST_DELIVERY']);
    // Unloaded before the time and waiting for its proof: delivered, not late.
    expect(delayRisk({ ...base, status: 'UNLOADED', deliverBy: ago(1) }, now, DEFAULT_SETTINGS.tracking).reasons).not.toContain('PAST_DELIVERY');
    // 70 minutes of road left, due in 60.
    expect(delayRisk({ ...base, secondsToDrop: 70 * 60 }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'MEDIUM', reasons: ['WILL_BE_LATE'] });
    expect(delayRisk({ ...base, secondsToDrop: 59 * 60 }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
    // Only while carrying the goods: at the pickup the road time does not say much yet.
    expect(delayRisk({ ...base, status: 'AT_PICKUP', secondsToDrop: 70 * 60 }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
    // Going back to the sender is not a late delivery.
    expect(delayRisk({ ...base, status: 'RETURNING', deliverBy: ago(1) }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
  });

  it('flags a vehicle that stopped reporting, or never did, as one that cannot be seen', () => {
    expect(delayRisk({ ...base, lastLocationAt: ago(11) }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'MEDIUM', reasons: ['STALE_SIGNAL'] });
    expect(delayRisk({ ...base, lastLocationAt: ago(10) }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
    expect(delayRisk({ ...base, lastLocationAt: null }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'MEDIUM', reasons: ['NO_SIGNAL'] });
    expect(delayRisk({ ...base, lastLocationAt: null, assignedAt: ago(5) }, now, DEFAULT_SETTINGS.tracking).reasons).toEqual([]);
    expect(delayRisk({ ...base, deliverBy: ago(1), lastLocationAt: ago(30) }, now, DEFAULT_SETTINGS.tracking)).toEqual({ level: 'HIGH', reasons: ['PAST_DELIVERY', 'STALE_SIGNAL'] });
  });

  it('lists the most at risk first, then the earliest due', () => {
    const row = (level: 'HIGH' | 'MEDIUM' | 'OK', dueMin: number) => ({ risk: { level }, due: ago(-dueMin), id: `${level}${dueMin}` });
    const rows = [row('OK', 5), row('MEDIUM', 30), row('HIGH', 60), row('HIGH', 10), row('MEDIUM', 20)];
    expect([...rows].sort(byRisk).map((r) => r.id)).toEqual(['HIGH10', 'HIGH60', 'MEDIUM20', 'MEDIUM30', 'OK5']);
  });
});
