import {
  SlotTemplateRule, localDate, slotFeeProblem, withSlotFee, localInstant, parseSlotId, slotIdOf, slotOn, slotState, slotsBetween, timeOf, validateSlotTemplate, weekdayOf, strandedReason } from './slots';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';

/** Tuesday 10:00–12:00, 20 orders, booked up to 90 minutes before. */
const template = (over: Partial<SlotTemplateRule> = {}): SlotTemplateRule => ({
  id: T1, weekday: 'tue', startMin: 600, endMin: 720, capacity: 20, cutoffMin: 90, feePaise: 0, validFrom: new Date('2026-01-01T00:00:00Z'), validTo: null, ...over,
});

describe('slot fees (PRD SLT-5)', () => {
  it('takes a fee of whole paise up to the cap, free by default', () => {
    const base = { weekday: 'fri', from: '18:00', to: '20:00', capacity: 10, cutoffMinutes: 60 };
    expect(validateSlotTemplate({ ...base, feePaise: 49_00 })).toMatchObject({ ok: true, feePaise: 49_00 });
    expect(validateSlotTemplate({ ...base, feePaise: 2_000_00 })).toMatchObject({ ok: true, feePaise: 2_000_00 });
    expect(validateSlotTemplate({ ...base, feePaise: 2_000_01 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, feePaise: -1 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, feePaise: 10.5 }).ok).toBe(false);
    expect(slotFeeProblem(0)).toBeNull();
    expect(slotOn(template({ feePaise: 30_00 }), '2026-12-08', [])?.feePaise).toBe(30_00);
  });

  it('adds the fee as a line of its own, keeping the lines equal to the price', () => {
    const priced = { pricePaise: 150_00, fareLines: [{ code: 'BASE', label: 'Base fare', amountPaise: 150_00 }] };
    expect(withSlotFee(priced, 0)).toBe(priced);
    expect(withSlotFee(priced, 25_00)).toEqual({
      pricePaise: 175_00,
      fareLines: [{ code: 'BASE', label: 'Base fare', amountPaise: 150_00 }, { code: 'SLOT_FEE', label: 'Delivery slot fee', amountPaise: 25_00 }],
    });
    // A price entered by hand has no lines: it becomes the freight line.
    expect(withSlotFee({ pricePaise: 300_00, fareLines: null }, 40_00)).toEqual({
      pricePaise: 340_00,
      fareLines: [{ code: 'FREIGHT', label: 'Freight', amountPaise: 300_00 }, { code: 'SLOT_FEE', label: 'Delivery slot fee', amountPaise: 40_00 }],
    });
  });
});

describe('slot templates', () => {
  it('reads a weekday, a window, a capacity and a cut-off', () => {
    expect(validateSlotTemplate({ weekday: 'tue', from: '10:00', to: '12:00', capacity: 20, cutoffMinutes: 90 }))
      .toEqual({ ok: true, weekday: 'tue', startMin: 600, endMin: 720, capacity: 20, cutoffMin: 90, feePaise: 0 });
    expect(validateSlotTemplate({ weekday: 'sun', from: '22:00', to: '24:00', capacity: 1, cutoffMinutes: 0 })).toMatchObject({ ok: true, endMin: 1440 });
  });

  it('refuses an unknown weekday, a backwards or malformed window, and a capacity or cut-off out of range', () => {
    const base = { weekday: 'tue', from: '10:00', to: '12:00', capacity: 20, cutoffMinutes: 90 };
    expect(validateSlotTemplate({ ...base, weekday: 'tuesday' }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, from: '12:00', to: '10:00' }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, from: '10:00', to: '10:00' }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, from: '9:00' }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, capacity: 0 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, capacity: 1.5 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, capacity: 10_001 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, cutoffMinutes: -1 }).ok).toBe(false);
    expect(validateSlotTemplate({ ...base, cutoffMinutes: 7 * 1440 + 1 }).ok).toBe(false);
  });

  it('writes minutes back as times', () => {
    expect([timeOf(0), timeOf(605), timeOf(1440)]).toEqual(['00:00', '10:05', '24:00']);
  });
});

describe('local dates and times (IST)', () => {
  it('turns a local date and minute into the instant, and back', () => {
    expect(localInstant('2026-12-08', 600).toISOString()).toBe('2026-12-08T04:30:00.000Z');
    expect(localDate(new Date('2026-12-07T19:00:00Z'))).toBe('2026-12-08'); // 00:30 IST
    expect(localDate(new Date('2026-12-07T18:29:00Z'))).toBe('2026-12-07'); // 23:59 IST
  });

  it('knows the weekday of a date', () => {
    expect(['2026-12-07', '2026-12-08', '2026-12-13'].map(weekdayOf)).toEqual(['mon', 'tue', 'sun']);
  });
});

