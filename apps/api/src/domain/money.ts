import type { GstMode, RateBasis, TdsCategory } from '@prisma/client';

/** All amounts are integer paise. Rates are basis points (100 bps = 1%). */

export const applyBps = (amountPaise: number, bps: number): number => Math.round((amountPaise * bps) / 10_000);

export interface TdsRates {
  individualBps: number;
  otherBps: number;
  noPanBps: number;
}

export interface TdsInput {
  basePaise: number;
  category: TdsCategory;
  /** Supplier gave a valid "ten or fewer goods vehicles" declaration. */
  exempt: boolean;
  declarationValidUntil: Date | null;
  hasPan: boolean;
  rates: TdsRates;
  asOf: Date;
}

export function computeTds(input: TdsInput): { rateBps: number; tdsPaise: number } {
  if (input.basePaise <= 0) return { rateBps: 0, tdsPaise: 0 };
  let rateBps: number;
  if (!input.hasPan) {
    rateBps = input.rates.noPanBps;
  } else if (input.exempt && (!input.declarationValidUntil || input.declarationValidUntil.getTime() >= input.asOf.getTime())) {
    rateBps = 0;
  } else {
    rateBps = input.category === 'INDIVIDUAL_HUF' ? input.rates.individualBps : input.rates.otherBps;
  }
  return { rateBps, tdsPaise: applyBps(input.basePaise, rateBps) };
}

export interface SettlementInput {
  hirePaise: number;
  additionsPaise: number;
  deductionsPaise: number;
  advancesPaise: number;
  tds: Omit<TdsInput, 'basePaise'>;
}

export interface SettlementResult {
  hirePaise: number;
  additionsPaise: number;
  deductionsPaise: number;
  advancesPaise: number;
  grossPaise: number;
  tdsRateBps: number;
  tdsPaise: number;
  /** Negative means the supplier owes us (advances exceeded what was earned). */
  netPayablePaise: number;
}

export function computeSettlement(input: SettlementInput): SettlementResult {
  const grossPaise = Math.max(0, input.hirePaise + input.additionsPaise - input.deductionsPaise);
  const { rateBps, tdsPaise } = computeTds({ ...input.tds, basePaise: grossPaise });
  return {
    hirePaise: input.hirePaise,
    additionsPaise: input.additionsPaise,
    deductionsPaise: input.deductionsPaise,
    advancesPaise: input.advancesPaise,
    grossPaise,
    tdsRateBps: rateBps,
    tdsPaise,
    netPayablePaise: grossPaise - tdsPaise - input.advancesPaise,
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
