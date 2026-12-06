import { APPROVER_ROLE_CHOICES } from './approvals';
import { LANGUAGES } from './languages';
import { TAX_MODES, type TaxModeCode } from './tax';

/** How a channel prices a same-city order (PRD CHN-5, FARE-3). Intercity orders always use the rate card. */
export type PricingRule = 'RATE_CARD' | 'FARE_ENGINE' | 'RATE_CARD_THEN_FARE';
export const PRICING_RULES: readonly PricingRule[] = ['RATE_CARD', 'FARE_ENGINE', 'RATE_CARD_THEN_FARE'];

/** Business parameters that change by notification, kept in the Setting table so no release is needed to change them. */
export interface AppSettings {
  /**
   * The business as customers see it. The booking app shows the legal name, address, customer-care contact and the
   * grievance officer (PRD BKG-10; Consumer Protection (E-Commerce) Rules 2020, r.4).
   */
  company: {
    name: string; gstin: string; stateCode: string; address: string; carrierRegistrationNo: string; controlRoomPhone: string;
    legalName: string; carePhone: string; careEmail: string; grievanceOfficerName: string; grievanceOfficerPhone: string; grievanceOfficerEmail: string;
  };
  /** GTA forward-charge rate (5% without credit or 18% with it), and the delivery-service rate (TAX-1). */
  gst: { forwardRateBps: number; deliveryRateBps: number };
  /** Rates, thresholds and section numbers under the Income-tax Act 2025 (TAX-2; Compliance §0.3, ⚠ verify with a CA). */
  tds: {
    individualBps: number; otherBps: number; noPanBps: number;
    perPaymentThresholdPaise: number; annualThresholdPaise: number;
    section: string; declarationSection: string; noPanSection: string;
  };
  /** The tax mode each service type's orders take (TAX-1); the client's accountant chooses. */
  taxModes: { intercityFtl: TaxModeCode; cityOnDemand: TaxModeCode; cityScheduled: TaxModeCode };
  /**
   * The same, for customers without a GSTIN (booking-app individuals, small shops). ⚠ Whether GTA services to an
   * unregistered person are taxable is for the accountant: set EXEMPT here if they are not.
   */
  taxModesUnregistered: { intercityFtl: TaxModeCode; cityOnDemand: TaxModeCode; cityScheduled: TaxModeCode };
  /**
   * Quotes stay valid this long, and book trips reporting within the tolerance of the quoted pickup time; trip time is
   * estimated at the city speed until a routing provider is connected.
   */
  fares: { quoteTtlMinutes: number; quoteTimeToleranceMinutes: number; citySpeedKmph: number; maxHelpers: number; pastPickupGraceMinutes: number };
  /**
   * Delivery slots (PRD SLT-2, SLT-3): a place is held for a checkout this long, and slots are offered this many days
   * ahead.
   */
  slots: { holdMinutes: number; horizonDays: number };
  /**
   * The receiver's day (PRD RTS-8, RTS-9; L36): whether the receiver is messaged the window on the day (from
   * `noticeFromMinute`, minutes after midnight India time) and "you are next"; the window told when an order has no slot
   * (minutes around the planned arrival); and how many delivery attempts an order may have before it goes back.
   */
  receiver: { notices: boolean; noticeFromMinute: number; windowMinutes: number; maxAttempts: number; windowMoveMinutes: number };
  /**
   * Route planning (PRD RTS-4, RTS-7): minutes at each stop (loading at a pickup, handing over at a drop), how much longer
   * roads are than straight lines (basis points, 13000 = 1.3, until a maps provider gives road times; speed is
   * fares.citySpeedKmph), and how late a stop may be before the route board calls it late. An employed driver's shift
   * is at most maxShiftMinutes from start to end (PRD FLT-2; the State's limit on hours and spread-over, ⚠ verify).
   */
  routing: { serviceMinutes: number; roadFactorBp: number; lateGraceMinutes: number; maxShiftMinutes: number; twoWheelerMaxPayloadKg: number; truckMinPayloadKg: number };
  /** Where each channel's same-city prices come from (CHN-5). */
  channelPricing: { console: PricingRule; api: PricingRule; booking: PricingRule; upload: PricingRule };
  eway: { thresholdRupees: number; kmPerDay: number; odcKmPerDay: number; expiryAlertHours: number };
  /**
   * Cash paid to a supplier in a day (advances), and the cash a driver may hold from cash orders before new cash orders
   * are refused to them (PRD PAY-1). `codMaxPaise`: the most an order may ask the driver to collect for the goods at the
   * drop (PRD BKG-13); the operator's own limit, kept below the Income-tax Act s.269ST cash limit (⚠ verify, COMPLIANCE §8).
   * `codNetFreight`: whether a merchant's unpaid delivery invoices are taken off its COD statements (task L44); each
   * merchant may follow it or choose always or never (`Party.codNetting`). Off until the client and its CA agree.
   */
  cash: { dailyCapPaise: number; driverCashLimitPaise: number; codMaxPaise: number; codNetFreight: boolean };
  alerts: { documentExpiryDays: number[]; staleTrackingMinutes: number };
  /**
   * Online drivers report their position every `pingIntervalSec`; one silent for `timeoutSec` is taken offline and
   * is not offered orders (PRD DSP-1).
   */
  presence: { pingIntervalSec: number; timeoutSec: number };
  /** Auto-dispatch (PRD DSP-2, DSP-3). Off by default: staff assign by hand until a service type is switched on. */
  dispatch: {
    autoCityOnDemand: boolean;
    autoCityScheduled: boolean;
    /** How long before the pickup time the search starts. */
    leadMinutes: number;
    /** The search radius, widened step by step when nobody nearer can take the order. */
    radiusStepsM: number[];
    offerTimeoutSec: number;
    maxOffers: number;
    /** How long to keep searching before handing the order to staff. */
    searchMinutes: number;
    /** How long to wait before looking again when nobody is free. */
    retrySec: number;
    /** Own drivers are searched first; false sends orders straight to carriers (needs carrierFallback). */
    driversFirst: boolean;
    /** When the search for a driver fails, book a carrier instead of leaving the order to staff. */
    carrierFallback: boolean;
    /** The carrier to try first (its code); empty tries the enabled carriers cheapest first. */
    carrierCode: string;
    /** The fallback books a carrier only if the order keeps at least this margin (customer price less the carrier's). */
    carrierMinMarginPaise: number;
    /** An order whose reporting time passed longer ago than this is left to staff, not searched for. */
    staleOrderMinutes: number;
  };
  /**
   * How far from the pickup or drop point a driver may be when marking arrival before it is flagged; on the live view, a
   * vehicle not at the pickup `pickupGraceMinutes` after its reporting time is late, and one with no position for
   * `staleSignalMinutes` has a stale signal.
   */
  tracking: { geofenceRadiusM: number; pickupGraceMinutes: number; staleSignalMinutes: number };
  /** Waiting time allowed at each end before detention becomes billable. Set these from your contracts. */
  detention: { freeHoursPickup: number; freeHoursDrop: number };
  notifications: { milestones: boolean; expiryReminders: boolean };
  /**
   * Text messages and push (PRD CTL-3). WhatsApp first falls back to SMS; one-time codes go by SMS unless
   * `codesOverWhatsapp`. A message that fails for a temporary reason is tried again after each `retryMinutes` step, up
   * to `maxAttempts`. The message log is kept for `retentionDays` (it holds phone numbers).
   */
  messaging: { whatsappFirst: boolean; codesOverWhatsapp: boolean; maxAttempts: number; retryMinutes: number[]; retentionDays: number; push: boolean; defaultLanguage: string };
  /** Masked calling (L15b). Recording stays off unless the client switches it on and tells callers (a notice is played). */
  voice: { recording: boolean; maxCallMinutes: number; retentionDays: number };
  /** Which order channels accept new orders (PRD CHN-1). Booking and upload take effect when those channels are built. */
  channels: { consoleEnabled: boolean; apiEnabled: boolean; bookingEnabled: boolean; uploadEnabled: boolean };
  /** Which service types this install sells (PRD SVC-1). */
  serviceTypes: { intercityFtl: boolean; cityOnDemand: boolean; cityScheduled: boolean };
  /**
   * Trip safeguards (PRD TRP-11 to TRP-15). A pickup code for same-city and intercity trips (the sender gives it to the
   * driver at loading; `codeAttempts` wrong codes lock it to a staff override). The arrival check: a driver marks
   * arrival only within `arrivalRadiusM` of the site, with a position under `positionMaxAgeSec` old and not mocked;
   * staff marks are overrides with a reason. A driver may report a failed delivery after `failedDeliveryWaitMin` at
   * the drop. A new drop's price is open for acceptance for `dropChangeMinutes`.
   */
  safeguards: {
    pickupCodeCity: boolean; pickupCodeIntercity: boolean; codeAttempts: number;
    arrivalCheck: boolean; arrivalRadiusM: number; positionMaxAgeSec: number;
    failedDeliveryWaitMin: number; dropChangeMinutes: number;
  };
  /**
   * Booking rules (PRD FARE-5, FARE-8, BKG-9, BKG-11, BKG-12). Cancelling after a vehicle is assigned costs
   * `cancelFeeAssignedPaise`, after it reaches the pickup `cancelFeeArrivedPaise`, except in the first
   * `cancelGraceMinutes`; when the operator cancels at those stages the customer gets the same amount as a credit.
   * Liability is capped at `liabilityFreightMultiple` times the freight unless a higher value is declared at carrier's
   * risk, which costs `riskRateBps` of that value (⚠ verify). `restrictedWords` add to the restricted goods list. A
   * second booking for the same trip within `duplicateWindowHours` asks for confirmation. A driver may add a parking
   * or other pass-through charge of up to `passThroughMaxPaise` with a receipt photo.
   */
  bookingRules: {
    cancelFeeAssignedPaise: number; cancelFeeArrivedPaise: number; cancelGraceMinutes: number;
    liabilityFreightMultiple: number; riskRateBps: number; restrictedWords: string[];
    duplicateWindowHours: number; passThroughMaxPaise: number;
    /** Two bookings are for the same trip when both ends are this close (metres). */
    duplicateRadiusM: number;
    /** Staff cancelling "at the customer's request" charge the stage's fee only for a trip cancelled this recently. */
    staffFeeWindowMinutes: number;
  };
  /**
   * The customer help desk (PRD CTL-6, SAF-6). A ticket is acknowledged within `ackHours` and resolved within
   * `resolveDays` of receipt (Consumer Protection (E-Commerce) Rules 2020, r.4(5): at most 48 hours and one month); a
   * resolved ticket can be reopened for `reopenDays`; a damage or loss claim is made within `claimDays` of delivery.
   * The defaults are the rule's limits; a change needs a second person (approvals) and the client's own reading of it.
   */
  helpdesk: { ackHours: number; resolveDays: number; reopenDays: number; claimDays: number };
  /**
   * Platform drivers (PRD GIG-2; Karnataka gig-worker Act 2025). The person drivers can reach and the dispute committee
   * (ss.17, 18, 22), the Board for an answer the committee did not settle, payouts within `payoutDays` of delivery (at
   * most 7, s.15), `noticeDays` before a deactivation takes effect (at least 14, s.14), `termsNoticeDays` before a
   * change to the terms does (s.12), and the dispute committee's report within `disputeReportDays` (s.22). The defaults
   * are the Act's; set them from the lawyer's reading, as the Act or its rules change (a second person approves).
   * ⚠ verify with the lawyer.
   */
  gig: {
    supportName: string; supportPhone: string; supportEmail: string; disputeCommittee: string; boardContact: string;
    payoutDays: number; noticeDays: number; termsNoticeDays: number; disputeReportDays: number;
  };
  /**
   * The booking app as customers see it (PRD BKG-7): its name (blank: the company name) and main colour. The logo is
   * set with `PUT /branding/logo`.
   */
  branding: { appName: string; primaryColor: string };
  /**
   * Online payments (PRD PAY-2, task L16). The booking app offers paying online when `onlineBooking` is on and a
   * payment gateway is switched on (Admin → Payments). An online booking not paid within `payWithinMinutes` is
   * cancelled; a vehicle is looked for only once it is paid.
   */
  payments: { onlineBooking: boolean; payWithinMinutes: number };
  /**
   * The console's live map (PRD CTL-1, task L17): the tile address (https, with {z}/{x}/{y}) and the credit the tile
   * provider requires. Blank: the live view lists trips without a map.
   */
  maps: { tileUrl: string; tileAttribution: string };
  /**
   * Maker-checker (task L45): bank details, rate cards (lane rates, fare and earning rules), compliance rules and the settings groups named
   * in `settingKeys` change only when another user with one of `approverRoles` approves (Admin → Approvals). This group
   * itself needs approval while any check is on. With no other approver at all, a change applies at once and is recorded.
   */
  approvals: { bankDetails: boolean; rateCards: boolean; complianceRules: boolean; approverRoles: string[]; settingKeys: string[] };
  /**
   * Webhooks to platforms (task L33): a re-plan that moves an order's expected arrival by `etaChangeMinutes` or more is
   * told (L40); delivered events are kept `retentionDays` for the delivery log.
   */
  webhooks: { etaChangeMinutes: number; retentionDays: number };
}

