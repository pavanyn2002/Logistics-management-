import { BENGALURU_PACK, EntryRuleRef, HEAVY_GVW_KG, binds, blocksAt, breachAt, entryClass, entryRuleProblem, isoWeekday, rulesOn } from './entry';
import { localInstant } from './slots';

const rule = (over: Partial<EntryRuleRef> = {}): EntryRuleRef => ({
  id: 'r1', name: 'Heavy, morning', zone: null, minGvwKg: HEAVY_GVW_KG, weekdays: [1, 2, 3, 4, 5], fromMinute: 7 * 60, toMinute: 11 * 60, validFrom: '2024-08-03', validTo: null, verify: true, ...over,
});
const MONDAY = '2026-12-07';
const SATURDAY = '2026-12-05';

describe('city entry rules', () => {
  it('knows the ISO weekday of a local date', () => {
    expect(isoWeekday(MONDAY)).toBe(1);
    expect(isoWeekday(SATURDAY)).toBe(6);
    expect(isoWeekday('2026-12-06')).toBe(7);
  });

  it('keeps the rules in force on a day: started, not ended, for its weekday', () => {
    const rules = [rule(), rule({ id: 'later', validFrom: '2027-01-01' }), rule({ id: 'ended', validTo: MONDAY }), rule({ id: 'weekend', weekdays: [6, 7] })];
    expect(rulesOn(rules, MONDAY).map((r) => r.id)).toEqual(['r1']);
    expect(rulesOn(rules, SATURDAY).map((r) => r.id)).toEqual(['weekend']);
    expect(rulesOn([rule({ validTo: '2026-12-08' })], MONDAY)).toHaveLength(1);
  });

  it('binds vehicles by gross weight, an unknown weight by every rule, and groups vehicles kept out alike', () => {
    expect(binds(rule(), 12_000)).toBe(false);
    expect(binds(rule(), HEAVY_GVW_KG)).toBe(true);
    expect(binds(rule(), null)).toBe(true);
    expect(binds(rule({ minGvwKg: null }), 1000)).toBe(true);
    const rules = [rule({ id: 'b' }), rule({ id: 'a', minGvwKg: null })];
    expect(entryClass(rules, 3000)).toBe('a');
    expect(entryClass(rules, 16_000)).toBe('a,b');
    expect(entryClass(rules, null)).toBe('a,b');
    expect(entryClass([], 16_000)).toBe('');
  });

  it('gives when a bound vehicle may not be at a place, in seconds from the shift, overlapping bans merged', () => {
    const start = localInstant(MONDAY, 6 * 60);
    const rules = [rule(), rule({ id: 'r2', fromMinute: 10 * 60, toMinute: 12 * 60 }), rule({ id: 'r3', fromMinute: 16 * 60, toMinute: 22 * 60 })];
    expect(blocksAt(rules, { lat: 12.97, lng: 77.59 }, MONDAY, start)).toEqual([[3600, 6 * 3600], [10 * 3600, 16 * 3600]]);
  });

  it('binds a zone rule only inside the zone, by PIN code or map point', () => {
    const zone = { id: 'z', kind: 'EXCLUDED' as const, geometry: null, pincodes: ['560001'] };
    const r = rule({ zone });
    const start = localInstant(MONDAY, 0);
    expect(blocksAt([r], { pincode: '560001' }, MONDAY, start)).toEqual([[7 * 3600, 11 * 3600]]);
    expect(blocksAt([r], { pincode: '560058' }, MONDAY, start)).toEqual([]);
  });

  it('names the rule a vehicle breaks at a place and local time, or none', () => {
    const rules = [rule()];
    expect(breachAt(rules, {}, 16_000, MONDAY, 8 * 60)?.id).toBe('r1');
    expect(breachAt(rules, {}, 16_000, MONDAY, 11 * 60)).toBeNull();
    expect(breachAt(rules, {}, 7_000, MONDAY, 8 * 60)).toBeNull();
    expect(breachAt(rules, {}, 16_000, SATURDAY, 8 * 60)).toBeNull();
  });

  it('counts the whole stop, as the planner does: one running into a ban breaches it (review of L30b)', () => {
    const rules = [rule()];
    expect(breachAt(rules, {}, 16_000, MONDAY, 6 * 60 + 58, 5)?.id).toBe('r1');
    expect(breachAt(rules, {}, 16_000, MONDAY, 6 * 60 + 55, 5)).toBeNull();
    expect(breachAt(rules, {}, 16_000, MONDAY, 6 * 60 + 59)).toBeNull();
    expect(breachAt(rules, {}, 16_000, MONDAY, 10 * 60 + 59, 5)?.id).toBe('r1');
  });

  it('refuses a rule with bad weekdays, a ban ending before it starts, or an end before its start', () => {
    const ok = { name: 'x', weekdays: [1], fromMinute: 60, toMinute: 120, validFrom: '2026-01-01' };
    expect(entryRuleProblem(ok)).toBeNull();
    expect(entryRuleProblem({ ...ok, weekdays: [] })).toMatch(/weekdays/);
    expect(entryRuleProblem({ ...ok, weekdays: [0] })).toMatch(/weekdays/);
    expect(entryRuleProblem({ ...ok, weekdays: [1, 1] })).toMatch(/twice/);
    expect(entryRuleProblem({ ...ok, toMinute: 60 })).toMatch(/past midnight/);
    expect(entryRuleProblem({ ...ok, validTo: '2026-01-01' })).toMatch(/validTo/);
  });

  it('carries Bengaluru\'s heavy-vehicle ban as published, each rule valid and to verify', () => {
    expect(BENGALURU_PACK).toHaveLength(4);
    for (const r of BENGALURU_PACK) expect(entryRuleProblem(r)).toBeNull();
    const days = BENGALURU_PACK.flatMap((r) => r.weekdays);
    for (const d of [1, 2, 3, 4, 5, 6, 7]) expect(days).toContain(d);
    expect(BENGALURU_PACK.every((r) => r.minGvwKg === HEAVY_GVW_KG)).toBe(true);
  });
});
