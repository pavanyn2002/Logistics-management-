import { describe, expect, it } from 'vitest';
import { blankTemplate, cutoffText, feeText, slotDay, slotLabel, templateBody, validateTemplate, strandedText } from './slots';

describe('the slot template form', () => {
  it('passes a complete template and sends numbers', () => {
    const v = { ...blankTemplate(), weekday: 'tue' as const, from: '18:00', to: '24:00', capacity: '30', cutoffMinutes: '120' };
    expect(validateTemplate(v)).toEqual({});
    expect(templateBody(v)).toEqual({ weekday: 'tue', from: '18:00', to: '24:00', capacity: 30, cutoffMinutes: 120, feePaise: 0 });
    expect(templateBody({ ...v, fee: '49.50' })).toMatchObject({ feePaise: 4950 });
  });

  it('refuses what the API refuses: a backwards window, a bad time, a capacity or cut-off out of range', () => {
    expect(Object.keys(validateTemplate({ ...blankTemplate(), from: '12:00', to: '10:00' }))).toEqual(['to']);
    expect(Object.keys(validateTemplate({ ...blankTemplate(), from: '9:00' }))).toEqual(['from']);
    expect(Object.keys(validateTemplate({ ...blankTemplate(), capacity: '0', cutoffMinutes: '20000' })).sort()).toEqual(['capacity', 'cutoffMinutes']);
    expect(Object.keys(validateTemplate({ ...blankTemplate(), capacity: '1.5' }))).toEqual(['capacity']);
    // The slot's delivery fee (PRD SLT-5): rupees up to Rs 2,000; empty is free.
    expect(validateTemplate({ ...blankTemplate(), fee: '2000' })).toEqual({});
    expect(Object.keys(validateTemplate({ ...blankTemplate(), fee: '2000.01' }))).toEqual(['fee']);
    expect(Object.keys(validateTemplate({ ...blankTemplate(), fee: '-5' }))).toEqual(['fee']);
    expect(feeText(0)).toBe('Free');
    expect(feeText(4900)).toBe('₹49.00');
  });
});

describe('how slots read', () => {
  it('names the day of a slot\'s date, whatever the browser\'s time zone', () => {
    expect(slotDay('2026-12-06')).toBe('Sun, 6 Dec');
    expect(slotLabel({ date: '2026-12-08', from: '10:00', to: '12:00' })).toBe('Tue, 8 Dec, 10:00–12:00');
  });

  it('writes the cut-off in the largest whole unit', () => {
    expect([0, 45, 120, 1440, 2880].map(cutoffText)).toEqual(['up to the start', '45 min before', '2 h before', '1 day before', '2 days before']);
  });
});

describe('booked orders in slots that no longer run', () => {
  it('warns only when there are some, in words for one or many', () => {
    expect(strandedText(0)).toBeNull();
    expect(strandedText(1)).toMatch(/^One booked order/);
    expect(strandedText(1200)).toMatch(/^1,200 booked orders/);
  });
});
