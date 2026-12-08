/** Shapes returned by the API. Mirrors apps/api/prisma/schema.prisma and the controller responses. */

import type { BookedSlot } from './slots';

export type Role = 'ADMIN' | 'OPS' | 'FINANCE' | 'COMPLIANCE' | 'SUPPLY' | 'DRIVER' | 'SUPPLIER' | 'CUSTOMER';
export const STAFF_ROLES: Role[] = ['ADMIN', 'OPS', 'FINANCE', 'COMPLIANCE', 'SUPPLY'];

export interface User {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  role: Role;
  partyId: string | null;
  /** The login's own language; null: its account's, else the install's default (task L20). */
  language?: string | null;
}

export interface StaffUser extends User {
  active: boolean;
  createdAt: string;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export type PartyKind = 'PERSON' | 'ORG';
export type PartyRole = 'CUSTOMER' | 'AGENCY' | 'OWNER' | 'DRIVER';
export type RecordStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED';
export type GstMode = 'RCM' | 'FORWARD';
export type TdsCategory = 'INDIVIDUAL_HUF' | 'OTHER';

export interface Party {
  id: string;
  kind: PartyKind;
  roles: PartyRole[];
  name: string;
  phone: string | null;
  email: string | null;
  addressLine: string | null;
  city: string | null;
  stateCode: string | null;
  pan: string | null;
  gstin: string | null;
  gstMode: GstMode;
  tdsCategory: TdsCategory;
  tdsExempt: boolean;
  tdsDeclarationValidUntil: string | null;
  udyamNumber: string | null;
  bankAccountLast4: string | null;
  bankIfsc: string | null;
  upiId: string | null;
  bankVerified: boolean;
  aadhaarLast4: string | null;
  /** The e-Shram Universal Account Number (PRD GIG-1). */
  eshramUan?: string | null;
  /** The ID the State gives a platform worker. */
  stateWorkerId?: string | null;
  /** null: the install's default language. */
  preferredLanguage: string | null;
  status: RecordStatus;
  parentId: string | null;
  /** PRD FLT-1: a gig driver, or employed by the client (no employerId) or by a merchant. */
  employment?: 'GIG' | 'EMPLOYED';
  employerId?: string | null;
  homeHubId?: string | null;
  /** PRD FLT-3: the client's own store, whose deliveries raise no transport invoice. */
  ownStore?: boolean;
  /** Task L44: whether its unpaid delivery invoices come off its COD statements. */
  codNetting?: 'DEFAULT' | 'ON' | 'OFF';
  createdAt: string;
}

export interface Consent {
  id: string;
  partyId: string;
  purpose: string;
  textVersion: string;
  language: string;
  givenAt: string;
  withdrawnAt: string | null;
}

export type DocType =
  | 'RC' | 'FITNESS' | 'PERMIT' | 'INSURANCE' | 'PUC' | 'ROAD_TAX' | 'DRIVING_LICENCE'
  | 'PAN' | 'AADHAAR' | 'GST_CERTIFICATE' | 'AGREEMENT' | 'TDS_DECLARATION' | 'OTHER';
export type DocStatus = 'UNVERIFIED' | 'VERIFIED' | 'REJECTED';

export interface Doc {
  id: string;
  partyId: string | null;
  vehicleId: string | null;
  type: DocType;
  number: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  status: DocStatus;
  meta: Record<string, unknown> | null;
  fileId: string | null;
  verifiedAt: string | null;
  rejectedReason: string | null;
  createdAt: string;
}

export interface ExpiringDoc extends Doc {
  party: { id: string; name: string; phone: string | null } | null;
  vehicle: { id: string; regNo: string } | null;
}

export interface PartyDetail extends Party {
  documents: Doc[];
  consents: Consent[];
}

export interface VehicleType {
  code: string;
  name: string;
  payloadKg: number;
  bodyLengthMm: number | null;
  bodyWidthMm: number | null;
  bodyHeightMm: number | null;
  /** Gross vehicle weight, laden, for city entry rules (PRD CTY-1); null where not entered. */
  gvwKg: number | null;
  photoFileId: string | null;
  serviceTypes: ('INTERCITY_FTL' | 'CITY_ON_DEMAND' | 'CITY_SCHEDULED')[];
  active: boolean;
  sortOrder: number;
}

export interface Vehicle {
  id: string;
  regNo: string;
  ownerId: string;
  vehicleType: string;
  gvwKg: number;
  payloadKg: number;
  fuel: string | null;
  hasGps: boolean;
  gpsAis140: boolean;
  fastagActive: boolean;
  currentCity: string | null;
  status: RecordStatus;
  createdAt: string;
}

export interface VehicleListItem extends Vehicle {
  owner: { id: string; name: string };
}

export interface VehicleDetail extends Vehicle {
  owner: { id: string; name: string; phone: string | null };
  documents: Doc[];
}

export type RateBasis = 'PER_TRIP' | 'PER_TONNE' | 'PER_KM';

export interface LaneRate {
  id: string;
  customerId: string;
  customer?: { id: string; name: string };
  originCity: string;
  destCity: string;
  vehicleType: string;
  basis: RateBasis;
  ratePaise: number;
  validFrom: string;
  validTo: string | null;
}

export type Quote = { found: false } | { found: true; rate: LaneRate; pricePaise: number | null };

export type OrderStatus = 'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'DELIVERED' | 'RETURNED' | 'CANCELLED';

export interface Order {
  id: string;
  orderNo: string;
  /** The customer's hub the order ships from (PRD HUB-4); its pickup was taken from it. */
  hub?: { id: string; code: string; name: string; kind: string } | null;
  /** The delivery slot it is booked in (PRD SLT-3). */
  slot?: BookedSlot | null;
  /** The route the order is a stop of (task L29). */
  route?: { id: string; routeNo: string; date: string } | null;
  /** Where the order came from: the console, the customer app, a marketplace. */
  channel?: string;
  /** INTERCITY_FTL, CITY_ON_DEMAND or CITY_SCHEDULED. */
  serviceType?: string;
  customerId: string;
  pickupName: string;
  pickupAddress: string;
  pickupCity: string;
  pickupState: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  dropLat?: number | null;
  dropLng?: number | null;
  dropName: string;
  dropAddress: string;
  dropCity: string;
  dropState: string;
  consigneePhone: string | null;
  /** What the receiver asked the driver, from the tracking link (L36). */
  receiverNote?: string | null;
  /** A reverse pickup brought to the hub (L36). */
  toHub?: boolean;
  /** The hub the order ships from; null for a door-to-door order. */
  hubId?: string | null;
  attempts?: number;
  material: string;
  weightKg: number;
  packages: number | null;
  /** Litres the goods take; null when not given. */
  volumeL?: number | null;
  /** Hidden from drivers and suppliers. */
  declaredValueRupees?: number;
  isHazmat: boolean;
  isOdc: boolean;
  vehicleType: string;
  reportingAt: string;
  expectedDeliveryAt: string | null;
  distanceKm: number | null;
  /** Hidden from drivers and suppliers. */
  pricePaise?: number;
  /** CREDIT, CASH or ONLINE (L16). */
  paymentMode?: string;
  /** ONLINE orders: AWAITING until paid (not dispatched meanwhile), then PAID. */
  paymentStatus?: 'NOT_DUE' | 'AWAITING' | 'PAID';
  /** The goods' value the driver takes at the drop for the customer (PRD BKG-13); 0 if none. */
  codPaise?: number;
  /** The receiver pays the fare at the drop (PRD BKG-14). */
  fareAtDrop?: boolean;
  /** What the driver took at the drop for the goods, and the statement it was paid on in (staff). */
  codCollection?: {
    amountPaise: number; mode: 'CASH' | 'UPI'; reference: string | null; collectedAt: string; outstandingPaise: number;
    remittance: { id: string; remittanceNo: string; status: 'DRAFT' | 'PAID' | 'CANCELLED' } | null;
  } | null;
  payBy?: string | null;
  status: OrderStatus;
  notes: string | null;
  createdAt: string;
}

export interface OrderListItem extends Order {
  customer: { id: string; name: string };
}

export type OfferStatus = 'SENT' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN' | 'CONFIRMED';

export interface Offer {
  id: string;
  orderId: string;
  supplierId: string;
  pricePaise: number;
  status: OfferStatus;
  vehicleId: string | null;
  driverId: string | null;
  note: string | null;
  respondedAt: string | null;
  createdAt: string;
  supplier?: { id: string; name: string };
  vehicle?: { id: string; regNo: string } | null;
}

export interface OfferListItem extends Offer {
  order: {
    id: string; orderNo: string; pickupCity: string; dropCity: string; material: string;
    weightKg: number; vehicleType: string; reportingAt: string;
  };
}

export interface OrderDetail extends Order {
  customer: { id: string; name: string; gstin: string | null; gstMode: GstMode };
  offers: Offer[];
  trips: { id: string; tripNo: string; status: TripStatus }[];
}

export type RuleSeverity = 'BLOCK' | 'WARN';

export interface CheckResult {
  ruleCode: string;
  passed: boolean;
  severity: RuleSeverity;
  message: string;
}

export interface EligibleVehicle {
  vehicle: Vehicle & { owner: { id: string; name: string; phone: string | null; roles: PartyRole[]; status: RecordStatus } };
  drivers: { id: string; name: string; phone: string | null; parentId: string | null }[];
  issues: CheckResult[];
  dispatchable: boolean;
}

export interface SupplierFleet {
  vehicles: Vehicle[];
  drivers: { id: string; name: string; phone: string | null; status: RecordStatus }[];
}

export type TripStatus =
  | 'ASSIGNED' | 'AT_PICKUP' | 'LOADED' | 'IN_TRANSIT' | 'AT_DROP' | 'UNLOADED'
  | 'HELD' | 'RETURNING' | 'RETURNED'
  | 'POD_SUBMITTED' | 'POD_VERIFIED' | 'SETTLED' | 'CLOSED' | 'CANCELLED' | 'REBOOKED';

export const TRIP_STATUSES: TripStatus[] = [
  'ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED', 'CANCELLED', 'REBOOKED',
];
export const ACTIVE_TRIP_STATUSES: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'HELD', 'RETURNING', 'RETURNED'];
/** Where the driver's position is checked against the site before the step is accepted (L21). */
export const ARRIVAL_STATUSES: TripStatus[] = ['AT_PICKUP', 'AT_DROP', 'RETURNED'];

