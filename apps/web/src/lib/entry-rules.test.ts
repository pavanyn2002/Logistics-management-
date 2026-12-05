import { describe, expect, it } from 'vitest';
import { bindsText, blankEntryRule, entryRuleBody, inForce, timeOfMinute, validateEntryRule, weekdaysText } from './entry-rules';

describe('city entry rules', () => {
  const f = { ...blankEntryRule('2026-12-05'), name: 'Heavy vehicles, morning', minGvwKg: '12001' };

  it('reads days, times and the vehicles bound in words', () => {
    expect(weekdaysText([1, 2, 3, 4, 5, 7])).toBe('Mon–Fri, Sun');
    expect(weekdaysText([6])).toBe('Sat');
    expect(weekdaysText([1, 2, 4])).toBe('Mon, Tue, Thu');
    expect(weekdaysText([1, 2, 3, 4, 5, 6, 7])).toBe('Every day');
    expect(timeOfMinute(870)).toBe('14:30');
    expect(timeOfMinute(1440)).toBe('24:00');
    expect(bindsText({ minGvwKg: 12001 })).toBe('Goods vehicles of 12,001 kg gross and over');
    expect(bindsText({ minGvwKg: null })).toBe('Every goods vehicle');
  });

  it('sends a rule the API takes, leaving out what is empty', () => {
    expect(validateEntryRule(f)).toEqual({});
    expect(entryRuleBody({ ...f, weekdays: [5, 1, 1] })).toEqual({ name: 'Heavy vehicles, morning', minGvwKg: 12001, weekdays: [1, 5], from: '08:00', to: '11:00', validFrom: '2026-12-05', verify: true });
    expect(entryRuleBody({ ...f, minGvwKg: '', zoneId: 'z', source: ' BTP order ' })).toMatchObject({ zoneId: 'z', source: 'BTP order' });
    expect(entryRuleBody({ ...f, minGvwKg: '' })).not.toHaveProperty('minGvwKg');
  });

  it('refuses what the API refuses', () => {
    const e = validateEntryRule({ ...f, name: 'x', minGvwKg: '0', weekdays: [], from: '7am', to: '25:00', validFrom: '' });
    expect(Object.keys(e).sort()).toEqual(['from', 'minGvwKg', 'name', 'to', 'validFrom', 'weekdays']);
    expect(validateEntryRule({ ...f, from: '22:00', to: '06:00' }).to).toMatch(/two rules/);
    expect(validateEntryRule({ ...f, to: '24:00' })).toEqual({});
  });

  it('knows a rule in force on a day', () => {
    expect(inForce({ validFrom: '2026-01-01', validTo: null }, '2026-12-05')).toBe(true);
    expect(inForce({ validFrom: '2026-01-01', validTo: '2026-12-05' }, '2026-12-05')).toBe(false);
    expect(inForce({ validFrom: '2027-01-01', validTo: null }, '2026-12-05')).toBe(false);
  });
});
