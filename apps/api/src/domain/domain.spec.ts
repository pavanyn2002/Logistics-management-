import { CHECKS, ComplianceContext, DEFAULT_RULES, DocLite, evaluateRules, gatePasses } from './compliance';
import { ewayRequired, ewayValidUntil, ewayValidityDays, financialYear, haversineKm, indiaMonthStart, seriesNumber } from './eway';
import { applyBps, computeGst, computeSettlement, computeTds, lanePricePaise, rupeesText } from './money';
import { TRIP_TRANSITIONS, actorFor, canTransition, detentionSummary, nextStatuses } from './trip-state';

const day = 86_400_000;
const now = new Date('2026-12-01T06:00:00Z');
const tripEnd = new Date(now.getTime() + 3 * day);
const doc = (type: DocLite['type'], over: Partial<DocLite> = {}): DocLite => ({ type, status: 'VERIFIED', expiresOn: new Date(now.getTime() + 60 * day), ...over });

function ctx(over: Partial<ComplianceContext> = {}): ComplianceContext {
  return {
    vehicle: { gvwKg: 16000, payloadKg: 10000, fastagActive: true, hasGps: true, status: 'ACTIVE' },
    driver: { status: 'ACTIVE' },
    vehicleDocs: [doc('RC', { expiresOn: null }), doc('FITNESS'), doc('INSURANCE'), doc('PUC'), doc('ROAD_TAX'), doc('PERMIT', { meta: { national: true } })],
    driverDocs: [doc('DRIVING_LICENCE', { meta: { classes: ['HMV'] } })],
    order: { weightKg: 9000, isHazmat: false, isOdc: false, pickupState: '27', dropState: '29' },
    tripEnd,
    ...over,
  };
}
const rules = DEFAULT_RULES.map((r) => ({ ...r, active: true }));
const failed = (c: ComplianceContext) => evaluateRules(rules, c).filter((r) => !r.passed).map((r) => r.ruleCode);

