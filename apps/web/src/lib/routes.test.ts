import { describe, expect, it } from 'vitest';
import { blankRoute, editable, moveStop, pickedKg, routeBody, takesOrders, validateRoute, type RouteStop, movableOrders, moveTargets } from './routes';

describe('the new route form', () => {
  it('passes a complete route and trims what it sends', () => {
    const v = { ...blankRoute('2026-12-08'), hubId: 'h1', from: '07:30', to: '24:00', note: '  Morning run ' };
    expect(validateRoute(v, '2026-12-05')).toEqual({});
    expect(routeBody(v)).toEqual({ hubId: 'h1', date: '2026-12-08', from: '07:30', to: '24:00', note: 'Morning run' });
    expect(routeBody({ ...v, note: ' ' })).not.toHaveProperty('note');
  });

  it('refuses what the API refuses: no hub, a past day, a backwards or overnight shift', () => {
    expect(Object.keys(validateRoute(blankRoute('2026-12-08'), '2026-12-05'))).toEqual(['hubId']);
    expect(Object.keys(validateRoute({ ...blankRoute('2026-12-04'), hubId: 'h1' }, '2026-12-05'))).toEqual(['date']);
    expect(Object.keys(validateRoute({ ...blankRoute('2026-12-08'), hubId: 'h1', from: '20:00', to: '08:00' }, '2026-12-05'))).toEqual(['to']);
    expect(Object.keys(validateRoute({ ...blankRoute('2026-12-08'), hubId: 'h1', from: '24:00', to: '24:00' }, '2026-12-05'))).toEqual(['from']);
  });
});

describe('moving stops', () => {
  const stop = (id: string, orderId: string, kind: RouteStop['kind'], status: RouteStop['status'] = 'PENDING') => ({ id, kind, status, locked: false, order: { id: orderId, orderNo: orderId, status: 'OPEN', parcels: null, weightKg: 10 } });
  const stops = [stop('p1', 'o1', 'PICKUP'), stop('p2', 'o2', 'PICKUP'), stop('d1', 'o1', 'DROP'), stop('d2', 'o2', 'DROP')];

  it('swaps a stop with its neighbour', () => {
    expect(moveStop(stops, 1, -1)).toEqual(['p2', 'p1', 'd1', 'd2']);
    expect(moveStop(stops, 2, 1)).toEqual(['p1', 'p2', 'd2', 'd1']);
    expect(moveStop(stops, 1, 1)).toEqual(['p1', 'd1', 'p2', 'd2']);
  });

  it('never puts a drop before its pickup, moves past an end, or moves a stop the driver reached', () => {
    const adjacent = [stop('p1', 'o1', 'PICKUP'), stop('d1', 'o1', 'DROP')];
    expect(moveStop(adjacent, 0, 1)).toBeNull();
    expect(moveStop(stops, 0, -1)).toBeNull();
    expect(moveStop(stops, 3, 1)).toBeNull();
    const started = [stop('p1', 'o1', 'PICKUP', 'DONE'), ...stops.slice(1)];
    expect(moveStop(started, 1, -1)).toBeNull();
  });

  it('lets staff change stops until the route is finished or cancelled', () => {
    expect(['PLANNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].map((s) => editable(s as Parameters<typeof editable>[0]))).toEqual([true, true, true, false, false]);
  });
});

describe('adding orders to a route', () => {
  const now = new Date('2026-12-08T10:00:00Z');

  it('takes orders while planned, and while assigned or on the road until the shift ends', () => {
    const ends = (status: Parameters<typeof takesOrders>[0]['status'], endsAt: string) => takesOrders({ status, endsAt }, now);
    expect(ends('PLANNED', '2026-12-08T09:00:00Z')).toBe(true);
    expect(ends('ASSIGNED', '2026-12-08T12:00:00Z')).toBe(true);
    expect(ends('IN_PROGRESS', '2026-12-08T10:00:01Z')).toBe(true);
    expect(ends('IN_PROGRESS', '2026-12-08T10:00:00Z')).toBe(false);
    expect(ends('ASSIGNED', '2026-12-08T09:00:00Z')).toBe(false);
    expect(ends('COMPLETED', '2026-12-08T12:00:00Z')).toBe(false);
    expect(ends('CANCELLED', '2026-12-08T12:00:00Z')).toBe(false);
  });

  it('adds up the weight of the ticked orders only', () => {
    const items = [{ id: 'a', weightKg: 300 }, { id: 'b', weightKg: 200 }, { id: 'c', weightKg: 50 }];
    expect(pickedKg(items, ['a', 'c'])).toBe(350);
    expect(pickedKg(items, [])).toBe(0);
    expect(pickedKg(items, ['gone'])).toBe(0);
  });
});

describe('moving an order between routes', () => {
  const drop = (orderId: string, trip: string | null) => ({ kind: 'DROP' as const, order: { id: orderId, orderNo: orderId.toUpperCase() }, trip: trip ? { status: trip } : null });
  const pick = (orderId: string) => ({ kind: 'PICKUP' as const, order: { id: orderId, orderNo: orderId.toUpperCase() }, trip: null });

  it('moves any order of a planned route, and only orders not yet started off an assigned one', () => {
    expect(movableOrders({ status: 'PLANNED', stops: [pick('a'), drop('a', null), drop('b', null)] } as never)).toEqual([{ id: 'a', orderNo: 'A' }, { id: 'b', orderNo: 'B' }]);
    expect(movableOrders({ status: 'ASSIGNED', stops: [drop('a', 'ASSIGNED'), drop('b', 'IN_TRANSIT')] } as never)).toEqual([{ id: 'a', orderNo: 'A' }]);
    expect(movableOrders({ status: 'IN_PROGRESS', stops: [drop('a', 'ASSIGNED')] } as never)).toEqual([]);
  });

  it('moves onto planned routes and assigned ones whose shift is not over, never the same route', () => {
    const now = new Date('2026-12-08T06:00:00Z');
    const routes = [
      { id: 'self', status: 'PLANNED' as const, endsAt: '2026-12-08T12:00:00Z' },
      { id: 'planned', status: 'PLANNED' as const, endsAt: '2026-12-08T05:00:00Z' },
      { id: 'running', status: 'ASSIGNED' as const, endsAt: '2026-12-08T12:00:00Z' },
      { id: 'over', status: 'ASSIGNED' as const, endsAt: '2026-12-08T05:00:00Z' },
      { id: 'out', status: 'IN_PROGRESS' as const, endsAt: '2026-12-08T12:00:00Z' },
    ];
    expect(moveTargets({ id: 'self' }, routes, now).map((r) => r.id)).toEqual(['planned', 'running']);
  });
});