export const DEFAULT_SETTINGS: AppSettings = {
  company: {
    name: 'Your Transport Company', gstin: '', stateCode: '27', address: '', carrierRegistrationNo: '', controlRoomPhone: '',
    legalName: '', carePhone: '', careEmail: '', grievanceOfficerName: '', grievanceOfficerPhone: '', grievanceOfficerEmail: '',
  },
  gst: { forwardRateBps: 500, deliveryRateBps: 500 },
  tds: {
    individualBps: 100, otherBps: 200, noPanBps: 2000,
    perPaymentThresholdPaise: 30_000_00, annualThresholdPaise: 1_00_000_00,
    section: '393(1) Table Sl. 6(i)', declarationSection: '393(4) Table Sl. 8', noPanSection: '397',
  },
  taxModes: { intercityFtl: 'GTA', cityOnDemand: 'GTA', cityScheduled: 'GTA' },
  taxModesUnregistered: { intercityFtl: 'GTA', cityOnDemand: 'GTA', cityScheduled: 'GTA' },
  fares: { quoteTtlMinutes: 10, quoteTimeToleranceMinutes: 120, citySpeedKmph: 18, maxHelpers: 6, pastPickupGraceMinutes: 15 },
  slots: { holdMinutes: 10, horizonDays: 14 },
  receiver: { notices: true, noticeFromMinute: 420, windowMinutes: 60, maxAttempts: 3, windowMoveMinutes: 15 },
  routing: { serviceMinutes: 5, roadFactorBp: 13_000, lateGraceMinutes: 15, maxShiftMinutes: 600, twoWheelerMaxPayloadKg: 50, truckMinPayloadKg: 1500 },
  channelPricing: { console: 'RATE_CARD_THEN_FARE', api: 'RATE_CARD_THEN_FARE', booking: 'FARE_ENGINE', upload: 'RATE_CARD_THEN_FARE' },
  eway: { thresholdRupees: 50_000, kmPerDay: 200, odcKmPerDay: 20, expiryAlertHours: 8 },
  cash: { dailyCapPaise: 35_000_00, driverCashLimitPaise: 10_000_00, codMaxPaise: 50_000_00, codNetFreight: false },
  alerts: { documentExpiryDays: [30, 15, 7, 1], staleTrackingMinutes: 60 },
  presence: { pingIntervalSec: 10, timeoutSec: 60 },
  dispatch: {
    autoCityOnDemand: false, autoCityScheduled: false, leadMinutes: 45, radiusStepsM: [2000, 4000, 7000],
    offerTimeoutSec: 30, maxOffers: 10, searchMinutes: 10, retrySec: 20,
    driversFirst: true, carrierFallback: false, carrierCode: '', carrierMinMarginPaise: 0, staleOrderMinutes: 60,
  },
  tracking: { geofenceRadiusM: 2000, pickupGraceMinutes: 15, staleSignalMinutes: 10 },
  detention: { freeHoursPickup: 12, freeHoursDrop: 12 },
  notifications: { milestones: true, expiryReminders: true },
  messaging: { whatsappFirst: false, codesOverWhatsapp: false, maxAttempts: 3, retryMinutes: [1, 5, 15], retentionDays: 90, push: true, defaultLanguage: 'en' },
  voice: { recording: false, maxCallMinutes: 15, retentionDays: 180 },
  channels: { consoleEnabled: true, apiEnabled: false, bookingEnabled: false, uploadEnabled: false },
  serviceTypes: { intercityFtl: true, cityOnDemand: false, cityScheduled: false },
  safeguards: {
    pickupCodeCity: true, pickupCodeIntercity: false, codeAttempts: 5,
    arrivalCheck: true, arrivalRadiusM: 200, positionMaxAgeSec: 90,
    failedDeliveryWaitMin: 20, dropChangeMinutes: 10,
  },
  bookingRules: {
    cancelFeeAssignedPaise: 0, cancelFeeArrivedPaise: 0, cancelGraceMinutes: 3,
    liabilityFreightMultiple: 10, riskRateBps: 0, restrictedWords: [],
    duplicateWindowHours: 24, passThroughMaxPaise: 1000_00, duplicateRadiusM: 150, staffFeeWindowMinutes: 30,
  },
  helpdesk: { ackHours: 48, resolveDays: 30, reopenDays: 14, claimDays: 30 },
  gig: { supportName: '', supportPhone: '', supportEmail: '', disputeCommittee: '', boardContact: '', payoutDays: 7, noticeDays: 14, termsNoticeDays: 14, disputeReportDays: 14 },
  branding: { appName: '', primaryColor: '#0b62c4' },
  payments: { onlineBooking: false, payWithinMinutes: 15 },
  maps: { tileUrl: '', tileAttribution: '' },
  approvals: { bankDetails: true, rateCards: true, complianceRules: true, approverRoles: ['ADMIN', 'FINANCE'], settingKeys: ['gst', 'tds', 'taxModes', 'taxModesUnregistered', 'gig', 'helpdesk'] },
  webhooks: { etaChangeMinutes: 15, retentionDays: 30 },
};

