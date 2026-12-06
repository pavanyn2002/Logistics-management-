import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import {
  type DetailsForm,
  type QuoteForm,
  cancelAction,
  canCall,
  canMessage,
  contactLine,
  detail,
  errorKey,
  isFinished,
  localToIso,
  mayCancel,
  mobile,
  orderBody,
  priceRows,
  progress,
  quoteBody,
  safeColor,
  safeTrackingUrl,
} from './booking';
import type { BookingOrder } from './types';

const A = { lat: 12.975, lng: 77.6063 };
const B = { lat: 12.9698, lng: 77.75 };
const NOW = new Date('2026-12-04T06:00:00Z').getTime();
const form = (over: Partial<QuoteForm> = {}): QuoteForm => ({
  pickup: A, drop: B, pickupPincode: '', dropPincode: '', weightKg: '400', vehicleType: '', helpers: '', when: 'NOW', at: '', declaredValue: '', carrierRisk: false, ...over,
});

describe('the quote request', () => {
  it('asks for an on-demand trip now, with nothing optional sent', () => {
    expect(quoteBody(form(), NOW)).toEqual({
      body: { serviceType: 'CITY_ON_DEMAND', pickupLat: A.lat, pickupLng: A.lng, dropLat: B.lat, dropLng: B.lng, weightKg: 400, helpers: 0 },
      errors: null,
    });
  });

  it('books a later time as a scheduled trip, and sends the optional fields given', () => {
    const r = quoteBody(form({ when: 'LATER', at: '2026-12-05T10:30', vehicleType: 'TATA_ACE', helpers: '2', pickupPincode: '560001', dropPincode: '560066', declaredValue: '1,50,000', carrierRisk: true }), NOW);
    expect(r.errors).toBeNull();
    expect(r.body).toMatchObject({
      serviceType: 'CITY_SCHEDULED', vehicleType: 'TATA_ACE', helpers: 2, pickupPincode: '560001', dropPincode: '560066', declaredValueRupees: 150000, carrierRisk: true,
      // 10:30 India time, whatever the machine's own time zone (a UTC gate machine caught the old local-time expectation).
      pickupAt: '2026-12-05T05:00:00.000Z',
    });
  });

  it('refuses what the server would refuse', () => {
    expect(quoteBody(form({ pickup: null, drop: null }), NOW).errors).toEqual({ pickup: 'errPickup', drop: 'errDrop' });
    expect(quoteBody(form({ drop: { lat: A.lat + 0.0001, lng: A.lng } }), NOW).errors).toEqual({ drop: 'errSamePlace' });
    expect(quoteBody(form({ weightKg: '0' }), NOW).errors).toEqual({ weightKg: 'errWeight' });
    expect(quoteBody(form({ weightKg: '80001' }), NOW).errors).toEqual({ weightKg: 'errWeight' });
    expect(quoteBody(form({ weightKg: '12.5' }), NOW).errors).toEqual({ weightKg: 'errWeight' });
    expect(quoteBody(form({ weightKg: '80000' }), NOW).errors).toBeNull();
    // How many helpers may be booked is a setting the server checks (L46); the form only stops nonsense.
    expect(quoteBody(form({ helpers: '21' }), NOW).errors).toEqual({ helpers: 'errHelpers' });
    expect(quoteBody(form({ helpers: '8' }), NOW).errors).toBeNull();
    expect(quoteBody(form({ pickupPincode: '06000' }), NOW).errors).toEqual({ pickupPincode: 'errPincode' });
    expect(quoteBody(form({ dropPincode: '012345' }), NOW).errors).toEqual({ dropPincode: 'errPincode' });
    expect(quoteBody(form({ declaredValue: '20000001' }), NOW).errors).toEqual({ declaredValue: 'errDeclared' });
    expect(quoteBody(form({ declaredValue: '20000000' }), NOW).errors).toBeNull();
    expect(quoteBody(form({ carrierRisk: true }), NOW).errors).toEqual({ declaredValue: 'errDeclaredForRisk' });
  });

  it('needs a later time that is real and still to come', () => {
    expect(quoteBody(form({ when: 'LATER', at: '' }), NOW).errors).toEqual({ at: 'errWhen' });
    expect(quoteBody(form({ when: 'LATER', at: '2026-12-01T10:00' }), NOW).errors).toEqual({ at: 'errWhenPast' });
    // India time whatever the device's zone: 10:30 IST is 05:00 UTC.
    expect(localToIso('2026-12-05T10:30')).toBe('2026-12-05T05:00:00.000Z');
    expect(localToIso('2026-12-05T00:15')).toBe('2026-12-04T18:45:00.000Z');
    expect(localToIso('2026-06-31T10:30')).toBeNull();
    expect(localToIso('2026-12-05T24:30')).toBeNull();
    expect(localToIso('2026-13-45T10:30')).toBeNull();
    expect(localToIso('tomorrow')).toBeNull();
  });

  it('reads the pickup time as India time on a phone set to another zone', () => {
    vi.stubEnv('TZ', 'America/New_York');
    try {
      // The zone did change for this test: 10:30 local in New York is 15:30 UTC.
      expect(new Date(2026, 11, 5, 10, 30).toISOString()).toBe('2026-12-05T15:30:00.000Z');
      expect(localToIso('2026-12-05T10:30')).toBe('2026-12-05T05:00:00.000Z');
      expect(localToIso('2026-12-05T00:15')).toBe('2026-12-04T18:45:00.000Z');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

const details = (over: Partial<DetailsForm> = {}): DetailsForm => ({
  pickupName: 'Ravi', pickupAddress: '12, MG Road', dropName: 'Asha', dropAddress: '4, ITPL Road', consigneePhone: '', material: 'Furniture', packages: '', notes: '', goodsAccepted: true, ...over,
});
const QUOTE = { quoteId: 'q1', bookingPricePaise: 65000 };

describe('the booking request', () => {
  it('books on the quote with the price shown and the goods list accepted', () => {
    expect(orderBody(details(), QUOTE, { goodsVersion: 'v3' })).toEqual({
      body: { quoteId: 'q1', pickupName: 'Ravi', pickupAddress: '12, MG Road', dropName: 'Asha', dropAddress: '4, ITPL Road', material: 'Furniture', goodsAccepted: 'v3', expectedPricePaise: 65000 },
      errors: null,
    });
  });

  it('sends the optional details, the value and a confirmed second vehicle', () => {
    const r = orderBody(details({ consigneePhone: '+91 98450 12345', packages: '3', notes: ' Ring twice ' }), QUOTE, { goodsVersion: 'v3', declaredValueRupees: 50000, carrierRisk: true, confirmDuplicate: true });
    expect(r.body).toMatchObject({ consigneePhone: '9845012345', packages: 3, notes: 'Ring twice', declaredValueRupees: 50000, carrierRisk: true, confirmDuplicate: true });
  });

  it('asks to pay online only when chosen; cash is the default and is not sent', () => {
    expect(orderBody(details(), QUOTE, { goodsVersion: 'v3', payOnline: true }).body).toMatchObject({ paymentMode: 'ONLINE' });
    expect(orderBody(details(), QUOTE, { goodsVersion: 'v3', payOnline: false }).body).not.toHaveProperty('paymentMode');
  });

  it('has the receiver pay at the drop only with their mobile number, and never online as well', () => {
    expect(orderBody(details({ consigneePhone: '98450 12345' }), QUOTE, { goodsVersion: 'v3', receiverPays: true }).body).toMatchObject({ receiverPays: true, consigneePhone: '9845012345' });
    expect(orderBody(details({ consigneePhone: '' }), QUOTE, { goodsVersion: 'v3', receiverPays: true }).errors).toEqual({ consigneePhone: 'errReceiverPhone' });
    expect(orderBody(details({ consigneePhone: '12345' }), QUOTE, { goodsVersion: 'v3', receiverPays: true }).errors).toEqual({ consigneePhone: 'errPhone' });
    const both = orderBody(details({ consigneePhone: '9845012345' }), QUOTE, { goodsVersion: 'v3', receiverPays: true, payOnline: true }).body;
    expect(both).toMatchObject({ receiverPays: true });
    expect(both).not.toHaveProperty('paymentMode');
    expect(orderBody(details(), QUOTE, { goodsVersion: 'v3' }).body).not.toHaveProperty('receiverPays');
  });

  it('refuses missing details and an unaccepted goods list', () => {
    const r = orderBody(details({ pickupName: 'R', dropAddress: '', consigneePhone: '12345', material: '', packages: '0', notes: 'x'.repeat(501), goodsAccepted: false }), QUOTE, { goodsVersion: 'v3' });
    expect(r.errors).toEqual({ pickupName: 'errName', dropAddress: 'errAddress', consigneePhone: 'errPhone', material: 'errMaterial', packages: 'errPackages', notes: 'errNotes', goodsAccepted: 'errGoods' });
    expect(orderBody(details({ pickupAddress: 'x'.repeat(301) }), QUOTE, { goodsVersion: 'v3' }).errors).toEqual({ pickupAddress: 'errAddress' });
  });

  it('reads Indian mobile numbers', () => {
    expect(mobile('9845012345')).toBe('9845012345');
    expect(mobile('09845012345')).toBe('9845012345');
    expect(mobile('+91-98450-12345')).toBe('9845012345');
    expect(mobile('919845012345')).toBe('9845012345');
    expect(mobile('5845012345')).toBeNull();
    expect(mobile('98450')).toBeNull();
  });
});

describe('refusals', () => {
  it('names the ones the app explains, and leaves the rest to the server message', () => {
    expect(errorKey(new ApiError(422, 'NOT_SERVICEABLE', 'x'))).toBe('err_NOT_SERVICEABLE');
    expect(errorKey(new ApiError(422, 'SAME_CITY_ONLY', 'x'))).toBe('err_NOT_SERVICEABLE');
    expect(errorKey(new ApiError(0, 'ANYTHING', 'x'))).toBe('err_NETWORK');
    expect(errorKey(new ApiError(409, 'SOMETHING_NEW', 'x'))).toBeNull();
    expect(errorKey(new Error('x'))).toBeNull();
    const dup = new ApiError(409, 'POSSIBLE_DUPLICATE', 'x', { orderId: 'o1', orderNo: 'BK/1' });
    expect(detail<string>(dup, 'orderNo')).toBe('BK/1');
    expect(detail<string>(dup, 'missing')).toBeUndefined();
    expect(detail<string>(new ApiError(409, 'X', 'x'), 'orderNo')).toBeUndefined();
  });
});

const order = (over: Partial<BookingOrder> = {}): BookingOrder => ({
  id: 'o1', orderNo: 'BK/1', status: 'OPEN', channel: 'BOOKING', serviceType: 'CITY_ON_DEMAND', vehicleType: 'TATA_ACE', paymentMode: 'CASH', fareAtDrop: false, paymentStatus: 'NOT_DUE', payBy: null, pricePaise: 65000, fareLines: [], helpers: 0,
  pickupName: 'Ravi', pickupAddress: 'MG Road', pickupPincode: null, dropName: 'Asha', dropAddress: 'ITPL', dropPincode: null, consigneePhone: null, material: 'Furniture', weightKg: 400,
  packages: null, notes: null, reportingAt: null, createdAt: '2026-12-04T06:00:00Z', declaredValueRupees: null, carrierRisk: false, liabilityCapPaise: null, trip: null, ...over,
});
const trip = (status: NonNullable<BookingOrder['trip']>['status']) => ({ tripNo: 'TRP/1', status, vehicleRegNo: 'KA01AB1234', driverName: 'Mahesh', trackingUrl: null, pickupCode: null });

describe("a booking's progress", () => {
  it('follows the trip from booking to delivery', () => {
    expect(progress(order())).toMatchObject({ reached: 0, ended: null });
    expect(progress(order({ status: 'ASSIGNED', trip: trip('ASSIGNED') })).reached).toBe(1);
    expect(progress(order({ status: 'IN_PROGRESS', trip: trip('AT_PICKUP') })).reached).toBe(2);
    expect(progress(order({ status: 'IN_PROGRESS', trip: trip('IN_TRANSIT') })).reached).toBe(3);
    expect(progress(order({ status: 'IN_PROGRESS', trip: trip('HELD') })).reached).toBe(3);
    expect(progress(order({ status: 'IN_PROGRESS', trip: trip('UNLOADED') })).reached).toBe(4);
    expect(progress(order({ status: 'DELIVERED', trip: trip('POD_VERIFIED') }))).toMatchObject({ reached: 4, ended: null });
  });

  it('ends where a returned or cancelled booking stopped', () => {
    const back = progress(order({ status: 'RETURNED', trip: trip('RETURNED') }));
    expect(back).toMatchObject({ reached: 3, ended: 'RETURNED' });
    expect(back.steps).not.toContain('DELIVERED');
    // A returned trip already settled still reads as returned, never delivered.
    expect(progress(order({ status: 'IN_PROGRESS', trip: trip('RETURNED') })).ended).toBe('RETURNED');
    expect(progress(order({ status: 'CANCELLED', trip: trip('CANCELLED') }))).toMatchObject({ reached: 0, ended: 'CANCELLED' });
    expect(progress(order({ status: 'CANCELLED' })).ended).toBe('CANCELLED');
  });

  it('opens messages and calls only while the trip is live', () => {
    expect(canMessage(order())).toBe(false);
    expect(canMessage(order({ trip: trip('ASSIGNED') }))).toBe(true);
    expect(canMessage(order({ trip: trip('UNLOADED') }))).toBe(false);
    expect(canMessage(order({ trip: trip('CANCELLED') }))).toBe(false);
    expect(canCall(order({ trip: trip('UNLOADED') }))).toBe(true);
    expect(canCall(order({ trip: trip('POD_VERIFIED') }))).toBe(false);
    expect(canCall(order())).toBe(false);
  });

  it('lets the customer cancel only an app booking not yet on its way', () => {
    expect(mayCancel(order())).toBe(true);
    expect(mayCancel(order({ status: 'ASSIGNED' }))).toBe(true);
    expect(mayCancel(order({ status: 'IN_PROGRESS' }))).toBe(false);
    expect(mayCancel(order({ channel: 'CONSOLE' }))).toBe(false);
    expect(isFinished(order({ status: 'DELIVERED' }))).toBe(true);
    expect(isFinished(order({ status: 'ASSIGNED' }))).toBe(false);
  });
});

describe('cancelling', () => {
  it('cancels free, asks to confirm a fee, or sends the customer to customer care', () => {
    expect(cancelAction({ cancellable: true, stage: 'FREE', feePaise: 0 })).toEqual({ kind: 'FREE' });
    expect(cancelAction({ cancellable: true, stage: 'ASSIGNED', feePaise: 5000 })).toEqual({ kind: 'FEE', feePaise: 5000 });
    expect(cancelAction({ cancellable: true, stage: 'ARRIVED', feePaise: 10000 })).toEqual({ kind: 'FEE', feePaise: 10000 });
    expect(cancelAction({ cancellable: false, stage: 'LOCKED', feePaise: 0 })).toEqual({ kind: 'CALL' });
    expect(cancelAction({ cancellable: true, stage: 'CARRIER', feePaise: 0 })).toEqual({ kind: 'CALL' });
  });
});

describe('what the page trusts', () => {
  it('shows only tracking pages over https, or this site in development', () => {
    expect(safeTrackingUrl('https://go.ravi.example/track/abc', 'https://go.ravi.example')).toBe('https://go.ravi.example/track/abc');
    expect(safeTrackingUrl('https://other.example/track/abc', 'https://go.ravi.example')).toBe('https://other.example/track/abc');
    expect(safeTrackingUrl('http://localhost:5173/track/abc', 'http://localhost:5173')).toBe('http://localhost:5173/track/abc');
    expect(safeTrackingUrl('http://evil.example/track/abc', 'https://go.ravi.example')).toBeNull();
    expect(safeTrackingUrl('https://go.ravi.example/admin', 'https://go.ravi.example')).toBeNull();
    expect(safeTrackingUrl('javascript:alert(1)//track/', 'https://go.ravi.example')).toBeNull();
    expect(safeTrackingUrl(null, 'https://go.ravi.example')).toBeNull();
    expect(safeTrackingUrl('not a url', 'https://go.ravi.example')).toBeNull();
  });

  it('takes only a plain hex colour', () => {
    expect(safeColor('#7A1F5C', '#0b62c4')).toBe('#7A1F5C');
    expect(safeColor('red; background:url(x)', '#0b62c4')).toBe('#0b62c4');
    expect(safeColor(null, '#0b62c4')).toBe('#0b62c4');
  });
});

describe('the price before booking', () => {
  const quote = {
    lines: [
      { code: 'BASE', label: 'Base fare', amountPaise: 250_00 },
      { code: 'DISTANCE', label: 'Distance', amountPaise: 150_00 },
    ],
    liability: { capPaise: 50_000_00, riskChargePaise: 75_00, standardCapPaise: 4_000_00 },
    earlierCancellationsPaise: 50_00,
    taxPaise: 26_25,
  };
  const total = (q: Parameters<typeof priceRows>[0]) => priceRows(q).reduce((a, r) => a + r.amountPaise, 0);

  it("shows carrier's risk, earlier cancellations and GST as rows, so the rows add up to the total", () => {
    const rows = priceRows(quote);
    expect(rows.map((r) => r.id)).toEqual(['BASE-0', 'DISTANCE-1', 'carrier-risk', 'earlier', 'gst']);
    expect(rows[2].label).toEqual({ key: 'carrierRiskLine' });
    expect(rows[3].label).toEqual({ key: 'earlierCancellations' });
    // bookingPricePaise 525_00 (fare 400 + risk 75 + fee 50) plus GST = totalPayablePaise.
    expect(total(quote)).toBe(525_00 + 26_25);
  });

  it('shows a credit as a negative row, and leaves out rows that are zero', () => {
    const rows = priceRows({ ...quote, liability: { ...quote.liability, riskChargePaise: 0 }, earlierCancellationsPaise: -100_00, taxPaise: 0 });
    expect(rows.map((r) => r.id)).toEqual(['BASE-0', 'DISTANCE-1', 'earlier']);
    expect(rows[2].amountPaise).toBe(-100_00);
    expect(total({ ...quote, earlierCancellationsPaise: 0, liability: { ...quote.liability, riskChargePaise: 0 }, taxPaise: 0 })).toBe(400_00);
  });
});

describe('contact lines', () => {
  it('leaves out a missing phone or email instead of printing null', () => {
    expect(contactLine({ name: 'Asha', phone: null, email: 'asha@example.in' })).toBe('Asha, asha@example.in');
    expect(contactLine({ name: 'Asha', phone: '9800000000', email: null })).toBe('Asha, 9800000000');
    expect(contactLine({ name: 'Asha', phone: '9800000000', email: 'a@b.in' })).toBe('Asha, 9800000000, a@b.in');
  });
});
