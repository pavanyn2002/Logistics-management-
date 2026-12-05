import type { TripStatus } from './tripFlow';

/**
 * Parcel labels (PRD RTS-3; task L31): the driver scans each parcel onto the vehicle at the pickup and off it at the
 * drop. The server is the judge of every scan; these are the rules the trip screen needs around it.
 */
export type ScanStage = 'LOAD' | 'DROP';

export interface Parcel {
  id: string;
  seq: number;
  code: string;
  loadedAt: string | null;
  droppedAt: string | null;
}

export interface ParcelList {
  items: Parcel[];
  progress: { of: number; loaded: number; dropped: number } | null;
}

/** The server takes codes of 3 to 80 characters. */
export const MIN_CODE = 3;
export const MAX_CODE = 80;
/** The same label read again within this time is the camera seeing it twice, not a second scan. */
export const REPEAT_READ_MS = 2_500;

/** Where a trip must be for each scan: at the pickup to load, at the drop (or unloaded) to drop. */
export function scanStage(status: TripStatus): ScanStage | null {
  if (status === 'AT_PICKUP') return 'LOAD';
  if (status === 'AT_DROP' || status === 'UNLOADED') return 'DROP';
  return null;
}

/** A code as scanned or typed: upper case, no spaces (a scanner that types may add a newline). Null when unusable. */
export function normaliseCode(raw: string): string | null {
  const code = raw.trim().toUpperCase().replace(/\s+/g, '');
  return code.length >= MIN_CODE && code.length <= MAX_CODE ? code : null;
}

/** Whether a camera read is a new scan: a different label, or the same one after a pause. */
export function isNewRead(last: { code: string; at: number } | null, code: string, now: number, gapMs = REPEAT_READ_MS): boolean {
  return !last || last.code !== code || now - last.at >= gapMs;
}

/** Whether a parcel has been scanned at the stage. */
export function isScanned(p: Pick<Parcel, 'loadedAt' | 'droppedAt'>, stage: ScanStage): boolean {
  return stage === 'LOAD' ? !!p.loadedAt : !!p.droppedAt;
}

/** Codes still to scan at the stage, in label order; codes saved on the phone waiting for signal count as scanned. */
export function missingCodes(items: readonly Parcel[], stage: ScanStage, queued: readonly string[] = []): string[] {
  const waiting = new Set(queued);
  return [...items].sort((a, b) => a.seq - b.seq).filter((p) => !isScanned(p, stage) && !waiting.has(p.code)).map((p) => p.code);
}

/** The codes a PARCELS_MISSING refusal names, or null for any other error. */
export function missingFromError(err: unknown): string[] | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { code?: unknown; details?: unknown };
  if (e.code !== 'PARCELS_MISSING') return null;
  const missing = typeof e.details === 'object' && e.details !== null ? (e.details as { missing?: unknown }).missing : undefined;
  return Array.isArray(missing) ? missing.filter((c): c is string => typeof c === 'string') : [];
}
