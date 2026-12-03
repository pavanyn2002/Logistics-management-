import { apiKeyTag, generateApiKey, hashApiKey, looksLikeApiKey } from '../common/api-keys';
import { canonicalJson, orderIntakeRefusal, pricingSources, requestHash, taxModeFor } from './channels';
import { DEFAULT_SETTINGS, settingGroupProblem, settingValueProblem } from './settings';

const base = { channels: DEFAULT_SETTINGS.channels, serviceTypes: DEFAULT_SETTINGS.serviceTypes };

describe('order intake by channel and service type', () => {
  it('keeps release 0 behaviour by default: console open, intercity open', () => {
    expect(orderIntakeRefusal(base, 'CONSOLE', 'INTERCITY_FTL')).toBeNull();
  });

  it('starts with the API, booking and upload channels closed', () => {
    for (const ch of ['API', 'BOOKING', 'UPLOAD']) {
      expect(orderIntakeRefusal(base, ch, 'INTERCITY_FTL')?.code).toBe('CHANNEL_CLOSED');
    }
  });

  it('refuses a closed console', () => {
    const s = { ...base, channels: { ...base.channels, consoleEnabled: false } };
    expect(orderIntakeRefusal(s, 'CONSOLE', 'INTERCITY_FTL')).toEqual({ code: 'CHANNEL_CLOSED', message: expect.stringContaining('staff console') });
  });

  it('refuses a service type the install does not sell, and allows it once enabled', () => {
    const open = { ...base, channels: { ...base.channels, apiEnabled: true } };
    expect(orderIntakeRefusal(open, 'API', 'CITY_ON_DEMAND')?.code).toBe('SERVICE_TYPE_DISABLED');
    const sells = { ...open, serviceTypes: { ...open.serviceTypes, cityOnDemand: true } };
    expect(orderIntakeRefusal(sells, 'API', 'CITY_ON_DEMAND')).toBeNull();
  });

  it('checks the channel before the service type', () => {
    expect(orderIntakeRefusal(base, 'API', 'CITY_SCHEDULED')?.code).toBe('CHANNEL_CLOSED');
  });

  it('fails closed on unknown channels and service types', () => {
    expect(orderIntakeRefusal(base, 'FAX', 'INTERCITY_FTL')?.code).toBe('CHANNEL_CLOSED');
    expect(orderIntakeRefusal(base, 'CONSOLE', 'AIR')?.code).toBe('SERVICE_TYPE_DISABLED');
  });

  it('treats a non-boolean setting as closed', () => {
    const s = { ...base, channels: { ...base.channels, apiEnabled: 'yes' as unknown as boolean } };
    expect(orderIntakeRefusal(s, 'API', 'INTERCITY_FTL')?.code).toBe('CHANNEL_CLOSED');
  });
});

describe('request fingerprint', () => {
  it('ignores key order and undefined values', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: undefined, e: 'x' } })).toBe('{"a":{"d":[1,2],"e":"x"},"b":1}');
    expect(requestHash({ a: 1, b: 2 })).toBe(requestHash({ b: 2, a: 1, c: undefined }));
  });

  it('changes when any value changes', () => {
    expect(requestHash({ weightKg: 900 })).not.toBe(requestHash({ weightKg: 901 }));
    expect(requestHash({ a: [1, 2] })).not.toBe(requestHash({ a: [2, 1] }));
  });
});

describe('API keys', () => {
  it('generates distinct keys with the documented shape and stores only a hash', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).toMatch(/^lms_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(a.key.startsWith(`lms_${a.prefix}_`)).toBe(true);
    expect(a.key).not.toBe(b.key);
    expect(a.hash).toBe(hashApiKey(a.key));
    expect(a.hash).not.toContain(a.key.slice(13));
  });

  it('recognises only well-formed keys', () => {
    expect(looksLikeApiKey(generateApiKey().key)).toBe(true);
    for (const bad of ['', 'lms_short_x', 'Bearer abc', `lms_ABCDEFGH_${'a'.repeat(42)}`, `xyz_ABCDEFGH_${'a'.repeat(43)}`]) {
      expect(looksLikeApiKey(bad)).toBe(false);
    }
  });

  it('tags a key for rate limiting without revealing it', () => {
    const k = generateApiKey().key;
    expect(apiKeyTag(k)).toHaveLength(24);
    expect(k).not.toContain(apiKeyTag(k));
  });
});