describe('compliance rules', () => {
  it('passes a fully compliant vehicle and driver', () => {
    expect(failed(ctx())).toEqual([]);
    expect(gatePasses(evaluateRules(rules, ctx()))).toBe(true);
  });

  it('blocks when a document expires before the trip ends, even if valid today', () => {
    const c = ctx();
    c.vehicleDocs = c.vehicleDocs.map((d) => (d.type === 'FITNESS' ? { ...d, expiresOn: new Date(tripEnd.getTime() - 1) } : d));
    expect(failed(c)).toEqual(['FITNESS']);
    expect(gatePasses(evaluateRules(rules, c))).toBe(false);
  });

  it('accepts a document that expires exactly at trip end', () => {
    const c = ctx();
    c.vehicleDocs = c.vehicleDocs.map((d) => (d.type === 'FITNESS' ? { ...d, expiresOn: tripEnd } : d));
    expect(failed(c)).toEqual([]);
  });

  it('blocks missing, unverified and rejected documents', () => {
    const missing = ctx();
    missing.vehicleDocs = missing.vehicleDocs.filter((d) => d.type !== 'INSURANCE');
    expect(failed(missing)).toEqual(['INSURANCE']);

    const unverified = ctx();
    unverified.vehicleDocs = unverified.vehicleDocs.map((d) => (d.type === 'PUC' ? { ...d, status: 'UNVERIFIED' as const } : d));
    expect(failed(unverified)).toEqual(['PUC']);

    const rejected = ctx();
    rejected.driverDocs = [doc('DRIVING_LICENCE', { status: 'REJECTED', meta: { classes: ['HMV'] } })];
    expect(failed(rejected)).toEqual(expect.arrayContaining(['DL', 'DL_CLASS']));
  });

  it('prefers a verified renewal over an expired older document', () => {
    const c = ctx();
    c.vehicleDocs.push(doc('FITNESS', { expiresOn: new Date(now.getTime() - day) }));
    expect(failed(c)).toEqual([]);
  });

  it('a warning does not block the gate', () => {
    const c = ctx();
    c.vehicle.hasGps = false;
    const res = evaluateRules(rules, c);
    expect(res.find((r) => r.ruleCode === 'GPS')?.passed).toBe(false);
    expect(gatePasses(res)).toBe(true);
  });

  it('matches licence class to vehicle weight', () => {
    const light = ctx();
    light.driverDocs = [doc('DRIVING_LICENCE', { meta: { classes: ['LMV'] } })];
    expect(failed(light)).toEqual(['DL_CLASS']); // 16 t vehicle needs a heavy licence
    light.vehicle = { ...light.vehicle, gvwKg: 7500, payloadKg: 4000 };
    light.order.weightKg = 3000;
    expect(failed(light)).toEqual([]);
    light.vehicle.gvwKg = 7501;
    expect(failed(light)).toEqual(['DL_CLASS']);
  });

  it('requires a hazardous-goods endorsement only for hazardous cargo', () => {
    const c = ctx();
    c.order.isHazmat = true;
    expect(failed(c)).toEqual(['HAZMAT']);
    c.driverDocs = [doc('DRIVING_LICENCE', { meta: { classes: ['HMV'], hazmatEndorsement: true } })];
    expect(failed(c)).toEqual([]);
  });

  it('blocks overload, inactive FASTag and inactive subjects', () => {
    const c = ctx();
    c.order.weightKg = 10001;
    c.vehicle.fastagActive = false;
    c.driver.status = 'SUSPENDED';
    expect(failed(c).sort()).toEqual(['ACTIVE', 'FASTAG', 'OVERLOAD']);
  });

  it('checks state permit coverage and exempts light vehicles', () => {
    const c = ctx();
    c.vehicleDocs = c.vehicleDocs.map((d) => (d.type === 'PERMIT' ? { ...d, meta: { states: ['27'] } } : d));
    expect(failed(c)).toEqual(['PERMIT_STATES']);
    c.vehicleDocs = c.vehicleDocs.filter((d) => d.type !== 'PERMIT');
    c.vehicle = { ...c.vehicle, gvwKg: 2900, payloadKg: 1500 };
    c.order.weightKg = 1000;
    c.driverDocs = [doc('DRIVING_LICENCE', { meta: { classes: ['LMV'] } })];
    expect(failed(c)).toEqual([]);
  });

  it('never lets an unknown check pass silently', () => {
    const res = evaluateRules([{ code: 'X', check: 'DOES_NOT_EXIST', params: {}, severity: 'BLOCK', active: true }], ctx());
    expect(res[0].passed).toBe(false);
    expect(gatePasses(res)).toBe(false);
  });

  it('ignores inactive rules and every default rule names a real check', () => {
    expect(evaluateRules([{ ...rules[0], active: false }], ctx())).toEqual([]);
    for (const r of DEFAULT_RULES) expect(CHECKS[r.check]).toBeDefined();
  });
});

describe('trip state machine', () => {
  it('follows the happy path one step at a time', () => {
    expect(canTransition('ASSIGNED', 'AT_PICKUP', 'DRIVER')).toBe(true);
    expect(canTransition('AT_PICKUP', 'LOADED', 'DRIVER')).toBe(true);
    expect(canTransition('LOADED', 'IN_TRANSIT', 'DRIVER')).toBe(true);
    expect(canTransition('IN_TRANSIT', 'AT_DROP', 'OPS')).toBe(true);
    expect(canTransition('AT_DROP', 'UNLOADED', 'DRIVER')).toBe(true);
  });

  it('rejects skipping steps and going backwards', () => {
    expect(canTransition('ASSIGNED', 'LOADED', 'OPS')).toBe(false);
    expect(canTransition('ASSIGNED', 'IN_TRANSIT', 'OPS')).toBe(false);
    expect(canTransition('IN_TRANSIT', 'AT_PICKUP', 'OPS')).toBe(false);
    expect(canTransition('CLOSED', 'ASSIGNED', 'OPS')).toBe(false);
  });

  it('does not let a driver cancel, and nobody cancels once loaded', () => {
    expect(canTransition('ASSIGNED', 'CANCELLED', 'DRIVER')).toBe(false);
    expect(canTransition('ASSIGNED', 'CANCELLED', 'OPS')).toBe(true);
    expect(canTransition('LOADED', 'CANCELLED', 'OPS')).toBe(false);
    expect(canTransition('IN_TRANSIT', 'CANCELLED', 'OPS')).toBe(false);
  });

  it('keeps POD, settlement and closure out of manual reach', () => {
    for (const actor of ['DRIVER', 'OPS'] as const) {
      expect(canTransition('UNLOADED', 'POD_SUBMITTED', actor)).toBe(false);
      expect(canTransition('POD_SUBMITTED', 'POD_VERIFIED', actor)).toBe(false);
      expect(canTransition('POD_VERIFIED', 'SETTLED', actor)).toBe(false);
      expect(canTransition('SETTLED', 'CLOSED', actor)).toBe(false);
    }
    expect(nextStatuses('UNLOADED', 'DRIVER')).toEqual([]);
  });

  it('terminal states have no exits and every target is a known state', () => {
    expect(TRIP_TRANSITIONS.CLOSED).toEqual([]);
    expect(TRIP_TRANSITIONS.CANCELLED).toEqual([]);
    for (const list of Object.values(TRIP_TRANSITIONS)) for (const t of list) expect(TRIP_TRANSITIONS[t.to]).toBeDefined();
  });

  it('maps roles to actors', () => {
    expect(actorFor('DRIVER')).toBe('DRIVER');
    expect(actorFor('SUPPLIER')).toBe('DRIVER');
    expect(actorFor('OPS')).toBe('OPS');
    expect(actorFor('ADMIN')).toBe('OPS');
    expect(actorFor('FINANCE')).toBeNull();
  });
});

