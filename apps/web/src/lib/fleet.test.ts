import { describe, expect, it } from 'vitest';
import { blankShiftForm, costEntry, shiftBody, toggleWeekday, validateShiftForm } from './fleet';

describe('adding shifts', () => {
  it('needs a driver, a hub, days in order and a shift ending after it starts', () => {
    const v = blankShiftForm('2026-12-07');
    expect(validateShiftForm(v)).toMatchObject({ driverId: expect.any(String), hubId: expect.any(String) });
    const ok = { ...v, driverId: 'd', hubId: 'h' };
    expect(validateShiftForm(ok)).toEqual({});
    expect(validateShiftForm({ ...ok, to: '2026-12-06' }).to).toMatch(/after the first/);
    expect(validateShiftForm({ ...ok, start: '18:00', end: '08:00' }).end).toMatch(/ends after/);
    expect(validateShiftForm({ ...ok, start: '8am' }).start).toBeTruthy();
  });

  it('sends the weekdays only when some are chosen, and a note only when written', () => {
    const v = { ...blankShiftForm('2026-12-07'), driverId: 'd', hubId: 'h', to: '2026-12-20' };
    expect(shiftBody(v)).toEqual({ driverId: 'd', hubId: 'h', from: '2026-12-07', to: '2026-12-20', start: '08:00', end: '18:00' });
    expect(shiftBody({ ...v, weekdays: [5, 1], note: ' Diwali cover ' })).toMatchObject({ weekdays: [1, 5], note: 'Diwali cover' });
    expect(toggleWeekday([1, 5], 3)).toEqual([1, 3, 5]);
    expect(toggleWeekday([1, 3, 5], 3)).toEqual([1, 5]);
  });
});

describe("a route's costs", () => {
  it('takes rupees, and a negative amount only with a reason', () => {
    expect(costEntry('FUEL', '450.50', '')).toEqual({ kind: 'FUEL', amountPaise: 450_50 });
    expect(costEntry('FUEL', '-100', '')).toEqual({ error: 'Say why this is taken off' });
    expect(costEntry('FUEL', '-100', 'Receipt was for ₹200')).toEqual({ kind: 'FUEL', amountPaise: -100_00, note: 'Receipt was for ₹200' });
    expect(costEntry('TOLL', 'abc', '')).toHaveProperty('error');
    expect(costEntry('TOLL', '0', '')).toHaveProperty('error');
    expect(costEntry('TOLL', '40', 'x')).toEqual({ error: 'A note is at least 2 characters' });
  });
});