describe('where a channel takes its prices from', () => {
  const s = { channelPricing: DEFAULT_SETTINGS.channelPricing };

  it('prices intercity from the rate card on every channel, whatever the rule', () => {
    const fareOnly = { channelPricing: { ...s.channelPricing, console: 'FARE_ENGINE' as const } };
    expect(pricingSources(fareOnly, 'CONSOLE', 'INTERCITY_FTL')).toEqual(['RATE_CARD']);
  });

  it('defaults to the rate card then the fare engine, and the booking app to the fare engine', () => {
    expect(pricingSources(s, 'API', 'CITY_ON_DEMAND')).toEqual(['RATE_CARD', 'FARE_ENGINE']);
    expect(pricingSources(s, 'BOOKING', 'CITY_SCHEDULED')).toEqual(['FARE_ENGINE']);
  });

  it('follows the rule set for the channel', () => {
    const api = { channelPricing: { ...s.channelPricing, api: 'RATE_CARD' as const } };
    expect(pricingSources(api, 'API', 'CITY_ON_DEMAND')).toEqual(['RATE_CARD']);
  });

  it('prices from nothing on an unknown channel or rule', () => {
    expect(pricingSources(s, 'FAX', 'CITY_ON_DEMAND')).toEqual([]);
    const odd = { channelPricing: { ...s.channelPricing, api: 'CHEAPEST' as unknown as 'RATE_CARD' } };
    expect(pricingSources(odd, 'API', 'CITY_ON_DEMAND')).toEqual([]);
  });

  it('gives each service type its own tax mode', () => {
    const t = { taxModes: { intercityFtl: 'GTA' as const, cityOnDemand: 'DELIVERY' as const, cityScheduled: 'EXEMPT' as const } };
    expect(taxModeFor(t, 'INTERCITY_FTL')).toBe('GTA');
    expect(taxModeFor(t, 'CITY_ON_DEMAND')).toBe('DELIVERY');
    expect(taxModeFor(t, 'CITY_SCHEDULED')).toBe('EXEMPT');
  });

  it("takes the unregistered customers' tax mode for a customer without a GSTIN", () => {
    const t = {
      taxModes: { intercityFtl: 'GTA' as const, cityOnDemand: 'GTA' as const, cityScheduled: 'GTA' as const },
      taxModesUnregistered: { intercityFtl: 'GTA' as const, cityOnDemand: 'EXEMPT' as const, cityScheduled: 'DELIVERY' as const },
    };
    expect(taxModeFor(t, 'CITY_ON_DEMAND', true)).toBe('GTA');
    expect(taxModeFor(t, 'CITY_ON_DEMAND', false)).toBe('EXEMPT');
    expect(taxModeFor(t, 'CITY_SCHEDULED', false)).toBe('DELIVERY');
    expect(settingValueProblem('taxModesUnregistered', 'cityOnDemand', 'NONE')).toMatch(/one of/);
  });
});

describe('setting values', () => {
  it('allows only the GST rates in force and known modes and rules', () => {
    expect(settingValueProblem('gst', 'forwardRateBps', 1800)).toBeNull();
    expect(settingValueProblem('gst', 'forwardRateBps', 1200)).toMatch(/one of 500, 1800/);
    expect(settingValueProblem('taxModes', 'cityOnDemand', 'DELIVERY')).toBeNull();
    expect(settingValueProblem('taxModes', 'cityOnDemand', 'NONE')).toMatch(/one of/);
    expect(settingValueProblem('channelPricing', 'api', 'FARE_ENGINE')).toBeNull();
    expect(settingValueProblem('fares', 'quoteTtlMinutes', 0)).toMatch(/at least 1/);
    expect(settingValueProblem('tds', 'noPanBps', 10_001)).toMatch(/at most/);
    expect(settingValueProblem('company', 'name', 'Anything')).toBeNull();
    // Presence: the timeout must leave room for a lost ping.
    expect(settingGroupProblem('presence', { pingIntervalSec: 10, timeoutSec: 60 })).toBeNull();
    expect(settingGroupProblem('presence', { pingIntervalSec: 120, timeoutSec: 60 })).toMatch(/twice/);
    expect(settingGroupProblem('fares', { quoteTtlMinutes: 1 })).toBeNull();
    // Dispatch: radius steps grow, within bounds.
    expect(settingGroupProblem('dispatch', DEFAULT_SETTINGS.dispatch)).toBeNull();
    expect(settingGroupProblem('dispatch', { radiusStepsM: [] })).toMatch(/1 to 6/);
    expect(settingGroupProblem('dispatch', { radiusStepsM: [4000, 2000] })).toMatch(/grow/);
    expect(settingGroupProblem('dispatch', { radiusStepsM: [50, 2000] })).toMatch(/100 to 50,000/);
    expect(settingGroupProblem('dispatch', { radiusStepsM: [1000.5] })).toMatch(/whole/);
    expect(settingValueProblem('cash', 'driverCashLimitPaise', -1)).toMatch(/at least 0/);
    expect(settingValueProblem('cash', 'driverCashLimitPaise', 0)).toBeNull();
  });
});
