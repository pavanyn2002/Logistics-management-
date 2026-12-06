import { describe, expect, it } from 'vitest';
import { applyBody, blankFleetRow, fleetBody, fleetValid, planRequestKey, planTotals, progressOf, punctuality, transferState, validateFleet, vehicleLabel, type PlanRoute } from './route-plan';

const row = (over: object = {}) => ({ ...blankFleetRow(), ...over });

describe('the fleet form', () => {
  it('passes a fleet the API takes and sends numbers, leaving out what is empty', () => {
    const rows = [blankFleetRow(), row({ payloadKg: '1500', maxParcels: '120', volumeL: '9000', gvwKg: '7500', count: '3' })];
    const v = validateFleet(rows);
    expect(fleetValid(v)).toBe(true);
    expect(fleetBody(rows)).toEqual([{ payloadKg: 750, count: 2 }, { payloadKg: 1500, maxParcels: 120, volumeL: 9000, gvwKg: 7500, count: 3 }]);
  });

  it("takes a vehicle type with nothing else, its values then the type's", () => {
    const rows = [row({ vehicleType: 'TATA_ACE', payloadKg: '' })];
    expect(fleetValid(validateFleet(rows))).toBe(true);
    expect(fleetBody(rows)).toEqual([{ vehicleType: 'TATA_ACE', count: 2 }]);
    expect(fleetBody([row({ vehicleType: 'TATA_ACE', payloadKg: '700' })])).toEqual([{ vehicleType: 'TATA_ACE', payloadKg: 700, count: 2 }]);
  });

  it('refuses what the API refuses: no vehicles, no type or payload, bad numbers, more than 30 in all', () => {
    expect(validateFleet([]).total).toBe('Add a vehicle');
    const bad = validateFleet([row({ payloadKg: '0', maxParcels: '1.5', volumeL: '0', gvwKg: '50', count: '31' })]);
    expect(Object.keys(bad.rows[0]).sort()).toEqual(['count', 'gvwKg', 'maxParcels', 'payloadKg', 'volumeL']);
    expect(fleetValid(bad)).toBe(false);
    expect(validateFleet([row({ payloadKg: '' })]).rows[0].payloadKg).toBe('Kilograms, 1 to 80,000');
    const many = validateFleet([row({ count: '20' }), row({ payloadKg: '900', count: '11' })]);
    expect(many.total).toMatch(/At most 30/);
    expect(fleetValid(many)).toBe(false);
  });
});

describe('a plan', () => {
  const stop = (orderId: string, kind: 'PICKUP' | 'DROP') => ({ orderId, orderNo: orderId, kind, plannedAt: '2026-12-08T02:30:00Z', place: 'x', lat: 12.9, lng: 77.6 });
  const route = (ids: string[], km: number, over: Partial<PlanRoute> = {}): PlanRoute => ({
    vehicleType: null, payloadKg: 750, maxParcels: null, volumeL: null, gvwKg: null, distanceKm: km, minutes: 60, peakKg: 80, peakVolumeL: 0, endsAt: '2026-12-08T05:00:00Z',
    stops: [...ids.map((id) => stop(id, 'PICKUP')), ...ids.map((id) => stop(id, 'DROP'))], ...over,
  });

  it("is sent back as each route's stops in order, with the vehicle it was planned for", () => {
    expect(applyBody({ routes: [route(['a', 'b'], 4)] })).toEqual({
      routes: [{ payloadKg: 750, stops: [{ orderId: 'a', kind: 'PICKUP' }, { orderId: 'b', kind: 'PICKUP' }, { orderId: 'a', kind: 'DROP' }, { orderId: 'b', kind: 'DROP' }] }],
    });
    expect(applyBody({ routes: [route(['a'], 1, { vehicleType: 'TATA_ACE', volumeL: 2000, gvwKg: 1800, maxParcels: 40 })] }).routes[0])
      .toMatchObject({ vehicleType: 'TATA_ACE', payloadKg: 750, volumeL: 2000, gvwKg: 1800, maxParcels: 40 });
  });

  it("names a route's vehicle by type and load space", () => {
    expect(vehicleLabel(route([], 0))).toBe('a 750 kg vehicle');
    expect(vehicleLabel(route([], 0, { vehicleType: 'TATA_ACE', volumeL: 2400 }), 'Tata Ace')).toBe('a 750 kg Tata Ace, 2,400 litres');
  });

  it('adds up its routes, orders, kilometres and what was left out', () => {
    expect(planTotals({ routes: [route(['a', 'b'], 4.25), route(['c'], 2.1)], unassigned: [{ orderId: 'd', orderNo: 'd', reason: 'NO_FIT', message: '' }] }))
      .toEqual({ routes: 2, orders: 3, left: 1, km: 6.4 });
  });
});

