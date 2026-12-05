import { describe, expect, it } from 'vitest';
import { carrierBody, dropChangeBody, editableConfig, mayCancelCarrier, mayChangeDrop, vehicleTypeBody } from './console';

describe('mayChangeDrop', () => {
  it('offers a drop change on a same-city order until it is delivered or cancelled', () => {
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'ASSIGNED' })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_SCHEDULED', status: 'OPEN' })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'IN_PROGRESS' })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'INTERCITY_FTL', status: 'ASSIGNED' })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'DELIVERED' })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'CANCELLED' })).toBe(false);
    expect(mayChangeDrop({ status: 'OPEN' })).toBe(false);
  });
});

describe('dropChangeBody', () => {
  const f = { dropName: ' Ravi ', dropAddress: ' 4, Sampige Road ', dropPincode: '', dropLat: '', dropLng: '', consigneePhone: '' };

  it('sends the trimmed name and address, and the optional parts only when given', () => {
    expect(dropChangeBody(f, false)).toEqual({ body: { dropName: 'Ravi', dropAddress: '4, Sampige Road' }, errors: null });
    expect(dropChangeBody({ ...f, dropPincode: '560003', dropLat: '13.0035', dropLng: '77.5709', consigneePhone: '+91 98450 12345' }, true).body).toEqual({
      dropName: 'Ravi', dropAddress: '4, Sampige Road', dropPincode: '560003', dropLat: 13.0035, dropLng: 77.5709, consigneePhone: '9845012345',
    });
  });

  it('needs the coordinates for an order priced from a map point, and both or neither', () => {
    expect(dropChangeBody(f, true).errors?.dropLat).toMatch(/map point/);
    expect(dropChangeBody({ ...f, dropLat: '13.0' }, false).errors?.dropLng).toMatch(/both/);
    expect(dropChangeBody({ ...f, dropLng: '77.5' }, false).errors?.dropLat).toMatch(/both/);
    expect(dropChangeBody({ ...f, dropLat: '91', dropLng: '77' }, false).errors?.dropLat).toBeTruthy();
    expect(dropChangeBody({ ...f, dropLat: '13', dropLng: 'east' }, false).errors?.dropLng).toBeTruthy();
  });

  it('refuses a short name or address, a bad PIN code and a bad mobile', () => {
    const r = dropChangeBody({ ...f, dropName: 'R', dropAddress: ' ', dropPincode: '056000', consigneePhone: '12345' }, false);
    expect(Object.keys(r.errors ?? {}).sort()).toEqual(['consigneePhone', 'dropAddress', 'dropName', 'dropPincode']);
    expect(dropChangeBody({ ...f, dropName: 'x'.repeat(161) }, false).errors?.dropName).toBeTruthy();
    expect(dropChangeBody({ ...f, dropName: 'x'.repeat(160), dropAddress: 'y'.repeat(300) }, false).body).not.toBeNull();
  });
});

describe('carrierBody', () => {
  const f = { name: '', enabled: true, config: '{"authToken": "abcdefgh12", "environment": "test"}', webhookSecret: '', pan: 'aaacb1234c' };

  it('sends the parsed settings, an upper-cased PAN and only what is filled in', () => {
    expect(carrierBody(f)).toEqual({ body: { enabled: true, config: { authToken: 'abcdefgh12', environment: 'test' }, pan: 'AAACB1234C' }, errors: null });
    expect(carrierBody({ ...f, name: ' Borzo ', webhookSecret: ' s3cret-key ', pan: '' }).body).toEqual({ name: 'Borzo', enabled: true, config: { authToken: 'abcdefgh12', environment: 'test' }, webhookSecret: 's3cret-key' });
    expect(carrierBody({ ...f, config: '' }).body?.config).toEqual({});
  });

  it('refuses settings that are not a JSON object, and a masked credential', () => {
    for (const config of ['[1,2]', 'null', '"text"', '{bad json']) expect(carrierBody({ ...f, config }).errors?.config).toMatch(/JSON object/);
    expect(carrierBody({ ...f, config: '{"authToken": "…ab12"}' }).errors?.config).toMatch(/masked/);
  });

  it('refuses a short secret, a bad PAN and a one-letter name', () => {
    const r = carrierBody({ ...f, name: 'B', webhookSecret: 'short', pan: 'ABC' });
    expect(Object.keys(r.errors ?? {}).sort()).toEqual(['name', 'pan', 'webhookSecret']);
  });
});

