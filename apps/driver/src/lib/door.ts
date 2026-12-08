/** Money the driver takes at the door (PRD BKG-13, BKG-14; task L35): the goods' value, and the fare when the receiver pays it. */
import type { TripStatus } from './tripFlow';

export type DoorMode = 'CASH' | 'UPI';

export interface TripCod {
  codPaise: number;
  collection: { amountPaise: number; mode: DoorMode; collectedAt: string } | null;
}

export interface TripFare {
  paymentMode: string;
  toCollectPaise: number | null;
  atDrop?: boolean;
  collection: { amountPaise: number; mode?: DoorMode; collectedAt: string } | null;
}

/**
 * The server already holds this payment: an earlier try got through and only its answer was lost on the way back. The
 * payment is taken, so the screen shows it as taken instead of an error and a button that can only fail again.
 */
export const alreadyTaken = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ALREADY_COLLECTED';

/** Trip states in which the driver is at the drop with the goods. */
export const AT_DROP: readonly TripStatus[] = ['AT_DROP', 'UNLOADED'];
/** Trip states in which any door payment can be taken (a cash fare the sender pays, once the goods are loaded). */
export const DOOR_LIVE: readonly TripStatus[] = ['LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED'];

export interface DoorDue {
  /** The goods' value still to take; only at the drop. */
  codPaise: number;
  /** The fare still to take now: at the drop when the receiver pays it, from the pickup on when the sender does. */
  farePaise: number;
  /** Money that waits for the drop, shown before the driver gets there. */
  laterPaise: number;
}

/** What the driver takes now, and what waits for the drop, for a trip in `status`. */
export function doorDue(status: TripStatus, cod: TripCod | null, fare: TripFare | null): DoorDue {
  if (!DOOR_LIVE.includes(status)) return { codPaise: 0, farePaise: 0, laterPaise: 0 };
  const atDrop = AT_DROP.includes(status);
  const codOpen = cod && cod.codPaise > 0 && !cod.collection ? cod.codPaise : 0;
  const fareOpen = fare && fare.paymentMode === 'CASH' && fare.toCollectPaise && !fare.collection ? fare.toCollectPaise : 0;
  const fareWaits = !!fare?.atDrop;
  return {
    codPaise: atDrop ? codOpen : 0,
    farePaise: atDrop || !fareWaits ? fareOpen : 0,
    laterPaise: atDrop ? 0 : codOpen + (fareWaits ? fareOpen : 0),
  };
}

/**
 * Cash the driver took at the drop and can hand back if the receiver refuses the goods after paying (a UPI payment is
 * refunded by the office): the API paths to record it on.
 */
export function giveBackPaths(status: TripStatus, tripId: string, cod: TripCod | null, fare: TripFare | null): string[] {
  if (!AT_DROP.includes(status)) return [];
  const paths: string[] = [];
  if (cod?.collection && cod.collection.mode === 'CASH') paths.push(`/trips/${tripId}/cod/refund`);
  if (fare?.atDrop && fare.collection && fare.collection.mode !== 'UPI') paths.push(`/trips/${tripId}/cash/refund`);
  return paths;
}

/** A UPI reference as the server takes it: 6 to 35 letters and digits, spaces dropped; null when it will not do. */
export function upiReference(raw: string): string | null {
  const v = raw.replace(/\s/g, '');
  return /^[A-Za-z0-9]{6,35}$/.test(v) ? v : null;
}

/** 12345 paise as "₹123.45". */
export function rupees(paise: number): string {
  return `₹${Math.floor(paise / 100).toLocaleString('en-IN')}.${String(paise % 100).padStart(2, '0')}`;
}
