/**
 * Order sheets (PRD CHN-7, STF-6; task L33): a day's orders as a CSV file, one order per row, read with row-level
 * errors. Staff check a sheet first, then create its orders; a row's reference makes uploading the same sheet again safe.
 */
import { localInstant } from './slots';

/** The columns a sheet may have. Starred ones are needed on every row; the rest as the row needs them. */
export const SHEET_COLUMNS = [
  'reference*', 'hubCode', 'slotDate', 'slotStart', 'pickupAt', 'serviceType',
  'pickupName', 'pickupAddress', 'pickupCity', 'pickupState', 'pickupPincode',
  'dropName*', 'dropAddress*', 'dropCity*', 'dropState*', 'dropPincode', 'dropLat', 'dropLng', 'receiverPhone',
  'material*', 'weightKg*', 'packages', 'volumeL', 'vehicleType*', 'declaredValueRupees', 'priceRupees', 'paymentMode',
  'codRupees', 'receiverPays', 'distanceKm', 'helpers', 'notes',
] as const;

const NAMES = SHEET_COLUMNS.map((c) => c.replace('*', ''));
const REQUIRED = SHEET_COLUMNS.filter((c) => c.endsWith('*')).map((c) => c.replace('*', ''));
const BY_LOWER = new Map(NAMES.map((n) => [n.toLowerCase(), n]));

/** Most rows one sheet may hold. */
export const MAX_SHEET_ROWS = 500;
/** The reference: the merchant's own order number. Same form as a platform's externalRef. */
export const SHEET_REF = /^[A-Za-z0-9._:-]{1,100}$/;

/** RFC 4180 CSV: quoted fields with doubled quotes, commas and line breaks inside quotes, CRLF or LF, a leading BOM. */
export function parseCsv(text: string): { ok: true; rows: string[][] } | { ok: false; message: string } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === '') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(field); field = '';
      rows.push(row); row = [];
      i += ch === '\r' && src[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += ch; i++;
  }
  if (quoted) return { ok: false, message: 'A quoted field is not closed' };
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // Blank lines (a trailing newline, a gap) are no rows.
  return { ok: true, rows: rows.filter((r) => r.some((v) => v.trim() !== '')) };
}

export interface SheetRow { line: number; values: Record<string, string> }

/** The header and rows of a sheet, or why it cannot be read at all. Rows keep their line number for the errors. */
export function readSheet(text: string, maxRows = MAX_SHEET_ROWS): { ok: true; rows: SheetRow[] } | { ok: false; message: string } {
  const parsed = parseCsv(text);
  if (!parsed.ok) return parsed;
  const [header, ...body] = parsed.rows;
  if (!header) return { ok: false, message: 'The sheet is empty' };
  const columns = header.map((h) => BY_LOWER.get(h.trim().toLowerCase()) ?? null);
  const unknown = header.filter((_, i) => columns[i] === null).map((h) => h.trim() || '(blank)');
  if (unknown.length) return { ok: false, message: `Unknown column(s): ${unknown.join(', ')}. The columns are: ${NAMES.join(', ')}` };
  const twice = columns.filter((c, i) => columns.indexOf(c) !== i);
  if (twice.length) return { ok: false, message: `Column(s) given twice: ${[...new Set(twice)].join(', ')}` };
  const missing = REQUIRED.filter((c) => !columns.includes(c));
  if (missing.length) return { ok: false, message: `Missing column(s): ${missing.join(', ')}` };
  if (body.length === 0) return { ok: false, message: 'The sheet has no orders under its header' };
  if (body.length > maxRows) return { ok: false, message: `A sheet holds at most ${maxRows} orders; this one has ${body.length}` };
  return {
    ok: true,
    rows: body.map((cells, n) => ({
      line: n + 2,
      values: Object.fromEntries(columns.map((c, i) => [c as string, (cells[i] ?? '').trim()]).filter(([, v]) => v !== '')),
    })),
  };
}

