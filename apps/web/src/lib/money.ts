/** Money is integer paise everywhere. People type rupees; these helpers convert without floating-point drift. */

export const MAX_PAISE = 2_000_000_000;

/** 12500000 -> "1,25,00,000" (lakh / crore grouping). */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

/** 12500000 paise -> "₹1,25,000.00". Missing values render as a dash. */
export function formatPaise(paise: number | null | undefined): string {
  if (paise == null || !Number.isFinite(paise)) return '—';
  const rounded = Math.round(paise);
  const abs = Math.abs(rounded);
  const rupees = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, '0');
  return `${rounded < 0 ? '-' : ''}₹${groupIndian(String(rupees))}.${rest}`;
}

/** Whole rupees with Indian grouping, e.g. declared goods value. */
export function formatRupees(rupees: number | null | undefined): string {
  if (rupees == null || !Number.isFinite(rupees)) return '—';
  const rounded = Math.round(rupees);
  return `${rounded < 0 ? '-' : ''}₹${groupIndian(String(Math.abs(rounded)))}`;
}

const PLAIN = /^\d+(\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(,\d{2,3})+(\.\d{1,2})?$/;

/**
 * Rupees as typed ("1250", "1,25,000.50", "₹ 99.9") to paise.
 * Returns null for anything that is not a plain non-negative amount with at most two decimals.
 */
export function parseRupees(input: string): number | null {
  const s = input.trim().replace(/^₹\s*/, '');
  if (!PLAIN.test(s) && !GROUPED.test(s)) return null;
  const [whole = '0', frac = ''] = s.replace(/,/g, '').split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Validation message for a rupee amount field, or null when it is acceptable to the API (1 paisa .. MAX_PAISE). */
export function rupeesError(input: string, opts: { required?: boolean } = {}): string | null {
  if (!input.trim()) return opts.required === false ? null : 'Enter an amount';
  const paise = parseRupees(input);
  if (paise == null) return 'Enter a valid amount in rupees, e.g. 12500 or 12500.50';
  if (paise < 1) return 'Amount must be more than zero';
  if (paise > MAX_PAISE) return `Amount cannot exceed ${formatPaise(MAX_PAISE)}`;
  return null;
}

/** Paise to the plain string used to pre-fill an input: 125050 -> "1250.50", 125000 -> "1250". */
export function paiseToInput(paise: number): string {
  const abs = Math.abs(Math.round(paise));
  const rest = abs % 100;
  return `${paise < 0 ? '-' : ''}${Math.floor(abs / 100)}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`;
}

/** Basis points to a percentage string: 250 -> "2.5". */
export function bpsToPercent(bps: number): string {
  return String(bps / 100);
}

/** "2.5" -> 250. Returns null unless it is 0–100 with at most two decimals. */
export function percentToBps(input: string): number | null {
  const s = input.trim().replace(/%$/, '').trim();
  if (!PLAIN.test(s)) return null;
  const [whole = '0', frac = ''] = s.split('.');
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return bps <= 10_000 ? bps : null;
}
