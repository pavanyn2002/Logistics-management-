import { ApiError } from '../lib/api';
import { errorKey, mobile, type FormErrors } from './booking';
import { inIndia, type LatLng } from './location';
import type { BookKey } from './strings';
import type { BookingOrder } from './types';

/**
 * The customer changes the drop of a same-city booking (PRD TRP-15, task L10): the app shows the new price first and
 * changes nothing until the customer accepts it. The API checks everything again.
 */

const SAME_CITY = ['CITY_ON_DEMAND', 'CITY_SCHEDULED'];
const ORDER_LIVE = ['OPEN', 'ASSIGNED', 'IN_PROGRESS'];
/** Until the vehicle reaches the old drop. */
const TRIP_CHANGEABLE = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'];

/** A booking paid online keeps its drop (the server refuses with PREPAID_DROP_LOCKED): the price was paid in full. */
export const mayChangeDrop = (o: Pick<BookingOrder, 'serviceType' | 'status' | 'trip'> & { paymentMode?: string }): boolean =>
  o.paymentMode !== 'ONLINE' && SAME_CITY.includes(o.serviceType) && ORDER_LIVE.includes(o.status) && (!o.trip || TRIP_CHANGEABLE.includes(o.trip.status));

export interface DropChangeForm {
  dropName: string;
  dropAddress: string;
  dropPincode: string;
  point: LatLng | null;
  consigneePhone: string;
}

export interface DropChangeBody {
  dropName: string;
  dropAddress: string;
  dropPincode?: string;
  dropLat?: number;
  dropLng?: number;
  consigneePhone?: string;
}

export interface DropChangeView {
  id: string;
  status: 'PROPOSED' | 'ACCEPTED' | 'SUPERSEDED';
  drop: { dropName: string; dropAddress: string };
  oldPricePaise: number;
  newPricePaise: number;
  differencePaise: number;
  distanceKm: number | null;
  expiresAt: string;
  acceptedAt: string | null;
}

const between = (raw: string, min: number, max: number): boolean => raw.trim().length >= min && raw.trim().length <= max;

/** A booking priced from map points needs the new drop's point too: the fare and the arrival check use it. */
export function dropChangeBody(f: DropChangeForm, needsPoint: boolean): { body: DropChangeBody; errors: null } | { body: null; errors: FormErrors<DropChangeForm> } {
  const errors: FormErrors<DropChangeForm> = {};
  if (!between(f.dropName, 2, 160)) errors.dropName = 'errName';
  if (!between(f.dropAddress, 2, 300)) errors.dropAddress = 'errAddress';
  if (f.dropPincode.trim() && !/^[1-9]\d{5}$/.test(f.dropPincode.trim())) errors.dropPincode = 'errPincode';
  if (f.point ? !inIndia(f.point) : needsPoint) errors.point = 'errDrop';
  const phone = f.consigneePhone.trim() ? mobile(f.consigneePhone) : null;
  if (f.consigneePhone.trim() && !phone) errors.consigneePhone = 'errPhone';
  if (Object.keys(errors).length) return { body: null, errors };
  return {
    body: {
      dropName: f.dropName.trim(),
      dropAddress: f.dropAddress.trim(),
      ...(f.dropPincode.trim() ? { dropPincode: f.dropPincode.trim() } : {}),
      ...(f.point ? { dropLat: f.point.lat, dropLng: f.point.lng } : {}),
      ...(phone ? { consigneePhone: phone } : {}),
    },
    errors: null,
  };
}

/** What the price change means for the customer. */
export function priceChangeKey(differencePaise: number): 'dropPriceMore' | 'dropPriceLess' | 'dropPriceSame' {
  return differencePaise > 0 ? 'dropPriceMore' : differencePaise < 0 ? 'dropPriceLess' : 'dropPriceSame';
}

/** Refusals of a drop change, in the customer's language; others fall back to the booking app's list. */
const DROP_ERRORS: Record<string, BookKey> = {
  SAME_CITY_ONLY: 'err_SAME_CITY_ONLY',
  DROP_LOCKED: 'err_DROP_LOCKED',
  CARRIER_TRIP: 'err_CARRIER_TRIP',
  CASH_COLLECTED: 'err_CASH_COLLECTED',
  OTHER_CITY: 'err_OTHER_CITY',
  DROP_LOCATION_REQUIRED: 'err_DROP_LOCATION_REQUIRED',
  BAD_LOCATION: 'err_DROP_LOCATION_REQUIRED',
  DROP_CHANGE_EXPIRED: 'err_DROP_CHANGE_EXPIRED',
  DROP_CHANGE_CLOSED: 'err_DROP_CHANGE_STALE',
  DROP_CHANGE_STALE: 'err_DROP_CHANGE_STALE',
};

export function dropErrorKey(err: unknown): BookKey | null {
  if (err instanceof ApiError && err.status !== 0 && DROP_ERRORS[err.code]) return DROP_ERRORS[err.code];
  return errorKey(err);
}