/** Rupees as typed ("1250", "1250.5", "1,250.50") to paise, without floating point; null when it is not an amount. */
export function rupeesToPaise(text: string): number | null {
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text.replace(/,/g, ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** A slot asked for by its day and start time, resolved against the hub's slots by the caller. */
export interface SlotAsk { date: string; startMin: number }

/**
 * A row's order fields, in the shape the order form takes (numbers as numbers, the price in paise), or what is wrong
 * with it. The pickup comes from the hub when the row names one; the reporting time from the slot when it names one.
 */
export function rowFields(values: Record<string, string>): { ok: true; reference: string; fields: Record<string, unknown>; slot: SlotAsk | null } | { ok: false; reference: string | null; errors: string[] } {
  const errors: string[] = [];
  const v = values;
  const reference = v.reference ?? '';
  if (!SHEET_REF.test(reference)) errors.push('reference: 1 to 100 letters, digits and . _ : -');
  for (const c of REQUIRED) if (!v[c]) errors.push(`${c}: needed on every row`);

  const fields: Record<string, unknown> = {};
  const copy = ['hubCode', 'serviceType', 'pickupName', 'pickupAddress', 'pickupCity', 'pickupState', 'pickupPincode', 'dropName', 'dropAddress', 'dropCity', 'dropState', 'dropPincode', 'material', 'vehicleType', 'paymentMode', 'notes'];
  for (const c of copy) if (v[c] !== undefined) fields[c] = v[c];
  if (v.receiverPhone !== undefined) fields.consigneePhone = v.receiverPhone;
  for (const c of ['weightKg', 'packages', 'volumeL', 'declaredValueRupees', 'distanceKm', 'helpers']) {
    if (v[c] === undefined) continue;
    if (!/^\d{1,10}$/.test(v[c])) errors.push(`${c}: a whole number`);
    else fields[c] = Number(v[c]);
  }
  for (const c of ['dropLat', 'dropLng']) {
    if (v[c] === undefined) continue;
    if (!/^-?\d{1,3}(\.\d{1,8})?$/.test(v[c])) errors.push(`${c}: a number such as 12.9716`);
    else fields[c] = Number(v[c]);
  }
  if (v.priceRupees !== undefined) {
    const paise = rupeesToPaise(v.priceRupees);
    if (paise == null || paise < 1) errors.push('priceRupees: an amount such as 450 or 450.50');
    else fields.pricePaise = paise;
  }
  // Cash on delivery for the goods (PRD BKG-13), and the receiver paying the fare at the drop (PRD BKG-14).
  if (v.codRupees !== undefined) {
    const paise = rupeesToPaise(v.codRupees);
    if (paise == null) errors.push('codRupees: the amount to collect for the goods, such as 1499 or 1499.50');
    else fields.codPaise = paise;
  }
  if (v.receiverPays !== undefined) {
    const yes = /^(yes|y|true|1)$/i.test(v.receiverPays);
    if (!yes && !/^(no|n|false|0)$/i.test(v.receiverPays)) errors.push('receiverPays: yes or no');
    else fields.fareAtDrop = yes;
  }
  if (fields.serviceType === undefined && v.hubCode) fields.serviceType = 'CITY_SCHEDULED';

  let slot: SlotAsk | null = null;
  if (v.slotDate || v.slotStart) {
    const t = TIME.exec(v.slotStart ?? '');
    if (!v.hubCode) errors.push('slotDate, slotStart: a slot is a hub\'s: give hubCode too');
    if (!DATE.test(v.slotDate ?? '') || !t) errors.push('slotDate, slotStart: both, as YYYY-MM-DD and HH:MM');
    else slot = { date: v.slotDate!, startMin: Number(t[1]) * 60 + Number(t[2]) };
    if (v.pickupAt) errors.push('pickupAt: leave it empty when the row names a slot');
  } else if (v.pickupAt) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/.exec(v.pickupAt);
    if (!m) errors.push('pickupAt: YYYY-MM-DD HH:MM, local time');
    else {
      try {
        fields.reportingAt = localInstant(m[1], Number(m[2]) * 60 + Number(m[3])).toISOString();
      } catch {
        errors.push(`pickupAt: ${m[1]} is not a date`);
      }
    }
  } else {
    errors.push('pickupAt: needed when the row names no slot (YYYY-MM-DD HH:MM)');
  }
  if (errors.length) return { ok: false, reference: reference || null, errors };
  return { ok: true, reference, fields, slot };
}

/** The header line of a blank sheet, for staff to fill in. */
export const sheetTemplate = (): string => `${NAMES.join(',')}\r\n`;