describe('the board', () => {
  it('counts finished drops, failed ones included', () => {
    expect(progressOf({ drops: 10, delivered: 6, failed: 1 })).toEqual({ done: 7, of: 10 });
  });

  it('reads a route against its plan', () => {
    expect(punctuality({ status: 'PLANNED', behindMinutes: 0, late: 0 })).toEqual({ tone: 'muted', text: 'Not assigned' });
    expect(punctuality({ status: 'ASSIGNED', behindMinutes: 0, late: 0 }).text).toBe('Not started');
    // Assigned and past its first planned stop without starting: as late as it is (bug 253).
    expect(punctuality({ status: 'ASSIGNED', behindMinutes: 20, late: 1 })).toEqual({ tone: 'warn', text: 'Not started, 20 min behind' });
    expect(punctuality({ status: 'ASSIGNED', behindMinutes: 180, late: 4 })).toEqual({ tone: 'bad', text: 'Not started, 3 h 0 min behind' });
    expect(punctuality({ status: 'IN_PROGRESS', behindMinutes: 0, late: 1 })).toEqual({ tone: 'ok', text: 'On time' });
    expect(punctuality({ status: 'IN_PROGRESS', behindMinutes: 25, late: 1 })).toEqual({ tone: 'warn', text: '25 min behind' });
    expect(punctuality({ status: 'IN_PROGRESS', behindMinutes: 95, late: 3 })).toEqual({ tone: 'bad', text: '1 h 35 min behind' });
    expect(punctuality({ status: 'COMPLETED', behindMinutes: 0, late: 0 }).text).toBe('Done on time');
    expect(punctuality({ status: 'COMPLETED', behindMinutes: 0, late: 2 })).toEqual({ tone: 'warn', text: 'Done, 2 late' });
  });
});

describe('which request a plan answers', () => {
  it('matches the same request in any order of orders, and nothing else (bug 250)', () => {
    const r = { hubId: 'h', date: '2026-12-07', from: '08:00', to: '20:00', orderIds: ['b', 'a'], fleet: [{ payloadKg: 750, count: 2 }] };
    expect(planRequestKey(r)).toBe(planRequestKey({ ...r, orderIds: ['a', 'b'] }));
    for (const other of [{ date: '2026-12-08' }, { hubId: 'g' }, { to: '18:00' }, { orderIds: ['a'] }, { fleet: [{ payloadKg: 750, count: 3 }] }]) {
      expect(planRequestKey({ ...r, ...other })).not.toBe(planRequestKey(r));
    }
  });
});

describe('transfers on the board (PRD HUB-5)', () => {
  const trip = (over: object = {}) => ({ id: 't', tripNo: 'TRP/1', status: 'ASSIGNED', routeNo: 'RT/1', stop: 'PENDING' as const, deliveredAt: null, ...over });
  it('reads where a transfer is', () => {
    expect(transferState({ trip: null })).toEqual({ tone: 'muted', text: 'Not yet on a route or trip' });
    expect(transferState({ trip: trip() })).toEqual({ tone: 'warn', text: 'On route RT/1' });
    expect(transferState({ trip: trip({ routeNo: null }) })).toEqual({ tone: 'warn', text: 'On trip TRP/1' });
    expect(transferState({ trip: trip({ stop: 'ARRIVED' }) }).text).toBe('At the receiving hub');
    expect(transferState({ trip: trip({ stop: 'DONE' }) })).toEqual({ tone: 'ok', text: 'Delivered' });
    expect(transferState({ trip: trip({ stop: 'FAILED' }) }).tone).toBe('bad');
  });
});
