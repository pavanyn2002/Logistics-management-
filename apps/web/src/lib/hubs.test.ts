import { describe, expect, it } from 'vitest';
import { type Hub, type HubForm, blankHub, formatDayHours, hubBody, hubToForm, parseDayHours, parseHolidays, validateHub } from './hubs';

const form = (over: Partial<HubForm> = {}): HubForm => ({
  ...blankHub(),
  owner: { id: 'owner-1', name: 'Fresh Mart', phone: null },
  code: 'WH-01', name: 'Hebbal store', addressLine: '12 Bellary Road, Hebbal', pincode: '560024', lat: '13.04', lng: '77.59',
  ...over,
});

describe('opening hours for a day', () => {
  it('reads windows separated by commas, with a hyphen or a dash, sorted', () => {
    expect(parseDayHours('14:00-21:00, 09:00–13:00')).toEqual({ ok: true, windows: [{ from: '09:00', to: '13:00' }, { from: '14:00', to: '21:00' }] });
  });
  it('treats blank as closed', () => {
    expect(parseDayHours('  ')).toEqual({ ok: true, windows: [] });
  });
  it('refuses what the API refuses: backwards, overlapping, more than three, not a time', () => {
    expect(parseDayHours('21:00-09:00').ok).toBe(false);
    expect(parseDayHours('09:00-13:00, 12:00-15:00').ok).toBe(false);
    expect(parseDayHours('06:00-07:00, 08:00-09:00, 10:00-11:00, 12:00-13:00').ok).toBe(false);
    expect(parseDayHours('9am-5pm').ok).toBe(false);
    expect(parseDayHours('09:00-24:30').ok).toBe(false);
  });
  it('writes windows back the way it reads them', () => {
    expect(formatDayHours([{ from: '09:00', to: '13:00' }, { from: '14:00', to: '24:00' }])).toBe('09:00-13:00, 14:00-24:00');
  });
});

describe('holidays', () => {
  it('reads dates separated by commas, spaces or lines, unique and sorted', () => {
    expect(parseHolidays('2026-12-25\n2026-01-26, 2026-12-25')).toEqual({ ok: true, holidays: ['2026-01-26', '2026-12-25'] });
  });
  it('refuses a date that does not exist', () => {
    expect(parseHolidays('2026-02-30').ok).toBe(false);
  });
});

describe('the hub form', () => {
  it('passes a complete hub and asks for the owner, code, point and address on a new one', () => {
    expect(validateHub(form(), 'create')).toEqual({});
    const e = validateHub(form({ owner: null, code: 'WH/01', lat: '', lng: '200', addressLine: 'x', pincode: '056001' }), 'create');
    expect(Object.keys(e).sort()).toEqual(['addressLine', 'code', 'lat', 'lng', 'owner', 'pincode']);
  });
  it('does not ask for the owner or code on an edit, where they cannot change', () => {
    expect(validateHub(form({ owner: null, code: '' }), 'edit')).toEqual({});
  });
  it('points to the day whose hours are wrong', () => {
    const e = validateHub(form({ hours: { ...blankHub().hours, wed: '18:00-09:00' } }), 'create');
    expect(e.hours).toMatch(/Wednesday/);
  });
  it('checks the contact phone, PIN code list, holidays and priority', () => {
    const e = validateHub(form({ contactPhone: '12345', pincodes: '056', holidays: '2026-13-01', priority: '-1' }), 'create');
    expect(Object.keys(e).sort()).toEqual(['contactPhone', 'holidays', 'pincodes', 'priority']);
  });

  it('sends the owner and code only when creating, and clears the contact on an edit when emptied', () => {
    const created = hubBody(form({ contactName: 'Asha', contactPhone: '98765 43210', pincodes: '560076, 5601', zoneIds: ['z1'] }), 'create');
    expect(created).toMatchObject({
      ownerId: 'owner-1', code: 'WH-01', lat: 13.04, lng: 77.59, contactName: 'Asha', contactPhone: '9876543210',
      pincodes: ['560076', '5601'], zoneIds: ['z1'], priority: 100, holidays: [], vehicleTypes: [],
    });
    expect(created.openingHours).toMatchObject({ mon: [{ from: '09:00', to: '21:00' }], sun: [] });
    const edited = hubBody(form({ contactName: '', contactPhone: '' }), 'edit');
    expect(edited).not.toHaveProperty('ownerId');
    expect(edited).not.toHaveProperty('code');
    expect(edited).toMatchObject({ contactName: null, contactPhone: null });
  });

  it('fills the form from a stored hub', () => {
    const hub: Hub = {
      id: 'h1', ownerId: 'owner-1', owner: { id: 'owner-1', name: 'Fresh Mart' }, code: 'WH-01', name: 'Hebbal store', kind: 'WAREHOUSE',
      addressLine: '12 Bellary Road', pincode: '560024', lat: 13.04, lng: 77.59, cityId: 'c1', city: { id: 'c1', code: 'bengaluru', name: 'Bengaluru' },
      contactName: null, contactPhone: '9876543210',
      openingHours: { mon: [{ from: '09:00', to: '13:00' }, { from: '14:00', to: '21:00' }], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] },
      holidays: ['2026-12-25'], vehicleTypes: ['TATA_ACE'], zones: [{ id: 'z1', name: 'North', active: true }], pincodes: ['560076'],
      priority: 10, active: true, createdAt: '', updatedAt: '',
    };
    expect(hubToForm(hub)).toMatchObject({
      owner: { id: 'owner-1', name: 'Fresh Mart' }, kind: 'WAREHOUSE', lat: '13.04', contactName: '', contactPhone: '9876543210',
      hours: { mon: '09:00-13:00, 14:00-21:00', tue: '' }, holidays: '2026-12-25', vehicleTypes: ['TATA_ACE'], zoneIds: ['z1'], pincodes: '560076', priority: '10',
    });
  });
});
