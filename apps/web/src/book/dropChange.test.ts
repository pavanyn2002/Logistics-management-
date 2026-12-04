import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { dropChangeBody, dropErrorKey, mayChangeDrop, priceChangeKey, type DropChangeForm } from './dropChange';
import type { BookingTrip } from './types';

const trip = (status: BookingTrip['status']): BookingTrip => ({ tripNo: 'T-1', status, vehicleRegNo: null, driverName: null, trackingUrl: null, pickupCode: null });

describe('mayChangeDrop', () => {
  it('offers the change on a same-city booking until the vehicle reaches the drop', () => {
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'OPEN', trip: null })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_SCHEDULED', status: 'ASSIGNED', trip: trip('ASSIGNED') })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'IN_PROGRESS', trip: trip('IN_TRANSIT') })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'IN_PROGRESS', trip: trip('AT_DROP') })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'INTERCITY_FTL', status: 'OPEN', trip: null })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'OPEN', trip: null, paymentMode: 'ONLINE' })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'OPEN', trip: null, paymentMode: 'CASH' })).toBe(true);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'DELIVERED', trip: null })).toBe(false);
    expect(mayChangeDrop({ serviceType: 'CITY_ON_DEMAND', status: 'CANCELLED', trip: null })).toBe(false);
  });
});

describe('dropChangeBody', () => {
  const f: DropChangeForm = { dropName: ' Ravi ', dropAddress: ' 4, Sampige Road ', dropPincode: '', point: { lat: 13.0035, lng: 77.5709 }, consigneePhone: '' };

  it('sends the trimmed drop with its point, and the PIN code and mobile only when given', () => {
    expect(dropChangeBody(f, true)).toEqual({ body: { dropName: 'Ravi', dropAddress: '4, Sampige Road', dropLat: 13.0035, dropLng: 77.5709 }, errors: null });
    expect(dropChangeBody({ ...f, dropPincode: ' 560003 ', consigneePhone: '+91 98450 12345' }, true).body).toMatchObject({ dropPincode: '560003', consigneePhone: '9845012345' });
    expect(dropChangeBody({ ...f, point: null }, false).body).toEqual({ dropName: 'Ravi', dropAddress: '4, Sampige Road' });
  });

  it('needs the new point when the booking was priced from map points, and a point inside India', () => {
    expect(dropChangeBody({ ...f, point: null }, true).errors?.point).toBe('errDrop');
    expect(dropChangeBody({ ...f, point: { lat: 51.5, lng: -0.12 } }, false).errors?.point).toBe('errDrop');
  });

  it('refuses a short name or address, a bad PIN code and a bad mobile', () => {
    const r = dropChangeBody({ ...f, dropName: 'R', dropAddress: ' ', dropPincode: '056000', consigneePhone: '12345' }, true);
    expect(r.errors).toEqual({ dropName: 'errName', dropAddress: 'errAddress', dropPincode: 'errPincode', consigneePhone: 'errPhone' });
    expect(dropChangeBody({ ...f, dropName: 'x'.repeat(161) }, true).errors?.dropName).toBe('errName');
    expect(dropChangeBody({ ...f, dropName: 'x'.repeat(160), dropAddress: 'y'.repeat(300) }, true).body).not.toBeNull();
  });
});

describe('priceChangeKey', () => {
  it('says whether the customer pays more, less or the same', () => {
    expect(priceChangeKey(5000)).toBe('dropPriceMore');
    expect(priceChangeKey(-1)).toBe('dropPriceLess');
    expect(priceChangeKey(0)).toBe('dropPriceSame');
  });
});

describe('dropErrorKey', () => {
  it('explains drop-change refusals, and falls back to the booking app list', () => {
    expect(dropErrorKey(new ApiError(409, 'DROP_LOCKED', 'x'))).toBe('err_DROP_LOCKED');
    expect(dropErrorKey(new ApiError(422, 'SAME_CITY_ONLY', 'x'))).toBe('err_SAME_CITY_ONLY');
    expect(dropErrorKey(new ApiError(409, 'DROP_CHANGE_CLOSED', 'x'))).toBe('err_DROP_CHANGE_STALE');
    expect(dropErrorKey(new ApiError(422, 'NOT_SERVICEABLE', 'x'))).toBe('err_NOT_SERVICEABLE');
    expect(dropErrorKey(new ApiError(0, 'DROP_LOCKED', 'x'))).toBe('err_NETWORK');
    expect(dropErrorKey(new ApiError(500, 'BOOM', 'x'))).toBeNull();
    expect(dropErrorKey(new Error('x'))).toBeNull();
  });
});
