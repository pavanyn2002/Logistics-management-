/** The console's side of maps (task L17): the provider's settings and the live view of trips on the road. */
import { carrierBody, type CarrierForm } from './console';

type Result<B, K extends string> = { body: B; errors: null } | { body: null; errors: Partial<Record<K, string>> };

export interface MapsProviderRow {
  code: string;
  adapterName: string;
  configured: boolean;
  name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  updatedAt?: string;
}

export type MapsForm = Pick<CarrierForm, 'name' | 'enabled' | 'config'>;
export interface MapsBody {
  name?: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

/** A provider's settings: the same rules as a carrier's (masked credentials are typed again), without a secret or PAN. */
export function mapsBody(f: MapsForm): Result<MapsBody, keyof MapsForm> {
  const r = carrierBody({ ...f, webhookSecret: '', pan: '' });
  if (!r.body) return { body: null, errors: r.errors as Partial<Record<keyof MapsForm, string>> };
  return { body: { ...(r.body.name ? { name: r.body.name } : {}), enabled: r.body.enabled, config: r.body.config }, errors: null };
}

export type RiskLevel = 'HIGH' | 'MEDIUM' | 'OK';
export type RiskReason = 'LATE_TO_PICKUP' | 'PAST_DELIVERY' | 'WILL_BE_LATE' | 'STALE_SIGNAL' | 'NO_SIGNAL';

export interface LiveTrip {
  tripId: string;
  tripNo: string;
  status: string;
  orderId: string;
  orderNo: string;
  customer: string;
  vehicleType: string;
  vehicleRegNo: string | null;
  driver: { name: string; phone: string | null } | null;
  position: { lat: number; lng: number; at: string | null } | null;
  pickup: { address: string; lat: number | null; lng: number | null };
  drop: { address: string; lat: number | null; lng: number | null };
  reportingAt: string;
  deliverBy: string | null;
  etaAt: string | null;
  risk: { level: RiskLevel; reasons: RiskReason[] };
  openAlerts: number;
}

export interface LiveView {
  at: string;
  tiles: { url: string; attribution: string };
  trips: LiveTrip[];
}

export const RISK_TEXT: Record<RiskReason, string> = {
  LATE_TO_PICKUP: 'Late to the pickup',
  PAST_DELIVERY: 'Past the delivery time',
  WILL_BE_LATE: 'Will be late, by the road time left',
  STALE_SIGNAL: 'No position for over 10 minutes',
  NO_SIGNAL: 'No position since assigned',
};

/** The badge code for a level, in the console's tones: red, amber, green. */
export const RISK_BADGE: Record<RiskLevel, { code: string; text: string }> = {
  HIGH: { code: 'FAILED', text: 'Late' },
  MEDIUM: { code: 'PENDING', text: 'At risk' },
  OK: { code: 'ACTIVE', text: 'On time' },
};

/** How many trips are at each level, for the page's header. */
export function riskCounts(trips: Pick<LiveTrip, 'risk'>[]): Record<RiskLevel, number> {
  const out: Record<RiskLevel, number> = { HIGH: 0, MEDIUM: 0, OK: 0 };
  for (const t of trips) out[t.risk.level] += 1;
  return out;
}

/** Minutes since a moment, rounded down, for "last seen 4 min ago"; null when never. */
export function minutesAgo(at: string | null, now: Date): number | null {
  if (!at) return null;
  return Math.max(0, Math.floor((now.getTime() - new Date(at).getTime()) / 60_000));
}

/**
 * Whether a map tile address can be used: https, with the {z}, {x} and {y} places a tile server fills. Anything else
 * (an http address, a page, a script) is not loaded.
 */
export function usableTiles(url: string): boolean {
  if (!/^https:\/\/[^\s"'<>]+$/.test(url)) return false;
  return ['{z}', '{x}', '{y}'].every((p) => url.includes(p));
}

/** The trips that have a position to put on the map. */
export const onMap = (trips: LiveTrip[]): (LiveTrip & { position: NonNullable<LiveTrip['position']> })[] =>
  trips.filter((t): t is LiveTrip & { position: NonNullable<LiveTrip['position']> } => t.position != null);

/** A trip's label on the map, as plain text (it is shown as a text node, never as HTML). */
export function tripLabel(t: Pick<LiveTrip, 'tripNo' | 'vehicleRegNo' | 'vehicleType' | 'driver'>): string {
  return `${t.tripNo} · ${t.vehicleRegNo ?? t.vehicleType}${t.driver ? ` · ${t.driver.name}` : ''}`;
}

/** Text made safe for a place that takes HTML (Leaflet's attribution line). */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
