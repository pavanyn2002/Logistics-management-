import { parseProfile, withoutNotes } from './profile';

const city = { code: 'bengaluru', name: 'Bengaluru', stateCode: '29' };
const fare = { vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, perKmPaise: 25_00, validFrom: '2026-12-10T00:00:00+05:30' };

describe('install profile', () => {
  it('accepts a full profile and an empty one', () => {
    expect(parseProfile({ version: 1 })).toEqual({ ok: true, profile: { version: 1 } });
    const full = {
      version: 1,
      settings: { company: { legalName: 'Ravi Transport' }, channels: { bookingEnabled: true } },
      vehicleTypes: [{ code: 'TATA_ACE', name: 'Tata Ace', payloadKg: 750, serviceTypes: ['CITY_ON_DEMAND'] }],
      cities: [{ ...city, zones: [{ name: 'Urban', pincodes: ['560'] }], fareRules: [fare] }],
      earningRules: [{ vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: '2026-12-10T00:00:00+05:30' }],
      carriers: [{ code: 'mock', enabled: false, config: {} }],
    };
    expect(parseProfile(full).ok).toBe(true);
  });

  it('refuses a profile that is not version 1, and keys it does not know', () => {
    expect(parseProfile([])).toEqual({ ok: false, errors: ['The profile must be a JSON object'] });
    expect(parseProfile({ version: 2 })).toMatchObject({ ok: false, errors: ['version must be 1'] });
    expect(parseProfile({ version: 1, citys: [] })).toMatchObject({ ok: false, errors: ['Unknown key "citys"'] });
  });

  it('names each problem with its place in the file', () => {
    const r = parseProfile({
      version: 1,
      settings: { company: 'Ravi' },
      cities: [{ code: 'bengaluru', name: 'Bengaluru' }, { ...city, zones: [{ pincodes: ['560'] }], fareRules: [{ ...fare, validFrom: 'next week' }] }],
      earningRules: [{ vehicleType: 'TATA_ACE', validFrom: '2026-12-10T00:00:00Z' }],
      carriers: [{ code: 'mock', enabled: 'yes', config: [] }],
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors).toEqual([
      'settings.company must be an object of settings',
      'cities[0].stateCode is required',
      'cities[1] repeats the city code "bengaluru"',
      'cities[1].zones[0].name is required',
      'cities[1].fareRules[0].validFrom must be a date and time',
      'earningRules[0].kind is required',
      'carriers[0].enabled must be true or false',
      'carriers[0].config must be an object',
    ]);
  });

  it('refuses the same zone, fare rule, vehicle type or carrier twice', () => {
    const r = parseProfile({
      version: 1,
      vehicleTypes: [{ code: 'TATA_ACE' }, { code: 'TATA_ACE' }],
      cities: [{ ...city, zones: [{ name: 'Urban' }, { name: 'Urban' }], fareRules: [fare, { ...fare, validFrom: '2026-12-09T18:30:00Z' }] }],
      carriers: [{ code: 'mock', enabled: true, config: {} }, { code: 'mock', enabled: false, config: {} }],
    });
    expect(!r.ok && r.errors).toEqual([
      'vehicleTypes[1] repeats the code "TATA_ACE"',
      'cities[0].zones[1] repeats the zone "Urban"',
      'cities[0].fareRules[1] repeats a rule for TATA_ACE CITY_ON_DEMAND from the same time',
      'carriers[1] repeats the carrier "mock"',
    ]);
  });

  it('leaves out notes (keys starting with "_") before anything is sent', () => {
    expect(withoutNotes({ _note: 'Bengaluru first', code: 'bengaluru', zones: [{ _why: 'x', name: 'Urban' }] })).toEqual({ code: 'bengaluru', zones: [{ name: 'Urban' }] });
    expect(parseProfile({ version: 1, _readme: 'Edit me', cities: [{ ...city, _note: 'pilot' }] })).toEqual({ ok: true, profile: { version: 1, cities: [city] } });
  });
});