describe('slot ids', () => {
  it('name a template on a date, and refuse anything else', () => {
    expect(parseSlotId(slotIdOf(T1, '2026-12-08'))).toEqual({ templateId: T1, date: '2026-12-08' });
    expect(parseSlotId(`${T1}@2026-02-30`)).toBeNull();
    expect(parseSlotId(`${T1}2026-12-08`)).toBeNull();
    expect(parseSlotId('not-a-uuid@2026-12-08')).toBeNull();
  });
});

describe('which slots a template offers', () => {
  it('offers the slot on its weekday, with its start, end and cut-off', () => {
    expect(slotOn(template(), '2026-12-08', [])).toEqual({
      slotId: `${T1}@2026-12-08`, templateId: T1, date: '2026-12-08', weekday: 'tue', from: '10:00', to: '12:00',
      startsAt: new Date('2026-12-08T04:30:00Z'), endsAt: new Date('2026-12-08T06:30:00Z'), cutoffAt: new Date('2026-12-08T03:00:00Z'), capacity: 20, feePaise: 0,
    });
  });

  it('offers nothing on another weekday, on a hub holiday, before it starts applying or from the day it ends', () => {
    expect(slotOn(template(), '2026-12-09', [])).toBeNull();
    expect(slotOn(template(), '2026-12-08', ['2026-12-08'])).toBeNull();
    expect(slotOn(template({ validFrom: new Date('2026-12-09T00:00:00Z') }), '2026-12-08', [])).toBeNull();
    expect(slotOn(template({ validTo: new Date('2026-12-08T04:30:00Z') }), '2026-12-08', [])).toBeNull();
    expect(slotOn(template({ validTo: new Date('2026-12-08T04:31:00Z') }), '2026-12-08', [])).not.toBeNull();
  });

  it('lists the slots of several templates over several days in time order, skipping holidays', () => {
    const evening = template({ id: T2, startMin: 1080, endMin: 1260 });
    const morningWed = template({ id: T2, weekday: 'wed', startMin: 540, endMin: 600 });
    const slots = slotsBetween([evening, template(), morningWed], '2026-12-08', 9, ['2026-12-15']);
    expect(slots.map((s) => `${s.date} ${s.from}`)).toEqual(['2026-12-08 10:00', '2026-12-08 18:00', '2026-12-09 09:00', '2026-12-16 09:00']);
  });
});

describe('whether a slot can be booked', () => {
  const slot = slotOn(template({ capacity: 2 }), '2026-12-08', [])!;
  const beforeCutoff = new Date('2026-12-08T02:59:00Z');

  it('is open while it has room and its cut-off has not passed', () => {
    expect(slotState(slot, 1, beforeCutoff)).toBe('OPEN');
  });
  it('is full when every place is taken', () => {
    expect(slotState(slot, 2, beforeCutoff)).toBe('FULL');
  });
  it('is closed from the cut-off on, full or not', () => {
    expect(slotState(slot, 0, new Date('2026-12-08T03:00:00Z'))).toBe('CLOSED');
  });
});

describe('booked orders in slots that no longer run (L39)', () => {
  // A Monday 10:00-12:00 template from 1 Dec 2026.
  const t = { id: '1d1f7a0e-4b6a-4c55-9b1e-2f1a6b0c9d11', weekday: 'mon', startMin: 600, endMin: 720, capacity: 5, cutoffMin: 60, feePaise: 0, validFrom: new Date('2026-12-01T00:00:00+05:30'), validTo: null };
  it('names the closed hub first, then a holiday, then an ended slot; a slot still running is not stranded', () => {
    expect(strandedReason(t, '2026-12-07', [], true)).toBeNull();
    expect(strandedReason(t, '2026-12-07', ['2026-12-07'], false)).toBe('HUB_CLOSED');
    expect(strandedReason(t, '2026-12-07', ['2026-12-07'], true)).toBe('HOLIDAY');
    expect(strandedReason(t, '2026-12-07', ['2026-12-14'], true)).toBeNull();
  });
  it('counts a slot from the day the template ends, not before it', () => {
    const ended = { ...t, validTo: new Date('2026-12-14T10:00:00+05:30') };
    expect(strandedReason(ended, '2026-12-07', [], true)).toBeNull();
    expect(strandedReason(ended, '2026-12-14', [], true)).toBe('SLOT_ENDED');
    expect(strandedReason({ ...t, validTo: new Date('2026-12-14T09:59:00+05:30') }, '2026-12-14', [], true)).toBe('SLOT_ENDED');
    expect(strandedReason({ ...t, validTo: new Date('2026-12-14T10:01:00+05:30') }, '2026-12-14', [], true)).toBeNull();
  });
});
