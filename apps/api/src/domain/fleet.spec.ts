import { costPerOrder, covering, crewProblem, MAX_SHIFT_DAYS, overlapping, shiftDates, shiftSpan, transportInvoiceDue } from './fleet';

const span = (from: string, to: string) => ({ startsAt: new Date(`2026-12-07T${from}:00+05:30`), endsAt: new Date(`2026-12-07T${to}:00+05:30`) });

describe('driver shifts', () => {
  it('makes a shift on a local day, within the longest shift allowed', () => {
    const r = shiftSpan('2026-12-07', '08:00', '18:00', 600);
    expect(r).toEqual({ ok: true, span: span('08:00', '18:00') });
    expect(shiftSpan('2026-12-07', '08:00', '18:01', 600)).toMatchObject({ ok: false, message: expect.stringMatching(/at most 10 hours/) });
    expect(shiftSpan('2026-12-07', '18:00', '08:00', 600)).toMatchObject({ ok: false });
    expect(shiftSpan('2026-02-30', '08:00', '12:00', 600)).toMatchObject({ ok: false });
  });

  it('lists the days of a range on the weekdays chosen, and refuses a range too long or backwards', () => {
    // 7 Dec 2026 is a Monday.
    expect(shiftDates('2026-12-07', '2026-12-13', [1, 3, 5])).toEqual({ ok: true, dates: ['2026-12-07', '2026-12-09', '2026-12-11'] });
    expect(shiftDates('2026-12-07', '2026-12-08', [])).toEqual({ ok: true, dates: ['2026-12-07', '2026-12-08'] });
    expect(shiftDates('2026-12-08', '2026-12-07', [])).toMatchObject({ ok: false });
    expect(shiftDates('2026-12-07', '2026-12-07', [0])).toMatchObject({ ok: false });
    const last = new Date(Date.parse('2026-12-01T00:00:00Z') + MAX_SHIFT_DAYS * 86_400_000).toISOString().slice(0, 10);
    expect(shiftDates('2026-12-01', last, [])).toMatchObject({ ok: false, message: expect.stringMatching(/at most/) });
  });

  it('finds an overlapping shift, touching ends not overlapping, and a shift holding a whole route', () => {
    const shifts = [span('08:00', '13:00'), span('14:00', '20:00')];
    expect(overlapping(shifts, span('13:00', '14:00'))).toBeUndefined();
    expect(overlapping(shifts, span('12:59', '14:00'))).toBe(shifts[0]);
    expect(covering(shifts, span('14:00', '20:00'))).toBe(shifts[1]);
    expect(covering(shifts, span('12:00', '15:00'))).toBeUndefined();
  });
});

describe('who carries what', () => {
  it("lets a gig driver carry anything, a merchant's driver only its orders, and an employed driver no hire", () => {
    expect(crewProblem({ employment: 'GIG', employerId: null }, { customerId: 'm1' }, 50_000)).toBeNull();
    expect(crewProblem({ employment: 'EMPLOYED', employerId: null }, { customerId: 'm1' }, null)).toBeNull();
    expect(crewProblem({ employment: 'EMPLOYED', employerId: 'm1' }, { customerId: 'm1' }, 0)).toBeNull();
    expect(crewProblem({ employment: 'EMPLOYED', employerId: 'm1' }, { customerId: 'm2' }, null)?.code).toBe('NOT_EMPLOYER_ORDER');
    expect(crewProblem({ employment: 'EMPLOYED', employerId: null }, { customerId: 'm1' }, 1)?.code).toBe('OWN_FLEET_NO_HIRE');
  });

  it("raises no transport invoice for the client's own store, or a merchant's goods carried by its own driver", () => {
    const base = { customerId: 'm1', ownGoods: false, ownFleet: false, ownFleetEmployerId: null };
    expect(transportInvoiceDue(base)).toBe(true);
    expect(transportInvoiceDue({ ...base, ownGoods: true })).toBe(false);
    expect(transportInvoiceDue({ ...base, ownFleet: true, ownFleetEmployerId: 'm1' })).toBe(false);
    // The client's own driver delivering for a merchant is billed as before.
    expect(transportInvoiceDue({ ...base, ownFleet: true, ownFleetEmployerId: null })).toBe(true);
    expect(transportInvoiceDue({ ...base, ownFleet: true, ownFleetEmployerId: 'm2' })).toBe(true);
  });
});

describe("a route's cost", () => {
  it('shares it over the orders in whole paise that add up', () => {
    const shares = costPerOrder(100_001, ['a', 'b', 'c']);
    expect([...shares.values()]).toEqual([33_334, 33_334, 33_333]);
    expect(costPerOrder(500, []).size).toBe(0);
    expect(() => costPerOrder(-1, ['a'])).toThrow();
  });
});
