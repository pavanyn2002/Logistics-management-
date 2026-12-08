const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EwayParams {
  kmPerDay: number;
  odcKmPerDay: number;
}

export const ewayRequired = (declaredValueRupees: number, thresholdRupees: number): boolean => declaredValueRupees > thresholdRupees;

export function ewayValidityDays(distanceKm: number, isOdc: boolean, p: EwayParams): number {
  const perDay = isOdc ? p.odcKmPerDay : p.kmPerDay;
  return Math.max(1, Math.ceil(distanceKm / perDay));
}

/**
 * Each validity day runs to midnight (India time) of the day after generation,
 * so an e-way bill valid for N days expires at the end of the Nth calendar day after it was generated.
 */
export function ewayValidUntil(generatedAt: Date, distanceKm: number, isOdc: boolean, p: EwayParams): Date {
  const days = ewayValidityDays(distanceKm, isOdc, p);
  const istMidnightOfGeneration = Math.floor((generatedAt.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS;
  return new Date(istMidnightOfGeneration + (days + 1) * DAY_MS - IST_OFFSET_MS - 1);
}

/** Indian financial year label for a date, e.g. "2026-27". */
export function financialYear(date: Date): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

/** The Indian financial year a date falls in, as [1 April 00:00 India time, the next 1 April). */
export function financialYearBounds(date: Date): { start: Date; end: Date } {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return { start: new Date(Date.UTC(y, 3, 1) - IST_OFFSET_MS), end: new Date(Date.UTC(y + 1, 3, 1) - IST_OFFSET_MS) };
}

/** The start of the India calendar month a date falls in (1st, 00:00 India time). */
export function indiaMonthStart(date: Date): Date {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS);
}

export const seriesNumber = (prefix: string, fy: string, n: number): string => `${prefix}/${fy}/${String(n).padStart(6, '0')}`;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

/** Straight-line distance scaled up (`routing.roadFactorBp`) to approximate road distance when no routing provider is configured. */
export const estimateRoadKm = (roadFactorBp: number, lat1: number, lng1: number, lat2: number, lng2: number): number =>
  Math.round((haversineKm(lat1, lng1, lat2, lng2) * roadFactorBp) / 10_000);
