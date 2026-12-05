import { clockInIndia, directionsUrl, DriverRoute, isStopOpen, nextStopIndex, routesToShow, stopParcels, stopsInOrder, stopStatusKey, todayInIndia } from './routeMode';

const route = (id: string, status: string, from: string): DriverRoute => ({
  id, routeNo: id, date: '2026-12-06', from, to: '18:00', status, hub: { id: 'h', code: 'BLR1', name: 'Peenya hub', addressLine: 'Peenya', lat: 13, lng: 77.5 }, vehicle: null, stops: [],
});

describe('route mode', () => {
  it('takes today by India time, whatever the phone is set to', () => {
    expect(todayInIndia(Date.parse('2026-12-05T18:29:00Z'))).toBe('2026-12-05');
    expect(todayInIndia(Date.parse('2026-12-05T18:30:00Z'))).toBe('2026-12-06');
    expect(clockInIndia('2026-12-06T04:15:00.000Z')).toBe('09:45');
    expect(clockInIndia(null)).toBeNull();
    expect(clockInIndia('not a date')).toBeNull();
  });

  it('works the first stop not done, failed or cancelled next', () => {
    expect(nextStopIndex([{ status: 'DONE' }, { status: 'FAILED' }, { status: 'CANCELLED' }, { status: 'PENDING' }, { status: 'PLANNED' }])).toBe(3);
    expect(nextStopIndex([{ status: 'DONE' }, { status: 'ARRIVED' }])).toBe(1);
    expect(nextStopIndex([{ status: 'DONE' }, { status: 'FAILED' }])).toBe(-1);
    expect(nextStopIndex([])).toBe(-1);
    // A status this build does not know is still to do.
    expect(isStopOpen({ status: 'SOMETHING_NEW' })).toBe(true);
  });

  it('names known stop statuses and leaves unknown ones as sent', () => {
    expect(stopStatusKey('PENDING')).toBe('stop.PENDING');
    expect(stopStatusKey('FAILED')).toBe('stop.FAILED');
    expect(stopStatusKey('SOMETHING_NEW')).toBeNull();
  });

  it('builds driving directions to a point, and none without one', () => {
    expect(directionsUrl(12.9716, 77.5946)).toBe('https://www.google.com/maps/dir/?api=1&destination=12.9716,77.5946&travelmode=driving');
    expect(directionsUrl(null, 77.5)).toBeNull();
    expect(directionsUrl(12.9, undefined)).toBeNull();
    expect(directionsUrl(Number.NaN, 77.5)).toBeNull();
  });

  it('shows the route on the road first, then by shift, and never a cancelled one', () => {
    const shown = routesToShow([route('a', 'ASSIGNED', '14:00'), route('b', 'CANCELLED', '06:00'), route('c', 'IN_PROGRESS', '08:00'), route('d', 'ASSIGNED', '07:00')]);
    expect(shown.map((r) => r.id)).toEqual(['c', 'd', 'a']);
  });

  it('keeps stops in route order and counts parcels for the stop kind', () => {
    const stop = (id: string, seq: number) => ({ id, seq }) as unknown as Parameters<typeof stopsInOrder>[0][number];
    expect(stopsInOrder([stop('b', 2), stop('a', 1)]).map((s) => s.id)).toEqual(['a', 'b']);
    expect(stopParcels({ kind: 'PICKUP', parcels: { of: 4, loaded: 3, dropped: 0 } })).toEqual({ done: 3, of: 4 });
    expect(stopParcels({ kind: 'DROP', parcels: { of: 4, loaded: 4, dropped: 1 } })).toEqual({ done: 1, of: 4 });
    expect(stopParcels({ kind: 'DROP', parcels: null })).toBeNull();
  });
});
