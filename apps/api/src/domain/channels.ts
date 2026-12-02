import { createHash } from 'crypto';
import type { AppSettings } from './settings';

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
