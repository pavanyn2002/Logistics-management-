import type { GstMode, RateBasis, TdsCategory } from '@prisma/client';

/** All amounts are integer paise. Rates are basis points (100 bps = 1%). */

export const applyBps = (amountPaise: number, bps: number): number => Math.round((amountPaise * bps) / 10_000);

export interface TdsRates {
  individualBps: number;
  otherBps: number;
  noPanBps: number;
}

/** No TDS on a payment up to the first amount, unless the payee's year total goes over the second (PRD TAX-2). */
export interface TdsThresholds {
  perPaymentPaise: number;
  annualPaise: number;
}

/** What this payee was already paid this financial year, from approved settlements. */
export interface TdsHistory {
  /** Gross of every earlier approved settlement this year. */
  priorGrossPaise: number;
  /** Earlier amounts left untaxed under the thresholds and not yet caught up. */
  pendingUntaxedPaise: number;
}

export type TdsReason = 'NIL' | 'DECLARATION' | 'BELOW_THRESHOLD' | 'RATE' | 'NO_PAN';

export interface TdsInput {
  basePaise: number;
  category: TdsCategory;
  /** Supplier gave a valid "ten or fewer goods vehicles" declaration. */
  exempt: boolean;
  declarationValidUntil: Date | null;
  hasPan: boolean;
  rates: TdsRates;
  asOf: Date;
  /** Without thresholds every payment is taxed (release 0 behaviour). */
  thresholds?: TdsThresholds;
  history?: TdsHistory;
}

export interface TdsResult {
  rateBps: number;
  tdsPaise: number;
  /** The amount TDS was worked out on: this payment plus any earlier untaxed amounts caught up. */
  taxedPaise: number;
  catchUpPaise: number;
  reason: TdsReason;
}

/**
 * TDS on a payment to a transporter. Order of the rules: a valid "ten or fewer goods carriages" declaration with PAN
 * means none; then the thresholds; then the rate (the no-PAN rate without a PAN). When the year total first goes
 * over the annual threshold, the earlier payments left untaxed under it are taxed too (the catch-up).
 */
export function computeTds(input: TdsInput): TdsResult {
  const none = (reason: TdsReason): TdsResult => ({ rateBps: 0, tdsPaise: 0, taxedPaise: 0, catchUpPaise: 0, reason });
  if (input.basePaise <= 0) return none('NIL');
  const declared = input.exempt && (!input.declarationValidUntil || input.declarationValidUntil.getTime() >= input.asOf.getTime());
  if (input.hasPan && declared) return none('DECLARATION');

  const prior = input.history?.priorGrossPaise ?? 0;
  const overYear = !!input.thresholds && prior + input.basePaise > input.thresholds.annualPaise;
  if (input.thresholds && input.basePaise <= input.thresholds.perPaymentPaise && !overYear) return none('BELOW_THRESHOLD');

  const rateBps = !input.hasPan ? input.rates.noPanBps : input.category === 'INDIVIDUAL_HUF' ? input.rates.individualBps : input.rates.otherBps;
  const catchUpPaise = overYear ? Math.max(0, input.history?.pendingUntaxedPaise ?? 0) : 0;
  const taxedPaise = input.basePaise + catchUpPaise;
  return { rateBps, tdsPaise: applyBps(taxedPaise, rateBps), taxedPaise, catchUpPaise, reason: input.hasPan ? 'RATE' : 'NO_PAN' };
}

export interface SettlementInput {
  hirePaise: number;
  additionsPaise: number;
  deductionsPaise: number;
  advancesPaise: number;
  tds: Omit<TdsInput, 'basePaise'>;
  /** Cash the driver collected on this trip and still holds (PRD PAY-1); netted against what is left to pay. */
  cashHeldPaise?: number;
}

export interface SettlementResult {
  hirePaise: number;
  additionsPaise: number;
  deductionsPaise: number;
  advancesPaise: number;
  grossPaise: number;
  tdsRateBps: number;
  tdsPaise: number;
  tdsTaxedPaise: number;
  tdsCatchUpPaise: number;
  tdsReason: TdsReason;
  /** The driver's cash taken off the payment: never more than is left to pay, so it never creates a recoverable. */
  cashNettedPaise: number;
  /** Negative means the supplier owes us (advances exceeded what was earned). */
  netPayablePaise: number;
}

