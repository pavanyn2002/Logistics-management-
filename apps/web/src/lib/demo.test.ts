import { describe, expect, it } from 'vitest';
import { DEMO_MAX_DRIVERS, type DemoDriverRow, demoBody, demoCounts, startedMessage } from './demo';

describe('demo mode', () => {
  it('sends the number of drivers, and the vehicle type and city only when chosen', () => {
    expect(demoBody({ drivers: '5', vehicleType: '', cityId: '' })).toEqual({ body: { drivers: 5 }, errors: {} });
    expect(demoBody({ drivers: ' 3 ', vehicleType: 'TATA_ACE', cityId: 'c1' }).body).toEqual({ drivers: 3, vehicleType: 'TATA_ACE', cityId: 'c1' });
    expect(demoBody({ drivers: String(DEMO_MAX_DRIVERS), vehicleType: '', cityId: '' }).body).toEqual({ drivers: DEMO_MAX_DRIVERS });
  });

  it('refuses a number of drivers outside 1 to the most allowed, or not a whole number', () => {
    for (const drivers of ['0', String(DEMO_MAX_DRIVERS + 1), '2.5', '', 'five', '-1']) {
      const r = demoBody({ drivers, vehicleType: '', cityId: '' });
      expect(r.body).toBeNull();
      expect(r.errors.drivers).toContain(String(DEMO_MAX_DRIVERS));
    }
  });

  it('counts the drivers online and on a trip', () => {
    const d = (online: boolean, trip: boolean): DemoDriverRow => ({ partyId: 'p', name: 'n', online, position: null, trip: trip ? { id: 't', tripNo: 'T1', status: 'ASSIGNED' } : null });
    expect(demoCounts([d(true, true), d(true, false), d(false, false)])).toEqual({ online: 2, onTrip: 1 });
    expect(demoCounts([])).toEqual({ online: 0, onTrip: 0 });
  });

  it('says after a start how many are online, and why one was left out', () => {
    const d = (online: boolean): DemoDriverRow => ({ partyId: 'p', name: 'n', online, position: null, trip: null });
    expect(startedMessage({ allowed: true, running: true, drivers: [d(true), d(true)], skipped: [] })).toBe('Demo drivers online: 2');
    expect(startedMessage({ allowed: true, running: true, drivers: [d(true), d(false)], skipped: [{ name: 'Demo driver 2', reason: 'Your account is SUSPENDED' }] }))
      .toBe('Demo drivers online: 1; 1 could not go online (Demo driver 2: Your account is SUSPENDED)');
  });
});
