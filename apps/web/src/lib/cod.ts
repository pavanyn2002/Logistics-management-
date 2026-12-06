/** Cash on delivery (PRD BKG-13, BKG-14, FLT-4; task L35): shapes and checks the console and driver screens share. */

export type DoorMode = 'CASH' | 'UPI';
export type RemittanceStatus = 'DRAFT' | 'PAID' | 'CANCELLED';

export interface CodDue {
  customer: { id: string; name: string | null };
  readyPaise: number;
  readyCount: number;
  withDriversPaise: number;
  /** UPI taken at drops and not yet found on the bank statement: not paid on until it is. */
  upiToConfirmPaise: number;
}

export interface UpiToConfirm {
  id: string;
  amountPaise: number;
  reference: string;
  collectedAt: string;
  order: { orderNo: string };
  trip: { tripNo: string };
}

export interface Remittance {
  id: string;
  remittanceNo: string;
  customerId: string;
  customer: { id: string; name: string };
  status: RemittanceStatus;
  /** What is paid: the COD collected less the invoices taken off it (task L44). */
  totalPaise: number;
  codPaise: number;
  nettedPaise: number;
  reference: string | null;
  createdAt: string;
  paidAt: string | null;
}

/** Whether a merchant's unpaid delivery invoices come off its COD statements (task L44). */
export type CodNetting = 'DEFAULT' | 'ON' | 'OFF';
export const NETTING_OPTIONS: { value: CodNetting; label: string }[] = [
  { value: 'DEFAULT', label: 'As the cash settings say' },
  { value: 'ON', label: 'Always take its invoices off' },
  { value: 'OFF', label: 'Never: it pays its invoices itself' },
];

export interface RouteCash {
  route: { id: string; routeNo: string; driver: { id: string; name: string | null } | null };
  lines: Array<{ kind: 'COD' | 'FARE'; id: string; outstandingPaise: number; collectedAt: string; tripNo: string }>;
  expectedPaise: number;
  cashUp: { id: string; amountPaise: number; expectedPaise: number | null; shortPaise: number | null; note: string | null; createdAt: string } | null;
}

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

/** As the server checks a UPI reference: 6 to 35 letters and digits, spaces ignored. */
export function upiRefError(raw: string): string | undefined {
  const v = raw.replace(/\s/g, '');
  if (!v) return 'Enter the UPI reference shown on the receiver\'s app';
  return /^[A-Za-z0-9]{6,35}$/.test(v) ? undefined : 'A UPI reference is 6 to 35 letters and digits';
}

/** As the server checks a bank transfer reference (UTR). */
export function utrError(raw: string): string | undefined {
  return /^[A-Za-z0-9-]{6,40}$/.test(raw.trim()) ? undefined : 'The bank reference (UTR) is 6 to 40 letters, digits or dashes';
}

/** What the driver still has to take at the drop before the proof of delivery, in paise (goods first, then the fare). */
export function stillToTake(cod: TripCod | undefined, fare: TripFare | undefined): { codPaise: number; farePaise: number } {
  const codPaise = cod && cod.codPaise > 0 && !cod.collection ? cod.codPaise : 0;
  const farePaise = fare && fare.atDrop && fare.toCollectPaise && !fare.collection ? fare.toCollectPaise : 0;
  return { codPaise, farePaise };
}

export interface OrderCod {
  amountPaise: number;
  mode: DoorMode;
  outstandingPaise: number;
  remittance: { remittanceNo: string; status: RemittanceStatus } | null;
}

/** Where an order's cash on delivery stands, for its page: not taken, with the driver, ready, on a statement, or paid. */
export function codText(c: OrderCod | null | undefined): string {
  if (!c) return 'to take at the drop';
  const how = c.mode === 'UPI' ? 'by UPI' : 'in cash';
  if (c.remittance && c.remittance.status === 'PAID') return `taken ${how}; paid on to the customer on ${c.remittance.remittanceNo}`;
  if (c.remittance && c.remittance.status === 'DRAFT') return `taken ${how}; on statement ${c.remittance.remittanceNo}, not yet paid`;
  if (c.outstandingPaise > 0) return `taken ${how}; still with the driver until the route's cash is counted in`;
  return `taken ${how}; ready to pay on to the customer`;
}
