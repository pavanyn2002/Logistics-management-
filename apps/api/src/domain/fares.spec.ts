import { FareTerms, driverEarning, estimateMinutes, estimateRoadMetres, inWindow, localMinuteOfDay, quoteFare, waitingCharge } from './fares';

const rule: FareTerms = {
  baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00, perMinPaise: 2_00, minFarePaise: 300_00,
  helperPaise: 200_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00,
  nightStartMin: 22 * 60, nightEndMin: 6 * 60, nightSurchargeBps: 2000,
};
/** 10:00 and 23:30 India time on 3 Dec 2026. */
const day = new Date('2026-12-03T04:30:00Z');
const night = new Date('2026-12-03T18:00:00Z');

describe('quoteFare', () => {
  it('prices base, distance beyond the included km, and time', () => {
    const q = quoteFare(rule, { distanceM: 12_400, durationMin: 35, helpers: 0, at: day });
    expect(q.lines.map((l) => [l.code, l.amountPaise])).toEqual([
      ['BASE', 250_00],
      ['DISTANCE', 260_00], // 10.4 km × ₹25
      ['TIME', 70_00],
    ]);
    expect(q.totalPaise).toBe(580_00);
    expect(q.atNight).toBe(false);
    expect(q.lines[1].label).toBe('10.4 km at ₹25/km');
  });

  it('tops a short ride up to the minimum fare', () => {
    const q = quoteFare(rule, { distanceM: 1_500, durationMin: 5, helpers: 0, at: day });
    expect(q.lines.map((l) => l.code)).toEqual(['BASE', 'TIME', 'MINIMUM']);
    expect(q.lines.find((l) => l.code === 'MINIMUM')?.amountPaise).toBe(40_00);
    expect(q.totalPaise).toBe(300_00);
  });

  it('adds the night surcharge on the ride after the minimum, then helpers', () => {
    const q = quoteFare(rule, { distanceM: 1_000, durationMin: 0, helpers: 2, at: night });
    expect(q.lines.map((l) => [l.code, l.amountPaise])).toEqual([
      ['BASE', 250_00],
      ['MINIMUM', 50_00],
      ['NIGHT', 60_00],
      ['HELPERS', 400_00],
    ]);
    expect(q.totalPaise).toBe(760_00);
    expect(q.atNight).toBe(true);
  });

  it('charges nothing for distance inside the included km and rounds part kilometres to the paisa', () => {
    expect(quoteFare(rule, { distanceM: 2_000, durationMin: 0, helpers: 0, at: day }).lines.some((l) => l.code === 'DISTANCE')).toBe(false);
    const odd = quoteFare({ ...rule, perKmPaise: 13_33 }, { distanceM: 2_001, durationMin: 0, helpers: 0, at: day });
    expect(odd.lines.find((l) => l.code === 'DISTANCE')?.amountPaise).toBe(1); // 1 m of ₹13.33/km
  });

  it('bills part minutes as whole minutes', () => {
    expect(quoteFare(rule, { distanceM: 0, durationMin: 10.2, helpers: 0, at: day }).lines.find((l) => l.code === 'TIME')?.amountPaise).toBe(22_00);
  });

  it('has no night surcharge when the window is not set', () => {
    const q = quoteFare({ ...rule, nightStartMin: null, nightEndMin: null }, { distanceM: 5_000, durationMin: 10, helpers: 0, at: night });
    expect(q.atNight).toBe(false);
    expect(q.lines.some((l) => l.code === 'NIGHT')).toBe(false);
  });

  it('refuses negative inputs', () => {
    expect(() => quoteFare(rule, { distanceM: -1, durationMin: 0, helpers: 0, at: day })).toThrow(RangeError);
    expect(() => quoteFare(rule, { distanceM: 0, durationMin: 0, helpers: -1, at: day })).toThrow(RangeError);
  });

  it('always balances: the total is the sum of the lines', () => {
    for (const d of [0, 999, 2_000, 7_777, 45_000]) {
      for (const at of [day, night]) {
        const q = quoteFare(rule, { distanceM: d, durationMin: d / 300, helpers: d % 3, at });
        expect(q.totalPaise).toBe(q.lines.reduce((s, l) => s + l.amountPaise, 0));
        expect(q.lines.every((l) => Number.isInteger(l.amountPaise) && l.amountPaise >= 0)).toBe(true);
      }
    }
  });
});

describe('night window', () => {
  it('reads the time of day in India', () => {
    expect(localMinuteOfDay(new Date('2026-12-03T18:30:00Z'))).toBe(0); // midnight IST
    expect(localMinuteOfDay(day)).toBe(600);
  });

  it('handles windows inside a day and across midnight, start included, end excluded', () => {
    expect(inWindow(22 * 60, 22 * 60, 6 * 60)).toBe(true);
    expect(inWindow(3 * 60, 22 * 60, 6 * 60)).toBe(true);
    expect(inWindow(6 * 60, 22 * 60, 6 * 60)).toBe(false);
    expect(inWindow(12 * 60, 22 * 60, 6 * 60)).toBe(false);
    expect(inWindow(13 * 60, 12 * 60, 14 * 60)).toBe(true);
    expect(inWindow(14 * 60, 12 * 60, 14 * 60)).toBe(false);
    expect(inWindow(100, 100, 100)).toBe(false);
    expect(inWindow(100, null, 200)).toBe(false);
  });
});

describe('waitingCharge', () => {
  it('charges whole minutes after the free minutes', () => {
    expect(waitingCharge(rule, 20)).toBeNull();
    expect(waitingCharge(rule, 20.1)).toMatchObject({ code: 'WAITING', amountPaise: 3_00 });
    expect(waitingCharge(rule, 45)).toMatchObject({ amountPaise: 75_00, label: 'Waiting 25 min after 20 free at ₹3/min' });
  });

  it('charges nothing when the rule has no waiting rate', () => {
    expect(waitingCharge({ waitingFreeMin: 0, waitingPerMinPaise: 0 }, 90)).toBeNull();
  });
});

describe('driverEarning', () => {
  it('takes a share of the fare', () => {
    expect(driverEarning({ kind: 'SHARE', shareBps: 8000, fixedPaise: null, perKmPaise: null }, 580_00, null)).toBe(464_00);
  });

  it('pays a fixed amount plus a rate per km, and needs the distance for it', () => {
    const r = { kind: 'FIXED_PLUS_KM' as const, shareBps: null, fixedPaise: 150_00, perKmPaise: 12_50 };
    expect(driverEarning(r, 580_00, 12)).toBe(300_00);
    expect(driverEarning(r, 580_00, null)).toBeNull();
  });
});

describe('estimates without a routing provider', () => {
  it('scales straight-line distance up for roads', () => {
    // About 10 km apart in Bengaluru.
    const m = estimateRoadMetres(13_000, 12.9716, 77.5946, 12.9716, 77.6868);
    expect(m).toBeGreaterThan(12_500);
    expect(m).toBeLessThan(13_500);
  });

  it('turns distance into minutes at the city speed, at least one', () => {
    expect(estimateMinutes(18_000, 18)).toBe(60);
    expect(estimateMinutes(0, 18)).toBe(1);
    expect(() => estimateMinutes(1000, 0)).toThrow(RangeError);
  });
});