/** A preset message thread on a live trip (L21). */
export interface TripMessages {
  presets: { code: string; text: string }[];
  items: { id: string; side: 'DRIVER' | 'CUSTOMER' | 'CONSIGNEE'; preset: string; text: string; from: string; at: string; mine: boolean }[];
}

export interface ComplianceOverride {
  byId?: string;
  byName?: string;
  reason?: string;
  at?: string;
  failedRules?: string[];
}

export interface TripBase {
  id: string;
  tripNo: string;
  orderId: string;
  vehicleId: string;
  driverId: string;
  supplierId: string;
  /** Staff only. */
  customerPricePaise?: number;
  /** Staff and the supplier who owns the vehicle. */
  hirePricePaise?: number;
  status: TripStatus;
  plannedStartAt: string;
  plannedEndAt: string;
  lrNumber: string | null;
  lrIssuedAt: string | null;
  /** Staff only. */
  trackingToken?: string;
  trackingExpiresAt: string | null;
  ewayRequired: boolean;
  ewayBillNo: string | null;
  ewayValidUntil: string | null;
  complianceOverride: ComplianceOverride | null;
  lastLat: number | null;
  lastLng: number | null;
  lastLocationAt: string | null;
  createdAt: string;
}

/** Set on a trip run by a third-party carrier (task L9); such a trip has no vehicle or driver of ours. */
export interface TripCarrier {
  courierName: string | null;
  courierVehicle: string | null;
  carrierAccount: { name: string };
}

