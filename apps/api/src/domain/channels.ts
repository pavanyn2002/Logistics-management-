import { createHash } from 'crypto';
import type { AppSettings, PricingRule } from './settings';
import type { TaxModeCode } from './tax';

export type OrderChannelCode = 'CONSOLE' | 'API' | 'BOOKING' | 'UPLOAD';
export type ServiceTypeCode = 'INTERCITY_FTL' | 'CITY_ON_DEMAND' | 'CITY_SCHEDULED';

const CHANNEL_SETTING: Record<OrderChannelCode, keyof AppSettings['channels']> = {
  CONSOLE: 'consoleEnabled',
  API: 'apiEnabled',
  BOOKING: 'bookingEnabled',
  UPLOAD: 'uploadEnabled',
};

const SERVICE_SETTING: Record<ServiceTypeCode, keyof AppSettings['serviceTypes']> = {
  INTERCITY_FTL: 'intercityFtl',
  CITY_ON_DEMAND: 'cityOnDemand',
  CITY_SCHEDULED: 'cityScheduled',
};

const CHANNEL_NAME: Record<OrderChannelCode, string> = {
  CONSOLE: 'Orders from the staff console',
  API: 'Orders through the platform API',
  BOOKING: 'Customer booking',
  UPLOAD: 'Sheet upload',
};

const SERVICE_NAME: Record<ServiceTypeCode, string> = {
  INTERCITY_FTL: 'Intercity full truck load',
  CITY_ON_DEMAND: 'Same-city on demand',
  CITY_SCHEDULED: 'Same-city scheduled',
};

export interface Refusal {
  code: 'CHANNEL_CLOSED' | 'SERVICE_TYPE_DISABLED';
  message: string;
}

/**
 * Whether a new order may be taken on this channel for this service type (PRD CHN-1, SVC-1).
 * Unknown channels or service types are refused: a setting that does not exist cannot open anything.
 */
export function orderIntakeRefusal(settings: Pick<AppSettings, 'channels' | 'serviceTypes'>, channel: string, serviceType: string): Refusal | null {
  const channelKey = CHANNEL_SETTING[channel as OrderChannelCode];
  if (!channelKey || settings.channels[channelKey] !== true) {
    const name = CHANNEL_NAME[channel as OrderChannelCode] ?? `Channel ${channel}`;
    return { code: 'CHANNEL_CLOSED', message: `${name} are switched off for this install.` };
  }
  const serviceKey = SERVICE_SETTING[serviceType as ServiceTypeCode];
  if (!serviceKey || settings.serviceTypes[serviceKey] !== true) {
    const name = SERVICE_NAME[serviceType as ServiceTypeCode] ?? `Service type ${serviceType}`;
    return { code: 'SERVICE_TYPE_DISABLED', message: `${name} is not offered by this install.` };
  }
  return null;
}

export type PricingSourceCode = 'RATE_CARD' | 'FARE_ENGINE';

const PRICING_SETTING: Record<OrderChannelCode, keyof AppSettings['channelPricing']> = {
  CONSOLE: 'console',
  API: 'api',
  BOOKING: 'booking',
  UPLOAD: 'upload',
};

const PRICING_ORDER: Record<PricingRule, PricingSourceCode[]> = {
  RATE_CARD: ['RATE_CARD'],
  FARE_ENGINE: ['FARE_ENGINE'],
  RATE_CARD_THEN_FARE: ['RATE_CARD', 'FARE_ENGINE'],
};

/**
 * Where an order's price may come from, in the order to try (PRD CHN-5, FARE-3). Fare rules are per city, so
 * intercity orders always price from the customer's rate card. An unknown channel or rule prices from nothing:
 * the order is refused for want of a rate rather than priced by a source nobody chose.
 */
export function pricingSources(settings: Pick<AppSettings, 'channelPricing'>, channel: string, serviceType: string): PricingSourceCode[] {
  if (serviceType === 'INTERCITY_FTL') return ['RATE_CARD'];
  const key = PRICING_SETTING[channel as OrderChannelCode];
  const rule = key ? settings.channelPricing[key] : undefined;
  const order = rule ? PRICING_ORDER[rule] : undefined;
  return order ? [...order] : [];
}

/** The tax mode new orders of a service type take (PRD TAX-1); fixed on the order when it is created. */
/** A customer with a GSTIN takes `taxModes`; one without takes `taxModesUnregistered`, when the install has it. */
export function taxModeFor(settings: Pick<AppSettings, 'taxModes'> & Partial<Pick<AppSettings, 'taxModesUnregistered'>>, serviceType: ServiceTypeCode, registered = true): TaxModeCode {
  const modes = registered ? settings.taxModes : (settings.taxModesUnregistered ?? settings.taxModes);
  return modes[SERVICE_SETTING[serviceType]];
}

/** JSON with object keys sorted at every level and undefined values dropped, so equal content gives equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Fingerprint of a create request, used to tell a retry of the same order from a different order reusing a reference. */
export const requestHash = (body: unknown): string => createHash('sha256').update(canonicalJson(body)).digest('hex');
