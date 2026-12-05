import { describe, expect, it } from 'vitest';
import { blankRoute, editable, moveStop, routeBody, validateRoute, type RouteStop } from './routes';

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
  const stop = (id: string, orderId: string, kind: RouteStop['kind'], status: RouteStop['status'] = 'PENDING') => ({ id, kind, status, order: { id: orderId, orderNo: orderId, status: 'OPEN', parcels: null } });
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
