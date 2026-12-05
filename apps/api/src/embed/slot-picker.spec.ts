import { SLOT_PICKER_JS } from './slot-picker';

/** Runs the served script against a bare window and document, as a browser would, and returns what it exposes. */
function load(src = 'https://lms.example.in/api/v1/embed/slot-picker.js') {
  const win: Record<string, unknown> = {};
  const doc = { currentScript: { src }, readyState: 'complete', querySelectorAll: () => [] };
  new Function('window', 'document', SLOT_PICKER_JS)(win, doc);
  return win.LmsSlotPicker as {
    version: number;
    todayIn(now: Date): string;
    groupByDate(slots: Array<{ date: string; slotId: string }>): Array<{ date: string; slots: unknown[] }>;
    dayLabel(date: string, today: string): string;
    slotsUrl(base: string, key: string, place: Record<string, unknown>): string;
    errorText(status: number, body: unknown): string;
    validPincode(v: string): string;
  };
}

describe('the embedded slot picker script', () => {
  it('runs as served and exposes its API once', () => {
    const p = load();
    expect(p.version).toBe(1);
    expect(SLOT_PICKER_JS).not.toMatch(/\$\{/);
  });

  it('works out the business day in India, and labels days for shoppers', () => {
    const p = load();
    expect(p.todayIn(new Date('2026-12-06T20:00:00Z'))).toBe('2026-12-07');
    expect(p.dayLabel('2026-12-07', '2026-12-07')).toBe('Today');
    expect(p.dayLabel('2026-12-08', '2026-12-07')).toBe('Tomorrow');
    expect(p.dayLabel('2026-12-10', '2026-12-07')).toBe('Thu 10 Dec');
  });

  it('groups slots by day in the order listed', () => {
    const p = load();
    const groups = p.groupByDate([
      { date: '2026-12-07', slotId: 'a' }, { date: '2026-12-07', slotId: 'b' }, { date: '2026-12-08', slotId: 'c' },
    ]);
    expect(groups.map((g) => [g.date, g.slots.length])).toEqual([['2026-12-07', 2], ['2026-12-08', 1]]);
  });

  it('asks the install it was loaded from, with the key and only the place given', () => {
    const p = load();
    const url = new URL(p.slotsUrl('https://lms.example.in/api/v1/embed/', 'pk_x', { pincode: '560076', hubCode: '', lat: null }));
    expect(url.origin + url.pathname).toBe('https://lms.example.in/api/v1/embed/slots');
    expect(Object.fromEntries(url.searchParams)).toEqual({ key: 'pk_x', pincode: '560076' });
  });

  it('tells shoppers what went wrong in words, and takes only real PIN codes', () => {
    const p = load();
    expect(p.errorText(409, { message: 'That slot is full: choose another' })).toBe('That slot is full: choose another');
    expect(p.errorText(429, {})).toMatch(/wait a minute/);
    expect(p.errorText(403, { message: 'secret detail' })).toBe('Delivery slots are not available on this site.');
    expect(p.errorText(500, {})).toMatch(/could not be loaded/);
    expect(p.validPincode(' 560 076 ')).toBe('560076');
    expect(p.validPincode('060076')).toBe('');
    expect(p.validPincode('5600')).toBe('');
  });
});