describe('money', () => {
  it('writes an amount for a person in rupees, with the paise in full when there are any', () => {
    expect(rupeesText(125000)).toBe('Rs 1,250');
    expect(rupeesText(125050)).toBe('Rs 1,250.50');
    expect(rupeesText(1250)).toBe('Rs 12.50');
    expect(rupeesText(5)).toBe('Rs 0.05');
    expect(rupeesText(12_500_000_00)).toBe('Rs 1,25,00,000');
    expect(rupeesText(-9950)).toBe('-Rs 99.50');
    expect(rupeesText(0)).toBe('Rs 0');
  });

  const rates = { individualBps: 100, otherBps: 200, noPanBps: 2000 };
  const tds = (over = {}) => ({ category: 'INDIVIDUAL_HUF' as const, exempt: false, declarationValidUntil: null, hasPan: true, rates, asOf: now, ...over });

  it('rounds basis points to the nearest paisa', () => {
    expect(applyBps(100_00, 100)).toBe(100);
    expect(applyBps(333, 100)).toBe(3);
    expect(applyBps(350, 100)).toBe(4);
  });

  it('applies TDS by supplier category', () => {
    expect(computeTds({ ...tds(), basePaise: 50_000_00 })).toEqual({ rateBps: 100, tdsPaise: 500_00, taxedPaise: 50_000_00, catchUpPaise: 0, reason: 'RATE' });
    expect(computeTds({ ...tds({ category: 'OTHER' }), basePaise: 50_000_00 })).toEqual({ rateBps: 200, tdsPaise: 1000_00, taxedPaise: 50_000_00, catchUpPaise: 0, reason: 'RATE' });
  });

  it('charges the higher rate without PAN, even with a declaration', () => {
    expect(computeTds({ ...tds({ hasPan: false, exempt: true }), basePaise: 10_000_00 })).toEqual({ rateBps: 2000, tdsPaise: 2000_00, taxedPaise: 10_000_00, catchUpPaise: 0, reason: 'NO_PAN' });
  });

  it('honours a small-transporter declaration only while it is valid', () => {
    expect(computeTds({ ...tds({ exempt: true }), basePaise: 10_000_00 }).tdsPaise).toBe(0);
    expect(computeTds({ ...tds({ exempt: true, declarationValidUntil: new Date(now.getTime() + day) }), basePaise: 10_000_00 }).tdsPaise).toBe(0);
    expect(computeTds({ ...tds({ exempt: true, declarationValidUntil: new Date(now.getTime() - day) }), basePaise: 10_000_00 }).tdsPaise).toBe(100_00);
  });

  describe('TDS thresholds (Income-tax Act 2025)', () => {
    const thresholds = { perPaymentPaise: 30_000_00, annualPaise: 1_00_000_00 };
    const at = (basePaise: number, priorGrossPaise = 0, pendingUntaxedPaise = 0, over = {}) =>
      computeTds({ ...tds(over), basePaise, thresholds, history: { priorGrossPaise, pendingUntaxedPaise } });

    it('takes none on a payment up to ₹30,000 while the year stays within ₹1 lakh', () => {
      expect(at(30_000_00)).toEqual({ rateBps: 0, tdsPaise: 0, taxedPaise: 0, catchUpPaise: 0, reason: 'BELOW_THRESHOLD' });
      expect(at(25_000_00, 75_000_00, 75_000_00).reason).toBe('BELOW_THRESHOLD'); // exactly ₹1 lakh
    });

    it('taxes a single payment over ₹30,000 without catching up earlier ones while the year is within ₹1 lakh', () => {
      expect(at(30_000_01, 20_000_00, 20_000_00)).toMatchObject({ rateBps: 100, taxedPaise: 30_000_01, catchUpPaise: 0, tdsPaise: 300_00, reason: 'RATE' });
    });

    it('catches up the untaxed earlier payments when the year first goes over ₹1 lakh', () => {
      const r = at(25_000_00, 90_000_00, 90_000_00);
      expect(r).toEqual({ rateBps: 100, catchUpPaise: 90_000_00, taxedPaise: 1_15_000_00, tdsPaise: 1_150_00, reason: 'RATE' });
    });

    it('taxes only the new payment once the earlier ones are caught up', () => {
      expect(at(10_000_00, 1_15_000_00, 0)).toMatchObject({ taxedPaise: 10_000_00, tdsPaise: 100_00, catchUpPaise: 0 });
    });

    it('applies the thresholds before the no-PAN rate, and the no-PAN rate above them', () => {
      expect(at(10_000_00, 0, 0, { hasPan: false }).reason).toBe('BELOW_THRESHOLD');
      expect(at(40_000_00, 0, 0, { hasPan: false })).toMatchObject({ rateBps: 2000, tdsPaise: 8_000_00, reason: 'NO_PAN' });
    });

    it('keeps a valid declaration ahead of everything', () => {
      expect(at(5_00_000_00, 2_00_000_00, 50_000_00, { exempt: true }).reason).toBe('DECLARATION');
    });

    it('says why nothing was taken on a nil amount', () => {
      expect(at(0).reason).toBe('NIL');
    });

    it('carries the catch-up into the settlement, which still balances', () => {
      const s = computeSettlement({ hirePaise: 20_000_00, additionsPaise: 0, deductionsPaise: 0, advancesPaise: 0, tds: { ...tds(), thresholds, history: { priorGrossPaise: 95_000_00, pendingUntaxedPaise: 95_000_00 } } });
      expect(s).toMatchObject({ tdsCatchUpPaise: 95_000_00, tdsTaxedPaise: 1_15_000_00, tdsPaise: 1_150_00, tdsReason: 'RATE' });
      expect(s.grossPaise).toBe(s.tdsPaise + s.advancesPaise + s.netPayablePaise);
    });
  });

  it('computes a settlement and its identity always holds', () => {
    const s = computeSettlement({ hirePaise: 40_000_00, additionsPaise: 1_500_00, deductionsPaise: 500_00, advancesPaise: 20_000_00, tds: tds() });
    expect(s.grossPaise).toBe(41_000_00);
    expect(s.tdsPaise).toBe(410_00);
    expect(s.netPayablePaise).toBe(20_590_00);
    expect(s.grossPaise).toBe(s.tdsPaise + s.advancesPaise + s.netPayablePaise);
  });

  it('shows a recoverable balance when advances exceed earnings', () => {
    const s = computeSettlement({ hirePaise: 10_000_00, additionsPaise: 0, deductionsPaise: 4_000_00, advancesPaise: 9_000_00, tds: tds() });
    expect(s.netPayablePaise).toBe(6_000_00 - 60_00 - 9_000_00);
    expect(s.netPayablePaise).toBeLessThan(0);
  });

  it('nets the cash a driver holds against what is left to pay, never more (PAY-1)', () => {
    const base = { hirePaise: 10_000_00, additionsPaise: 0, deductionsPaise: 0, advancesPaise: 2_000_00, tds: tds() };
    const some = computeSettlement({ ...base, cashHeldPaise: 3_000_00 });
    expect(some.cashNettedPaise).toBe(3_000_00);
    expect(some.netPayablePaise).toBe(10_000_00 - 100_00 - 2_000_00 - 3_000_00);
    expect(some.grossPaise).toBe(some.tdsPaise + some.advancesPaise + some.cashNettedPaise + some.netPayablePaise);
    // More cash than is left to pay: the rest stays with the driver to deposit; nothing becomes recoverable.
    const more = computeSettlement({ ...base, cashHeldPaise: 50_000_00 });
    expect(more.cashNettedPaise).toBe(10_000_00 - 100_00 - 2_000_00);
    expect(more.netPayablePaise).toBe(0);
    // Already recoverable before cash: no cash is netted.
    const owed = computeSettlement({ ...base, advancesPaise: 12_000_00, cashHeldPaise: 1_000_00 });
    expect(owed.cashNettedPaise).toBe(0);
    expect(owed.netPayablePaise).toBeLessThan(0);
    expect(computeSettlement(base).cashNettedPaise).toBe(0);
  });

  it('never produces a negative gross', () => {
    const s = computeSettlement({ hirePaise: 1_000_00, additionsPaise: 0, deductionsPaise: 5_000_00, advancesPaise: 0, tds: tds() });
    expect(s.grossPaise).toBe(0);
    expect(s.tdsPaise).toBe(0);
  });

  it('holds the settlement identity across many random cases', () => {
    let seed = 42;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 500; i++) {
      const s = computeSettlement({ hirePaise: rnd(90_000_00) + 1, additionsPaise: rnd(5_000_00), deductionsPaise: rnd(5_000_00), advancesPaise: rnd(50_000_00), tds: tds({ category: i % 2 ? 'OTHER' : 'INDIVIDUAL_HUF', hasPan: i % 7 !== 0 }), cashHeldPaise: rnd(20_000_00) });
      expect(s.grossPaise).toBe(s.tdsPaise + s.advancesPaise + s.cashNettedPaise + s.netPayablePaise);
      expect(s.cashNettedPaise).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(s.tdsPaise)).toBe(true);
    }
  });

  it('shows no tax under reverse charge', () => {
    expect(computeGst({ taxablePaise: 50_000_00, mode: 'RCM', forwardRateBps: 500, ourStateCode: '27', customerStateCode: '27' })).toEqual({ rateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 50_000_00 });
  });

  it('splits tax equally within a state and charges integrated tax across states', () => {
    const intra = computeGst({ taxablePaise: 50_000_00, mode: 'FORWARD', forwardRateBps: 500, ourStateCode: '27', customerStateCode: '27' });
    expect(intra).toEqual({ rateBps: 500, cgstPaise: 1250_00, sgstPaise: 1250_00, igstPaise: 0, totalPaise: 52_500_00 });
    const inter = computeGst({ taxablePaise: 50_000_00, mode: 'FORWARD', forwardRateBps: 1800, ourStateCode: '27', customerStateCode: '29' });
    expect(inter).toEqual({ rateBps: 1800, cgstPaise: 0, sgstPaise: 0, igstPaise: 9000_00, totalPaise: 59_000_00 });
    const unknown = computeGst({ taxablePaise: 1_000_00, mode: 'FORWARD', forwardRateBps: 500, ourStateCode: '27', customerStateCode: null });
    expect(unknown.igstPaise).toBe(50_00);
  });

  it('keeps the two halves equal on odd amounts', () => {
    const g = computeGst({ taxablePaise: 33_333, mode: 'FORWARD', forwardRateBps: 500, ourStateCode: '27', customerStateCode: '27' });
    expect(g.cgstPaise).toBe(g.sgstPaise);
    expect(g.totalPaise).toBe(33_333 + g.cgstPaise + g.sgstPaise);
  });

  it('prices a lane by trip, tonne or km', () => {
    expect(lanePricePaise('PER_TRIP', 45_000_00, 9000, null)).toBe(45_000_00);
    expect(lanePricePaise('PER_TONNE', 2_000_00, 9500, null)).toBe(19_000_00);
    expect(lanePricePaise('PER_KM', 45_00, 9000, 800)).toBe(36_000_00);
    expect(lanePricePaise('PER_KM', 45_00, 9000, null)).toBeNull();
  });
});

