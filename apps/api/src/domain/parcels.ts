/**
 * Parcels and their labels (PRD RTS-3; task L31), as pure functions: each parcel of an order gets a label whose barcode
 * (Code 128) is the order number and the parcel's number; the driver scans each one onto the vehicle and off it at the
 * drop, and a parcel not scanned is flagged.
 */

export type ScanStage = 'LOAD' | 'DROP';

export interface ParcelRef {
  seq: number;
  code: string;
  loadedAt: Date | null;
  droppedAt: Date | null;
}

/** Characters a label's code may hold: what Code 128 set B prints and a phone keyboard types. */
const CODE_CHARS = /[^A-Z0-9-]/g;

/** The label code of an order's parcel: `ORD-2026-27-000123-2` for its second parcel. */
export function parcelCode(orderNo: string, seq: number): string {
  return `${orderNo.toUpperCase().replace(CODE_CHARS, '-')}-${seq}`;
}

/** A code as scanned or typed: upper case, without spaces; a scanner may add a newline or prefix nothing else. */
export function normaliseCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

/** The parcels not yet scanned at a stage: at loading, those not loaded; at the drop, those not dropped. */
export function missingAt(parcels: readonly ParcelRef[], stage: ScanStage): ParcelRef[] {
  return parcels.filter((p) => (stage === 'LOAD' ? !p.loadedAt : !p.droppedAt)).sort((a, b) => a.seq - b.seq);
}

/** The parcel numbers to add so an order has one label per package; parcels never go away once made. */
export function seqsToAdd(packages: number, existing: readonly number[]): number[] {
  const have = new Set(existing);
  return Array.from({ length: Math.max(0, packages) }, (_v, i) => i + 1).filter((s) => !have.has(s));
}

/** How far along an order's parcels are, for a stop: none when it has no labels. */
export function parcelProgress(parcels: readonly Pick<ParcelRef, 'loadedAt' | 'droppedAt'>[]): { of: number; loaded: number; dropped: number } | null {
  if (!parcels.length) return null;
  return { of: parcels.length, loaded: parcels.filter((p) => p.loadedAt).length, dropped: parcels.filter((p) => p.droppedAt).length };
}

/** The highest number of labels one order may have: the most packages an order takes. */
export const MAX_PARCELS = 500;