export interface TripListItem extends TripBase {
  order: { orderNo: string; pickupCity: string; dropCity: string; material: string; weightKg: number; customer: { name: string } };
  vehicle: { regNo: string } | null;
  driver: { name: string; phone: string | null } | null;
  supplier: { name: string };
  carrierBooking: TripCarrier | null;
}

export interface TripEvent {
  id: string;
  type: string;
  fromStatus: TripStatus | null;
  toStatus: TripStatus | null;
  lat: number | null;
  lng: number | null;
  note: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface Pod {
  tripId: string;
  receiverName: string;
  otpVerified: boolean;
  remarks: string | null;
  shortageNote: string | null;
  fileIds: string[];
  submittedAt: string;
  verifiedAt: string | null;
  rejectedNote: string | null;
}

export type PaymentMode = 'CASH' | 'BANK' | 'UPI' | 'FUEL' | 'FASTAG';
export type ChargeSide = 'SUPPLIER' | 'CUSTOMER';
export type ChargeEffect = 'ADD' | 'DEDUCT';

export interface Advance {
  id: string;
  amountPaise: number;
  mode: PaymentMode;
  reference: string | null;
  paidAt: string;
}

export interface TripCharge {
  id: string;
  side: ChargeSide;
  effect: ChargeEffect;
  kind: string;
  amountPaise: number;
  note: string | null;
  createdAt: string;
}

export type SettlementStatus = 'DRAFT' | 'APPROVED' | 'PAID';

export interface Settlement {
  id: string;
  tripId: string;
  supplierId: string;
  hirePaise: number;
  additionsPaise: number;
  deductionsPaise: number;
  advancesPaise: number;
  tdsRateBps: number;
  tdsPaise: number;
  netPayablePaise: number;
  status: SettlementStatus;
  createdById: string;
  approvedAt: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  createdAt: string;
}

export interface SettlementListItem extends Settlement {
  trip: { tripNo: string; lrNumber: string | null };
  supplier: { name: string };
}

export type InvoiceStatus = 'ISSUED' | 'PAID' | 'CANCELLED';

export interface Invoice {
  id: string;
  invoiceNo: string;
  tripId: string;
  customerId: string;
  freightPaise: number;
  chargesPaise: number;
  taxablePaise: number;
  /** Null when the supply is exempt (tax mode EXEMPT). */
  gstMode: GstMode | null;
  taxMode: 'GTA' | 'DELIVERY' | 'EXEMPT';
  gstRateBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  status: InvoiceStatus;
  issuedAt: string;
  paidAt: string | null;
}

export interface InvoiceListItem extends Invoice {
  trip: { tripNo: string; lrNumber: string | null };
  customer: { name: string; gstin: string | null };
}

export interface TripDetail extends TripBase {
  order: Order & { customer: { id: string; name: string; gstin: string | null } };
  vehicle: { id: string; regNo: string; vehicleType: string } | null;
  driver: { id: string; name: string; phone: string | null } | null;
  supplier: { id: string; name: string; phone: string | null };
  carrierBooking: (TripCarrier & { id: string; status: string; externalRef: string | null; trackingUrl: string | null; podUrl: string | null }) | null;
  events: TripEvent[];
  pod: Pod | null;
  advances: Advance[];
  charges: TripCharge[];
  settlement: Settlement | null;
  invoice: Invoice | null;
  /** Waiting time at each end, and the part of it beyond the free hours in Settings. */
  detention?: Detention;
  /** Whether loading needs the sender's code (never the code itself), and how many tries are left (L21). */
  pickupCode?: { required: boolean; attemptsLeft: number };
  /** The goods are going, or went, back to the sender after a failed delivery. */
  returnToSender?: boolean;
  allowedTransitions: TripStatus[];
}

export interface Detention {
  pickupWaitHours: number | null;
  dropWaitHours: number | null;
  billablePickupHours: number;
  billableDropHours: number;
}

export interface Pnl {
  tripNo: string;
  revenuePaise: number;
  costPaise: number;
  marginPaise: number;
  marginPct: number;
}

export interface LrData {
  lrNumber: string;
  lrIssuedAt: string | null;
  tripNo: string;
  carrier: { name: string; gstin: string; stateCode: string; address: string; carrierRegistrationNo: string; controlRoomPhone?: string };
  consignor: { name: string; address: string; city: string; stateCode: string };
  consignee: { name: string; address: string; city: string; stateCode: string };
  billedTo: { name: string; gstin: string | null; gstMode: GstMode };
  goods: { material: string; weightKg: number; packages: number | null; declaredValueRupees?: number; isHazmat: boolean; isOdc: boolean };
  vehicle: { regNo: string | null; vehicleType: string; carrier?: string | null };
  driver: { name: string | null; phone: string | null };
  ewayBillNo: string | null;
  ewayValidUntil: string | null;
  gstNote: string;
  liabilityNote: string;
}

export interface PublicTrack {
  tripNo: string;
  status: TripStatus;
  vehicleRegNo: string;
  from: string;
  to: string;
  expectedBy: string;
  lastLocation: { lat: number; lng: number; at: string } | null;
  milestones: { toStatus: TripStatus | null; createdAt: string }[];
  /** The goods went back to the sender (task L21). */
  returned?: boolean;
}

/** The receiver's view of the delivery behind a tracking link (task L36). */
export interface TrackDelivery {
  orderNo: string;
  status: TripStatus;
  reversePickup: boolean;
  attempt: number;
  maxAttempts: number;
  window: { from: string; to: string; text: string } | null;
  slot: { slotId: string; date: string; from: string; to: string; startsAt: string; endsAt: string } | null;
  dropsBefore: number | null;
  etaAt: string | null;
  note: { text: string; at: string } | null;
  canNote: boolean;
  canChangeSlot: boolean;
  canRebook: boolean;
}

/** A slot the receiver may choose. */
export interface OpenSlot { slotId: string; date: string; from: string; to: string; startsAt: string; endsAt: string }

export interface Dashboard {
  tripsByStatus: Partial<Record<TripStatus, number>>;
  openOrders: number;
  openAlerts: number;
  expiringDocs: number;
  pendingVerification: number;
  month: { trips: number; revenuePaise: number; hirePaise: number; marginPaise: number; complianceOverrides: number };
  receivablePaise: number;
  payablePaise: number;
}

export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface Alert {
  id: string;
  type: string;
  severity: string;
  subjectType: string;
  subjectId: string;
  message: string;
  status: AlertStatus;
  ackAt: string | null;
  createdAt: string;
}

export interface ComplianceRule {
  code: string;
  description: string;
  check: string;
  params: Record<string, unknown>;
  severity: RuleSeverity;
  active: boolean;
  updatedAt: string;
}

export interface OverrideRow {
  id: string;
  tripNo: string;
  status: TripStatus;
  complianceOverride: ComplianceOverride | null;
  createdAt: string;
  vehicle: { regNo: string };
}

export interface LedgerEntry {
  id: string;
  txnId: string;
  account: string;
  partyId: string | null;
  tripId: string | null;
  debitPaise: number;
  creditPaise: number;
  memo: string;
  createdAt: string;
}

export interface TrialBalance {
  accounts: { account: string; debitPaise: number; creditPaise: number; balancePaise: number }[];
  totalDebitPaise: number;
  totalCreditPaise: number;
  balanced: boolean;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  /** The login's or API client's name; null when it no longer exists or nobody was signed in. */
  actorName?: string | null;
  actorRole: string | null;
  method: string;
  path: string;
  statusCode: number;
  ip: string | null;
  createdAt: string;
}

export type SettingValue = string | number | boolean | number[] | string[];
/** Groups of business parameters. New groups and fields appear without a web release, so the screen renders them by type. */
export type AppSettings = Record<string, Record<string, SettingValue>>;

export interface StoredFileInfo {
  id: string;
  originalName: string;
  mime: string;
  size: number;
  createdAt: string;
}