describe('e-way bill and series', () => {
  const p = { kmPerDay: 200, odcKmPerDay: 20 };

  it('needs an e-way bill only above the threshold', () => {
    expect(ewayRequired(50_000, 50_000)).toBe(false);
    expect(ewayRequired(50_001, 50_000)).toBe(true);
  });

  it('gives one day per 200 km, rounded up, minimum one', () => {
    expect(ewayValidityDays(1, false, p)).toBe(1);
    expect(ewayValidityDays(200, false, p)).toBe(1);
    expect(ewayValidityDays(201, false, p)).toBe(2);
    expect(ewayValidityDays(1400, false, p)).toBe(7);
    expect(ewayValidityDays(100, true, p)).toBe(5);
  });

  it('expires at midnight India time at the end of the last validity day', () => {
    // Generated 1 Dec 2026 14:00 IST, 150 km: valid to end of 2 Dec IST.
    const gen = new Date('2026-12-01T08:30:00Z');
    expect(ewayValidUntil(gen, 150, false, p).toISOString()).toBe('2026-12-02T18:29:59.999Z');
    expect(ewayValidUntil(gen, 450, false, p).toISOString()).toBe('2026-12-04T18:29:59.999Z');
    // Generated 00:10 IST on 2 Dec (still 1 Dec in UTC) counts from 2 Dec.
    expect(ewayValidUntil(new Date('2026-12-01T18:40:00Z'), 150, false, p).toISOString()).toBe('2026-12-03T18:29:59.999Z');
  });

  it('labels the Indian financial year, switching on 1 April India time', () => {
    expect(financialYear(new Date('2026-12-01T00:00:00Z'))).toBe('2026-27');
    expect(financialYear(new Date('2027-03-31T18:29:59Z'))).toBe('2026-27');
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28');
    expect(financialYear(new Date('2099-06-01T00:00:00Z'))).toBe('2099-00');
  });

  it('starts the month at midnight India time on the 1st', () => {
    // 02:00 India time on 1 January is still 31 December in UTC: it belongs to January.
    expect(indiaMonthStart(new Date('2026-12-31T20:30:00Z')).toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect(indiaMonthStart(new Date('2026-12-31T18:29:59Z')).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(indiaMonthStart(new Date('2026-12-15T06:00:00Z')).toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });

  it('formats series numbers and measures distance', () => {
    expect(seriesNumber('LR', '2026-27', 42)).toBe('LR/2026-27/000042');
    expect(Math.round(haversineKm(19.076, 72.8777, 28.6139, 77.209))).toBeGreaterThan(1100);
    expect(Math.round(haversineKm(19.076, 72.8777, 28.6139, 77.209))).toBeLessThan(1200);
  });
});

describe('detention', () => {
  const t0 = new Date('2026-12-01T00:00:00Z').getTime();
  const at = (toStatus: 'AT_PICKUP' | 'IN_TRANSIT' | 'AT_DROP' | 'UNLOADED' | 'LOADED', hours: number) => ({ toStatus, createdAt: new Date(t0 + hours * 3_600_000) });
  const free = { freeHoursPickup: 12, freeHoursDrop: 12 };

  it('is zero before the vehicle arrives anywhere', () => {
    expect(detentionSummary([], free, new Date(t0))).toEqual({ pickupWaitHours: null, dropWaitHours: null, billablePickupHours: 0, billableDropHours: 0 });
  });

  it('measures arrival to departure at pickup and arrival to unloading at drop', () => {
    const d = detentionSummary([at('AT_PICKUP', 0), at('LOADED', 10), at('IN_TRANSIT', 15.5), at('AT_DROP', 60), at('UNLOADED', 70)], free, new Date(t0 + 100 * 3_600_000));
    expect(d).toEqual({ pickupWaitHours: 15.5, dropWaitHours: 10, billablePickupHours: 3.5, billableDropHours: 0 });
  });

  it('keeps counting while the vehicle is still waiting', () => {
    const d = detentionSummary([at('AT_PICKUP', 0)], free, new Date(t0 + 20 * 3_600_000));
    expect(d.pickupWaitHours).toBe(20);
    expect(d.billablePickupHours).toBe(8);
  });

  it('charges nothing exactly at the free limit', () => {
    const d = detentionSummary([at('AT_DROP', 0), at('UNLOADED', 12)], free, new Date(t0 + 50 * 3_600_000));
    expect(d.billableDropHours).toBe(0);
  });
});
