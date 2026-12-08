import { describe, expect, it } from 'vitest';
import { fmtDate, fmtDateTime, fmtTime, localInputToIso, toLocalInput } from './format';

// 19:00 UTC on 31 Dec is 00:30 on 1 Jan in India: the day, month and year all differ from the UTC ones.
const LATE = '2026-12-31T19:00:00.000Z';

describe('dates on screen', () => {
  it('show the India day, whatever zone the browser is in', () => {
    expect(fmtDate(LATE)).toMatch(/01.Jan.2027/);
    expect(fmtDateTime(LATE)).toMatch(/01.Jan.2027/);
    expect(fmtDateTime(LATE)).toMatch(/12:30/);
    expect(fmtTime('2026-12-10T04:35:00.000Z')).toMatch(/10:05/);
  });

  it('show a dash for nothing or for text that is not a date', () => {
    expect(fmtDate(null)).toBe('—');
    expect(fmtDateTime('not a date')).toBe('—');
  });
});

describe('date and time entry', () => {
  it('reads a typed time as India time', () => {
    expect(localInputToIso('2026-12-10T09:00')).toBe('2026-12-10T03:30:00.000Z');
    expect(localInputToIso('2027-01-01T00:00')).toBe('2026-12-31T18:30:00.000Z');
    expect(localInputToIso('')).toBeNull();
    expect(localInputToIso('nonsense')).toBeNull();
  });

  it('fills the field with India time and reads the same instant back', () => {
    expect(toLocalInput(new Date(LATE))).toBe('2027-01-01T00:30');
    expect(localInputToIso(toLocalInput(new Date(LATE)))).toBe(LATE);
  });
});