describe('mayCancelCarrier', () => {
  it('offers cancelling only a booked carrier whose courier does not have the goods yet', () => {
    expect(mayCancelCarrier({ status: 'BOOKED', trip: { status: 'ASSIGNED' } })).toBe(true);
    expect(mayCancelCarrier({ status: 'BOOKED', trip: { status: 'AT_PICKUP' } })).toBe(true);
    expect(mayCancelCarrier({ status: 'BOOKED', trip: null })).toBe(true);
    expect(mayCancelCarrier({ status: 'BOOKED', trip: { status: 'LOADED' } })).toBe(false);
    expect(mayCancelCarrier({ status: 'PENDING', trip: null })).toBe(false);
    expect(mayCancelCarrier({ status: 'CANCELLED', trip: { status: 'ASSIGNED' } })).toBe(false);
  });
});

describe('editableConfig', () => {
  it('leaves masked credentials out so they are typed again', () => {
    expect(JSON.parse(editableConfig({ authToken: '…ab12', environment: 'test', vehicleTypes: { TATA_ACE: 7 } }))).toEqual({ environment: 'test', vehicleTypes: { TATA_ACE: 7 } });
    expect(editableConfig(undefined)).toBe('{}');
  });
});

describe('vehicleTypeBody', () => {
  const f = { code: ' ev_three_wheeler ', name: ' EV three-wheeler ', payloadKg: '500', bodyLengthMm: '', bodyWidthMm: '', bodyHeightMm: '', gvwKg: '', serviceTypes: ['CITY_ON_DEMAND'], sortOrder: '' };

  it('makes an entry with an upper-cased code, and leaves the code out of a change', () => {
    expect(vehicleTypeBody(f, true)).toEqual({ body: { code: 'EV_THREE_WHEELER', name: 'EV three-wheeler', payloadKg: 500, serviceTypes: ['CITY_ON_DEMAND'] }, errors: null });
    expect(vehicleTypeBody({ ...f, code: '' }, false).body).not.toHaveProperty('code');
    // A size left blank is left out of a new entry, and cleared on a change.
    expect(vehicleTypeBody(f, true).body).not.toHaveProperty('bodyLengthMm');
    expect(vehicleTypeBody({ ...f, bodyWidthMm: '1400' }, false).body).toMatchObject({ bodyLengthMm: null, bodyWidthMm: 1400, bodyHeightMm: null });
    expect(vehicleTypeBody({ ...f, bodyLengthMm: '2100', bodyWidthMm: '1400', bodyHeightMm: '100', sortOrder: '5' }, true).body).toMatchObject({ bodyLengthMm: 2100, bodyWidthMm: 1400, bodyHeightMm: 100, sortOrder: 5 });
  });

  it('takes a gross weight, leaves it out of a new entry when blank, and clears it on a change', () => {
    expect(vehicleTypeBody({ ...f, gvwKg: '16000' }, true).body).toMatchObject({ gvwKg: 16000 });
    expect(vehicleTypeBody(f, true).body).not.toHaveProperty('gvwKg');
    expect(vehicleTypeBody(f, false).body).toMatchObject({ gvwKg: null });
    expect(vehicleTypeBody({ ...f, gvwKg: '99' }, true).errors?.gvwKg).toBeTruthy();
    expect(vehicleTypeBody({ ...f, gvwKg: '60001' }, true).errors?.gvwKg).toBeTruthy();
  });

  it('refuses a bad code, payload, size or no service type', () => {
    const r = vehicleTypeBody({ ...f, code: '9X', name: 'E', payloadKg: '80001', bodyLengthMm: '99', bodyWidthMm: '5001', serviceTypes: ['BOAT'], sortOrder: '100001' }, true);
    expect(Object.keys(r.errors ?? {}).sort()).toEqual(['bodyLengthMm', 'bodyWidthMm', 'code', 'name', 'payloadKg', 'serviceTypes', 'sortOrder']);
    expect(vehicleTypeBody({ ...f, payloadKg: '0' }, true).errors?.payloadKg).toBeTruthy();
    expect(vehicleTypeBody({ ...f, payloadKg: '12.5' }, true).errors?.payloadKg).toBeTruthy();
    expect(vehicleTypeBody({ ...f, payloadKg: '80000', bodyLengthMm: '25000' }, true).body).toMatchObject({ payloadKg: 80_000, bodyLengthMm: 25_000 });
  });
});
