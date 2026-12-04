import { DEMO_ARRIVED_M, DEMO_SPREAD_M, demoPan, demoPhone, demoRegNo, demoStep, demoTypeTag, startingPoint, stepToward, wander } from './demo';
import { haversineKm } from './eway';

const PEENYA = { lat: 13.0285, lng: 77.5197 };
const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };
const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => haversineKm(a.lat, a.lng, b.lat, b.lng) * 1000;

describe('demo mode', () => {
  it('moves a vehicle one step toward its site, and lands on it when the step reaches', () => {
    const total = metres(PEENYA, MALLESWARAM);
    const one = stepToward(PEENYA, MALLESWARAM, 400);
    expect(one.arrived).toBe(false);
    expect(metres(PEENYA, one)).toBeGreaterThan(395);
    expect(metres(PEENYA, one)).toBeLessThan(405);
    expect(metres(one, MALLESWARAM)).toBeCloseTo(total - 400, -1);
    expect(stepToward(PEENYA, MALLESWARAM, total + 1)).toEqual({ ...MALLESWARAM, arrived: true });
    // Within the arrival distance it lands, however small the step.
    const near = { lat: MALLESWARAM.lat + (DEMO_ARRIVED_M - 5) / 111_320, lng: MALLESWARAM.lng };
    expect(stepToward(near, MALLESWARAM, 1)).toEqual({ ...MALLESWARAM, arrived: true });
    let p: { lat: number; lng: number; arrived?: boolean } = PEENYA;
    let steps = 0;
    while (!p.arrived && steps < 100) {
      p = stepToward(p, MALLESWARAM, 400);
      steps++;
    }
    expect(steps).toBe(Math.ceil(total / 400));
  });

  it('spreads drivers around the centre, within the spread, each in its own place, the same each time', () => {
    const centre = { lat: 12.97, lng: 77.59 };
    const points = Array.from({ length: 6 }, (_, i) => startingPoint(centre, i, 6));
    for (const p of points) {
      expect(metres(centre, p)).toBeLessThanOrEqual(DEMO_SPREAD_M + 1);
      expect(metres(centre, p)).toBeGreaterThan(1000);
    }
    expect(new Set(points.map((p) => `${p.lat},${p.lng}`)).size).toBe(6);
    expect(startingPoint(centre, 2, 6)).toEqual(points[2]);
  });

  it('wanders an idle vehicle a little', () => {
    const w = wander(PEENYA, 5);
    expect(metres(PEENYA, w)).toBeGreaterThan(5);
    expect(metres(PEENYA, w)).toBeLessThan(100);
  });

  it('drives to the pickup, reports each step, drives to the drop, then hands over with the proof', () => {
    expect(demoStep('ASSIGNED')).toEqual({ drive: 'pickup', then: 'AT_PICKUP' });
    expect(demoStep('AT_PICKUP')).toEqual({ report: 'LOADED' });
    expect(demoStep('LOADED')).toEqual({ report: 'IN_TRANSIT' });
    expect(demoStep('IN_TRANSIT')).toEqual({ drive: 'drop', then: 'AT_DROP' });
    expect(demoStep('AT_DROP')).toEqual({ report: 'UNLOADED' });
    expect(demoStep('UNLOADED')).toEqual({ pod: true });
    for (const s of ['HELD', 'RETURNING', 'RETURNED', 'POD_SUBMITTED', 'CANCELLED'] as const) expect(demoStep(s)).toBeNull();
  });

  it('gives demo drivers numbers no person has, and their own registrations', () => {
    expect(demoPhone(3)).toBe('5550000003');
    expect(demoPhone(3)).not.toMatch(/^[6-9]/);
    expect(demoRegNo(12)).toBe('KA00DM0012');
    // Types sharing a prefix get different tags, always the same for a type.
    const tags = ['LCV_14FT', 'LCV_17FT', 'LCV_19FT', 'TRUCK_22FT', 'TRAILER_40FT', 'CONTAINER_32FT_SXL', 'CONTAINER_32FT_MXL'].map(demoTypeTag);
    expect(new Set(tags).size).toBe(tags.length);
    for (const t of tags) expect(t).toMatch(/^[A-Z]{2}$/);
    expect(demoTypeTag('LCV_14FT')).toBe(tags[0]);
    // PANs in the right shape, one per driver.
    expect(demoPan(7)).toMatch(/^[A-Z]{3}P[A-Z][0-9]{4}[A-Z]$/);
    expect(demoPan(7)).not.toBe(demoPan(8));
  });
});
