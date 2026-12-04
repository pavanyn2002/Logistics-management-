/**
 * The dispatch board (apps/api/src/modules/dispatch.ts) and API clients (platform.ts). Pure: what each row offers and
 * how its state reads.
 */

export type DispatchStatus = 'SEARCHING' | 'OFFERED' | 'ASSIGNED' | 'FAILED' | 'STOPPED';
export const DISPATCH_STATUSES: DispatchStatus[] = ['SEARCHING', 'OFFERED', 'ASSIGNED', 'FAILED', 'STOPPED'];
export type OfferStatus = 'OFFERED' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN' | 'FAILED';

/** How often the board refreshes while it is open. */
export const DISPATCH_REFRESH_MS = 5000;

interface DispatchBase {
  id: string;
  orderId: string;
  status: DispatchStatus;
  radiusStep: number;
  offersMade: number;
  startedAt: string;
  nextRunAt: string;
  endedAt: string | null;
  outcome: string | null;
  startedById: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A row of GET /dispatch. */
export interface DispatchRow extends DispatchBase {
  order: { id: string; orderNo: string; serviceType: string; vehicleType: string; pickupAddress: string; reportingAt: string; status: string };
}

export interface DriverOffer {
  id: string;
  driverId: string;
  driverName: string | null;
  vehicleId: string;
  distanceM: number;
  earningPaise: number;
  status: OfferStatus;
  offeredAt: string;
  expiresAt: string;
  respondedAt: string | null;
  note: string | null;
}

/** GET /orders/:id/dispatch. */
export interface DispatchDetail extends DispatchBase {
  offers: DriverOffer[];
}

export const isRunning = (s: DispatchStatus): boolean => s === 'SEARCHING' || s === 'OFFERED';

/** Stop a running search; start again one that ended while its order is still open (the API's start rules). */
export function dispatchActions(d: { status: DispatchStatus; order: { status: string } }): { stop: boolean; restart: boolean } {
  return { stop: isRunning(d.status), restart: !isRunning(d.status) && d.order.status === 'OPEN' };
}

const OUTCOMES: Record<string, string> = {
  ACCEPTED: 'A driver accepted',
  ASSIGNED_BY_STAFF: 'Assigned by staff',
  NO_DRIVER: 'No driver took it in the search time',
  MAX_OFFERS: 'Offered to the most drivers allowed',
  NO_EARNING_RULE: 'No driver earning rule for this vehicle type',
  NO_PICKUP_POSITION: 'The order has no pickup position',
  ORDER_CLOSED: 'The order was cancelled',
  STOPPED: 'Stopped by staff',
  CARRIERS_ONLY: 'Carriers only: handed to the carrier fallback',
};

export const outcomeText = (code: string | null): string => (code ? (OUTCOMES[code] ?? code) : '—');

/** "1.2 km" or "850 m". */
export function distanceText(metres: number): string {
  return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${Math.round(metres)} m`;
}

/** Seconds left on an open offer, never below zero. */
export function secondsLeft(expiresAt: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
}

// ---------- API clients ----------

export const MAX_ACTIVE_KEYS = 5;
export const API_KEY_HEADER = 'X-Api-Key';

export interface ApiKey {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ApiClientRow {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  customer: { id: string; name: string };
  keys: ApiKey[];
}

/** POST /api-clients/:id/keys: the only time the key itself is returned. */
export interface IssuedKey {
  id: string;
  label: string;
  prefix: string;
  createdAt: string;
  key: string;
}

export const activeKeys = (c: Pick<ApiClientRow, 'keys'>): ApiKey[] => c.keys.filter((k) => !k.revokedAt);

/** Why another key cannot be issued now, or null (the API's TOO_MANY_KEYS). */
export function issueKeyBlock(c: Pick<ApiClientRow, 'keys'>): string | null {
  return activeKeys(c).length >= MAX_ACTIVE_KEYS ? `This client already has ${MAX_ACTIVE_KEYS} active keys. Revoke one first.` : null;
}
