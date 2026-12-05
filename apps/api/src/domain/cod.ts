/**
 * Cash on delivery (PRD BKG-13, BKG-14, FLT-4; task L35): money a driver takes at the drop. Two kinds:
 * - the goods' value for the sender (COD), which the operator owes the merchant until it is remitted;
 * - the fare, when the receiver pays it at the drop ("to pay").
 * Pure rules; the service applies them under locks.
 */

/** Trip states in which the driver is at the drop with the goods: the only time money is taken there. */
export const AT_THE_DROP = ['AT_DROP', 'UNLOADED'] as const;

export type DoorMode = 'CASH' | 'UPI';

/** Whether the driver takes money on the order (a cash fare or the goods' value), so the driver cash limit applies. */
export const takesCash = (order: { paymentMode: string; codPaise: number }): boolean => order.paymentMode === 'CASH' || order.codPaise > 0;
export const DOOR_MODES: DoorMode[] = ['CASH', 'UPI'];

/** Why an order's cash on delivery amount cannot be taken, or null. `maxPaise` is the `cash.codMaxPaise` setting. */
export function codAmountProblem(codPaise: number, maxPaise: number): string | null {
  if (!Number.isInteger(codPaise) || codPaise < 0) return 'The cash on delivery amount must be whole paise, zero or more';
  if (codPaise > maxPaise) return `Cash on delivery is limited to ${rupees(maxPaise)} an order`;
  return null;
}

/**
 * What the driver hands over at the hub for a route, counted against what the route's drops took in cash. A count
 * above what is expected is refused (it would be cash with no order behind it); a count below leaves the shortage on
 * the driver, who still holds it.
 */
export function cashUp(expectedPaise: number, countedPaise: number): { ok: true; shortPaise: number } | { ok: false; error: string } {
  if (!Number.isInteger(countedPaise) || countedPaise < 0) return { ok: false, error: 'Count whole paise, zero or more' };
  if (countedPaise > expectedPaise) {
    return { ok: false, error: `The route took ${rupees(expectedPaise)} in cash; ${rupees(countedPaise)} is more than that: hand over any other cash as a deposit` };
  }
  return { ok: true, shortPaise: expectedPaise - countedPaise };
}

/**
 * Splits a handed-over amount over open collections, oldest first, never taking more than each still owes.
 * Returns how much each one takes, in the order given (callers sort them).
 */
export function allocate(amountPaise: number, open: Array<{ id: string; outstandingPaise: number }>): Array<{ id: string; takePaise: number }> {
  let left = amountPaise;
  const out: Array<{ id: string; takePaise: number }> = [];
  for (const c of open) {
    if (left <= 0) break;
    const take = Math.min(left, c.outstandingPaise);
    if (take > 0) out.push({ id: c.id, takePaise: take });
    left -= take;
  }
  return out;
}

export interface RemittanceLine {
  orderNo: string;
  externalRef: string | null;
  collectedAt: Date;
  mode: DoorMode;
  amountPaise: number;
}

const csvCell = (v: string) => {
  // A cell a spreadsheet would run as a formula is quoted with a leading apostrophe.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The remittance statement a merchant reconciles against their own orders. */
export function remittanceCsv(lines: RemittanceLine[]): string {
  const rows = [['Order', 'Store reference', 'Collected on (IST)', 'Mode', 'Amount (Rs)']];
  for (const l of lines) {
    rows.push([l.orderNo, l.externalRef ?? '', istDateTime(l.collectedAt), l.mode, rupeeFigure(l.amountPaise)]);
  }
  rows.push(['Total', '', '', '', rupeeFigure(lines.reduce((s, l) => s + l.amountPaise, 0))]);
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** 12345 paise as "123.45". */
export function rupeeFigure(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const rupees = (paise: number) => `Rs ${rupeeFigure(paise)}`;

const IST_MS = 330 * 60_000;

function istDateTime(d: Date): string {
  return new Date(d.getTime() + IST_MS).toISOString().slice(0, 16).replace('T', ' ');
}