/** Settings that are lists of words; every other list setting is a list of numbers. */
/**
 * The fields of a settings edit that differ from the group as it stands. A change waiting for approval keeps only
 * these, so approving it later never puts back a field someone else changed meanwhile (L45 review). Fields the group
 * does not have are kept, for the check to refuse.
 */
export function changedSettingFields(current: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => !(k in current) || JSON.stringify(current[k]) !== JSON.stringify(v)));
}

export const STRING_LIST_SETTINGS = new Set(['bookingRules.restrictedWords', 'approvals.approverRoles', 'approvals.settingKeys']);

interface ValueRule {
  choices?: readonly (string | number)[];
  min?: number;
  max?: number;
  maxLength?: number;
  /** The form a text must have (an empty text is allowed when the pattern says so). */
  pattern?: RegExp;
}

/** Settings whose type alone is not enough: a GST rate that was withdrawn, a tax mode that does not exist. */
const VALUE_RULES: Record<string, ValueRule> = {
  'gst.forwardRateBps': { choices: [500, 1800] },
  'gst.deliveryRateBps': { min: 0, max: 10_000 },
  'tds.individualBps': { max: 10_000 },
  'tds.otherBps': { max: 10_000 },
  'tds.noPanBps': { max: 10_000 },
  'taxModes.*': { choices: TAX_MODES },
  'taxModesUnregistered.*': { choices: TAX_MODES },
  'channelPricing.*': { choices: PRICING_RULES },
  'fares.quoteTtlMinutes': { min: 1, max: 1440 },
  'fares.quoteTimeToleranceMinutes': { min: 0, max: 1440 },
  'fares.citySpeedKmph': { min: 5, max: 80 },
  'fares.maxHelpers': { min: 0, max: 20 },
  'fares.pastPickupGraceMinutes': { min: 0, max: 240 },
  'slots.holdMinutes': { min: 1, max: 60 },
  'slots.horizonDays': { min: 1, max: 60 },
  'receiver.noticeFromMinute': { min: 0, max: 1439 },
  'receiver.windowMinutes': { min: 15, max: 240 },
  'receiver.maxAttempts': { min: 1, max: 5 },
  'receiver.windowMoveMinutes': { min: 1, max: 240 },
  'routing.serviceMinutes': { min: 0, max: 120 },
  'routing.roadFactorBp': { min: 10_000, max: 30_000 },
  'routing.lateGraceMinutes': { min: 0, max: 240 },
  'routing.maxShiftMinutes': { min: 60, max: 960 },
  'routing.twoWheelerMaxPayloadKg': { min: 0, max: 500 },
  'routing.truckMinPayloadKg': { min: 100, max: 50_000 },
  'presence.pingIntervalSec': { min: 3, max: 300 },
  'presence.timeoutSec': { min: 15, max: 3600 },
  'dispatch.leadMinutes': { min: 5, max: 1440 },
  'dispatch.offerTimeoutSec': { min: 10, max: 300 },
  'dispatch.maxOffers': { min: 1, max: 100 },
  'dispatch.searchMinutes': { min: 1, max: 240 },
  'dispatch.retrySec': { min: 5, max: 300 },
  'dispatch.staleOrderMinutes': { min: 5, max: 1440 },
  'tracking.pickupGraceMinutes': { min: 0, max: 240 },
  'tracking.staleSignalMinutes': { min: 1, max: 240 },
  'webhooks.etaChangeMinutes': { min: 1, max: 240 },
  'webhooks.retentionDays': { min: 1, max: 365 },
  'messaging.maxAttempts': { min: 1, max: 10 },
  'messaging.retentionDays': { min: 7, max: 3650 },
  /** For people whose language is not known (a consignee, a party with none set). */
  'messaging.defaultLanguage': { choices: [...LANGUAGES] },
  'voice.maxCallMinutes': { min: 1, max: 60 },
  'voice.retentionDays': { min: 7, max: 3650 },
  'safeguards.codeAttempts': { min: 3, max: 20 },
  'safeguards.arrivalRadiusM': { min: 50, max: 5000 },
  'safeguards.positionMaxAgeSec': { min: 15, max: 600 },
  'safeguards.failedDeliveryWaitMin': { min: 0, max: 240 },
  'safeguards.dropChangeMinutes': { min: 1, max: 60 },
  'bookingRules.cancelFeeAssignedPaise': { min: 0, max: 5000_00 },
  'bookingRules.cancelFeeArrivedPaise': { min: 0, max: 5000_00 },
  'bookingRules.cancelGraceMinutes': { min: 0, max: 30 },
  'bookingRules.liabilityFreightMultiple': { min: 1, max: 100 },
  'bookingRules.riskRateBps': { min: 0, max: 1000 },
  'bookingRules.duplicateWindowHours': { min: 1, max: 168 },
  'bookingRules.passThroughMaxPaise': { min: 0, max: 10_000_00 },
  'bookingRules.duplicateRadiusM': { min: 10, max: 5000 },
  'bookingRules.staffFeeWindowMinutes': { min: 0, max: 1440 },
  'helpdesk.ackHours': { min: 1, max: 720 },
  'helpdesk.resolveDays': { min: 1, max: 365 },
  'helpdesk.reopenDays': { min: 0, max: 90 },
  'helpdesk.claimDays': { min: 1, max: 180 },
  'gig.payoutDays': { min: 1, max: 90 },
  'gig.noticeDays': { min: 0, max: 180 },
  'gig.termsNoticeDays': { min: 0, max: 180 },
  'gig.disputeReportDays': { min: 1, max: 180 },
  'gig.supportName': { maxLength: 200 },
  'gig.supportPhone': { pattern: /^(|\+?[0-9][0-9 -]{5,18})$/ },
  'gig.supportEmail': { pattern: /^(|[^\s@]{1,64}@[^\s@]{1,180}\.[A-Za-z]{2,24})$/ },
  'gig.disputeCommittee': { maxLength: 500 },
  'gig.boardContact': { maxLength: 500 },
  'branding.appName': { maxLength: 60 },
  'branding.primaryColor': { pattern: /^#[0-9a-fA-F]{6}$/ },
  'payments.payWithinMinutes': { min: 5, max: 120 },
  'maps.tileUrl': { pattern: /^(|https:\/\/[^\s"'<>]{4,290}\{z\}[^\s"'<>]*\{x\}[^\s"'<>]*\{y\}[^\s"'<>]*)$/ },
  'maps.tileAttribution': { maxLength: 200 },
  'cash.dailyCapPaise': { min: 0 },
  'cash.driverCashLimitPaise': { min: 0 },
  // s.269ST: no one may receive Rs 2 lakh or more in cash in one transaction.
  'cash.codMaxPaise': { min: 0, max: 1_99_999_00 },
};

/** Why a group's values do not fit together, or null. `values` is the whole group after the change. */
export function settingGroupProblem(group: string, values: Record<string, unknown>): string | null {
  if (group === 'presence') {
    const { pingIntervalSec, timeoutSec } = values as { pingIntervalSec: number; timeoutSec: number };
    // Leave room for one lost ping, or every driver is swept offline between two pings.
    if (timeoutSec < 2 * pingIntervalSec) return 'timeoutSec must be at least twice pingIntervalSec';
  }
  if (group === 'dispatch') {
    const steps = values.radiusStepsM as number[];
    if (steps.length < 1 || steps.length > 6) return 'radiusStepsM needs 1 to 6 steps';
    if (steps.some((m) => !Number.isInteger(m) || m < 100 || m > 50_000)) return 'radiusStepsM steps are whole metres from 100 to 50,000';
    if (steps.some((m, i) => i > 0 && m <= steps[i - 1])) return 'radiusStepsM must grow step by step';
    if (!values.driversFirst && !values.carrierFallback) return 'driversFirst can be off only with carrierFallback on, or orders would go nowhere';
    if (values.carrierCode !== '' && !/^[a-z0-9-]{2,30}$/.test(String(values.carrierCode))) return 'carrierCode is a carrier code, such as borzo, or empty';
  }
  if (group === 'company' && values.controlRoomPhone) {
    // The rule of normalisePhone: SOS alerts go by SMS, so a landline would never be told.
    const digits = String(values.controlRoomPhone).replace(/\D/g, '');
    const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
    if (!/^[6-9]\d{9}$/.test(ten)) return 'controlRoomPhone must be a 10-digit mobile number (SOS alerts go by SMS)';
  }
  if (group === 'bookingRules') {
    const words = values.restrictedWords as unknown[];
    if (words.length > 200 || words.some((w) => typeof w !== 'string' || w.trim().length < 2 || w.length > 40)) return 'restrictedWords are up to 200 words of 2 to 40 letters';
    if ((values.cancelFeeArrivedPaise as number) < (values.cancelFeeAssignedPaise as number)) return 'cancelFeeArrivedPaise cannot be less than cancelFeeAssignedPaise';
  }
  if (group === 'approvals') {
    const roles = values.approverRoles as string[];
    if (roles.length < 1 || roles.some((r) => !(APPROVER_ROLE_CHOICES as readonly string[]).includes(r))) return `approverRoles needs at least one of ${APPROVER_ROLE_CHOICES.join(', ')}`;
    const keys = values.settingKeys as string[];
    if (keys.some((k) => !(k in DEFAULT_SETTINGS) || k === 'approvals')) return 'settingKeys are names of settings groups, such as gst (the approvals group is always checked)';
  }
  if (group === 'messaging') {
    const steps = values.retryMinutes as number[];
    if (steps.length < 1 || steps.length > 6) return 'retryMinutes needs 1 to 6 steps';
    if (steps.some((m) => !Number.isInteger(m) || m < 1 || m > 1440)) return 'retryMinutes steps are whole minutes from 1 to 1,440';
  }
  return null;
}

/** Why a value is refused for a setting whose type is already right, or null. */
export function settingValueProblem(group: string, key: string, value: unknown): string | null {
  const rule = VALUE_RULES[`${group}.${key}`] ?? VALUE_RULES[`${group}.*`];
  if (!rule) return null;
  if (rule.choices && !rule.choices.includes(value as string | number)) return `must be one of ${rule.choices.join(', ')}`;
  if (typeof value === 'number' && rule.min != null && value < rule.min) return `must be at least ${rule.min}`;
  if (typeof value === 'number' && rule.max != null && value > rule.max) return `must be at most ${rule.max}`;
  if (typeof value === 'string' && rule.maxLength != null && value.length > rule.maxLength) return `must be at most ${rule.maxLength} characters`;
  if (typeof value === 'string' && rule.pattern && !rule.pattern.test(value)) return 'is not in the expected form';
  return null;
}