export function computeSettlement(input: SettlementInput): SettlementResult {
  const grossPaise = Math.max(0, input.hirePaise + input.additionsPaise - input.deductionsPaise);
  const tds = computeTds({ ...input.tds, basePaise: grossPaise });
  const beforeCash = grossPaise - tds.tdsPaise - input.advancesPaise;
  const cashNettedPaise = Math.min(Math.max(0, input.cashHeldPaise ?? 0), Math.max(0, beforeCash));
  return {
    hirePaise: input.hirePaise,
    additionsPaise: input.additionsPaise,
    deductionsPaise: input.deductionsPaise,
    advancesPaise: input.advancesPaise,
    grossPaise,
    tdsRateBps: tds.rateBps,
    tdsPaise: tds.tdsPaise,
    tdsTaxedPaise: tds.taxedPaise,
    tdsCatchUpPaise: tds.catchUpPaise,
    tdsReason: tds.reason,
    cashNettedPaise,
    netPayablePaise: beforeCash - cashNettedPaise,
  };
}

export interface GstInput {
  taxablePaise: number;
  mode: GstMode;
  /** Rate we charge when we bill GST ourselves (forward charge). */
  forwardRateBps: number;
  ourStateCode: string;
  customerStateCode: string | null;
}

export interface GstResult {
  rateBps: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

export function computeGst(input: GstInput): GstResult {
  if (input.mode === 'RCM') {
    // Recipient pays the tax; the invoice shows none.
    return { rateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: input.taxablePaise };
  }
  const sameState = !!input.customerStateCode && input.customerStateCode === input.ourStateCode;
  if (sameState) {
    const half = applyBps(input.taxablePaise, input.forwardRateBps / 2);
    return { rateBps: input.forwardRateBps, cgstPaise: half, sgstPaise: half, igstPaise: 0, totalPaise: input.taxablePaise + 2 * half };
  }
  const igst = applyBps(input.taxablePaise, input.forwardRateBps);
  return { rateBps: input.forwardRateBps, cgstPaise: 0, sgstPaise: 0, igstPaise: igst, totalPaise: input.taxablePaise + igst };
}

export function lanePricePaise(basis: RateBasis, ratePaise: number, weightKg: number, distanceKm: number | null): number | null {
  if (basis === 'PER_TRIP') return ratePaise;
  if (basis === 'PER_TONNE') return Math.round((ratePaise * weightKg) / 1000);
  if (distanceKm == null) return null;
  return ratePaise * distanceKm;
}

/** A total split into n whole-paise shares that add up to it, the remainder on the first shares. */
export function splitPaise(total: number, n: number): number[] {
  if (!Number.isInteger(total) || !Number.isInteger(n) || n < 1 || total < 0) throw new RangeError(`Cannot split ${total} into ${n}`);
  const base = Math.floor(total / n);
  const rest = total - base * n;
  return Array.from({ length: n }, (_v, i) => base + (i < rest ? 1 : 0));
}

/**
 * Shares an amount out over existing amounts, in whole paise (the first get the odd paise): each keeps what it had and
 * gains its share, so a trip priced by a rule or changed by hand keeps its difference. Unchanged when there are none.
 */
export function shareOutPaise(amount: number, amounts: readonly number[]): number[] {
  if (amounts.length === 0) return [];
  const shares = splitPaise(amount, amounts.length);
  return amounts.map((a, i) => a + shares[i]);
}

/** The sum of amounts in paise. */
export const sumPaise = (amounts: readonly number[]): number => amounts.reduce((sum, a) => sum + a, 0);

/** An average in whole paise: a total over a count of units, rounded half up (a report's cost per drop). */
export function perUnitPaise(total: number, units: number): number {
  if (!Number.isInteger(total) || !Number.isInteger(units) || units < 1) throw new RangeError(`Cannot share ${total} over ${units}`);
  return Math.round(total / units);
}

/**
 * Paise as rupees in a message to a person: "Rs 1,25,000", or "Rs 1,250.50" with the paise in full when there are any
 * (Indian grouping, whole-number arithmetic). People never read an amount in paise.
 */
export function rupeesText(paise: number): string {
  const abs = Math.abs(Math.round(paise));
  const whole = String(Math.floor(abs / 100));
  const grouped = whole.length <= 3 ? whole : `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}`;
  const rest = abs % 100;
  return `${paise < 0 ? '-' : ''}Rs ${grouped}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}
