import { describe, expect, it } from 'vitest';
import { directionsUrl, failNeedsWait, failReport, nextStopIndex, normaliseCode, parcelText, routesOfDay, scanStageOf } from './parcels';
import type { RouteView } from './routes';

describe('scanning parcels', () => {
  it('scans on at the pickup and off at the drop, and nowhere else', () => {
    expect(scanStageOf('AT_PICKUP')).toBe('LOAD');
    expect(scanStageOf('AT_DROP')).toBe('DROP');
    expect(scanStageOf('UNLOADED')).toBe('DROP');
    for (const s of ['ASSIGNED', 'LOADED', 'IN_TRANSIT', 'POD_SUBMITTED']) expect(scanStageOf(s)).toBeNull();
  });

  it('reads a code as the API does, and tells staff how far a stop is', () => {
    expect(normaliseCode(' ord-1 -2\n')).toBe('ORD-1-2');
    expect(parcelText({ of: 3, loaded: 2, dropped: 0 })).toBe('2 of 3 loaded');
    expect(parcelText({ of: 3, loaded: 3, dropped: 1 })).toBe('1 of 3 dropped');
  });
});

describe('a failed drop', () => {
  it('waits only when someone may still come, and asks what happened when the driver did not wait', () => {
    expect(failNeedsWait('RECEIVER_ABSENT')).toBe(true);
    expect(failNeedsWait('REFUSED')).toBe(false);
    expect(failReport('OTHER', ' ')).toEqual({ error: 'noteNeeded' });
    expect(failReport('OTHER', 'Gate locked')).toEqual({ reason: 'OTHER', note: 'Gate locked' });
    expect(failReport('REFUSED', '')).toEqual({ error: 'noteNeeded' });
    expect(failReport('REFUSED', 'Said it was cancelled')).toEqual({ reason: 'REFUSED', note: 'Said it was cancelled' });
    expect(failReport('RECEIVER_ABSENT', '')).toEqual({ reason: 'RECEIVER_ABSENT' });
  });
});

describe("the driver's route", () => {
  const stop = (status: string) => ({ status }) as { status: 'DONE' };
  it('marks the first stop still to do', () => {
    expect(nextStopIndex([stop('DONE'), stop('FAILED'), stop('ARRIVED'), stop('PLANNED')])).toBe(2);
    expect(nextStopIndex([stop('DONE'), stop('CANCELLED')])).toBe(-1);
  });

  it('gives directions to a point, and none without one', () => {
    expect(directionsUrl({ lat: 12.93, lng: 77.6 })).toBe('https://www.google.com/maps/dir/?api=1&destination=12.93,77.6&travelmode=driving');
    expect(directionsUrl({ lat: null, lng: 77.6 })).toBeNull();
  });

  it("shows the day's routes by their start, leaving out cancelled ones", () => {
    const r = (id: string, date: string, startsAt: string, status = 'ASSIGNED') => ({ id, date, startsAt, status }) as RouteView;
    const routes = [r('b', '2026-12-07', '2026-12-07T08:30:00Z'), r('a', '2026-12-07', '2026-12-07T02:30:00Z'), r('c', '2026-12-08', '2026-12-08T02:30:00Z'), r('x', '2026-12-07', '2026-12-07T01:00:00Z', 'CANCELLED')];
    expect(routesOfDay(routes, '2026-12-07').map((x) => x.id)).toEqual(['a', 'b']);
  });
});
