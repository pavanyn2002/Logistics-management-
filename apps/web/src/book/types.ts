/** What the booking API answers (`docs/BOOKING_API.md`). Money is in paise. */
import type { TripStatus } from '../lib/types';

export type BookingServiceType = 'CITY_ON_DEMAND' | 'CITY_SCHEDULED';
export type OrderStatus = 'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'DELIVERED' | 'RETURNED' | 'CANCELLED';

export interface Branding {
  name: string;
  primaryColor: string;
  logoPath: string | null;
  carePhone: string;
  careEmail: string;
  bookingEnabled: boolean;
}

export interface BookingMe {
  id: string;
  name: string;
  phone: string;
  language: string | null;
  account: { id: string; name: string; kind: string; status: string; balancePaise: number };
}

export interface BookingVehicleType {
  code: string;
  name: string;
  payloadKg: number;
  bodyLengthMm: number | null;
  bodyWidthMm: number | null;
  bodyHeightMm: number | null;
  photoPath: string | null;
}

export interface FareLine {
  code: string;
  label: string;
  amountPaise: number;
}

export type PaymentMode = 'CASH' | 'ONLINE';

export type Checkout = { kind: 'REDIRECT'; url: string } | { kind: 'SCRIPT'; [key: string]: unknown };

/** One attempt to pay a booking online, as the customer sees it. */
export interface BookingPayment {
  id: string;
  status: 'CREATED' | 'PAID' | 'FAILED' | 'EXPIRED';
  amountPaise: number;
  method: string | null;
  paidAt: string | null;
  checkout: Checkout | null;
  refunds: { amountPaise: number; status: 'PENDING' | 'PROCESSED' | 'FAILED'; createdAt: string; processedAt: string | null }[];
}

export interface BookingQuote {
  quoteId: string;
  expiresAt: string;
  vehicleType: string;
  vehicleName: string;
  pricePaise: number;
  bookingPricePaise: number;
  earlierCancellationsPaise: number;
  lines: FareLine[];
  estimated: boolean;
  distanceKm: number | null;
  durationMin: number | null;
  city: string;
  taxPaise: number;
  totalPayablePaise: number;
  paymentMode: 'CASH';
  /** How this booking may be paid: online only when the install has a payment gateway switched on (L16). */
  paymentModes: PaymentMode[];
  liability: { capPaise: number; riskChargePaise: number; standardCapPaise: number };
}

export interface BookingTerms {
  business: {
    name: string;
    legalName: string;
    address: string;
    gstin: string | null;
    customerCare: { phone: string | null; email: string | null };
    grievanceOfficer: { name: string; phone: string | null; email: string | null } | null;
  };
  cancellation: { freeUntil: string; graceMinutes: number; afterAssignedPaise: number; afterArrivedPaise: number; operatorCancelCredit: boolean };
  liability: { freightMultiple: number; carrierRiskOffered: boolean; carrierRiskRateBps: number };
  restrictedGoods: { version: string; items: { code: string; name: string }[]; extraWords: string[] };
}

export interface BookingTrip {
  tripNo: string;
  status: TripStatus;
  vehicleRegNo: string | null;
  driverName: string | null;
  trackingUrl: string | null;
  pickupCode: string | null;
}

export interface BookingOrder {
  id: string;
  orderNo: string;
  status: OrderStatus;
  channel: string;
  serviceType: string;
  vehicleType: string | null;
  paymentMode: PaymentMode;
  /** The receiver pays the fare to the driver at the drop. */
  fareAtDrop: boolean;
  /** ONLINE bookings: AWAITING until paid, and cancelled when `payBy` passes unpaid. */
  paymentStatus: 'NOT_DUE' | 'AWAITING' | 'PAID';
  payBy: string | null;
  pricePaise: number;
  fareLines: FareLine[] | null;
  helpers: number;
  pickupName: string;
  pickupAddress: string;
  pickupPincode: string | null;
  dropName: string;
  dropAddress: string;
  dropPincode: string | null;
  /** Set when the booking was priced from map points; a new drop then needs its point too. */
  dropLat?: number | null;
  dropLng?: number | null;
  consigneePhone: string | null;
  material: string;
  weightKg: number;
  packages: number | null;
  notes: string | null;
  reportingAt: string | null;
  createdAt: string;
  declaredValueRupees: number | null;
  carrierRisk: boolean;
  liabilityCapPaise: number | null;
  cancellationFeePaise?: number | null;
  trip: BookingTrip | null;
}

export type CancelStage = 'FREE' | 'ASSIGNED' | 'ARRIVED' | 'LOCKED' | 'CARRIER';

export interface Cancellation {
  cancellable: boolean;
  stage: CancelStage;
  feePaise: number;
}

export interface BookingReceipt {
  kind: 'INVOICE' | 'PROVISIONAL';
  issuer: { name: string; gstin: string; address: string };
  orderNo: string;
  tripNo: string | null;
  invoiceNo?: string;
  issuedAt?: string;
  freightPaise: number;
  chargesPaise: number;
  taxablePaise: number;
  taxMode: string;
  gstRateBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  paidInCashPaise: number;
  paidAt: string | null;
}

export interface BookingCharge {
  id: string;
  kind: string;
  amountPaise: number;
  note: string | null;
  hasReceipt: boolean;
  at: string;
}

export interface Ticket {
  id: string;
  ticketNo: string;
  category: string;
  subject: string | null;
  status: string;
  order: { id: string; orderNo: string } | null;
  ackDueAt: string;
  resolveDueAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolution: string | null;
  closedAt: string | null;
  overdue: 'ACK' | 'RESOLVE' | null;
  claim: { status: string; claimedPaise: number; capPaise: number | null; approvedPaise: number | null; decisionNote: string | null } | null;
  messages: { side: string; body: string; fileIds: string[]; at: string }[];
  grievanceOfficer?: { name: string; phone: string | null; email: string | null } | null;
}
