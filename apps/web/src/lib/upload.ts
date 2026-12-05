/** Sheet upload of a day's orders (PRD CHN-7, STF-6; task L33): what the console shows of the server's answer. */

export type RowStatus = 'CREATED' | 'READY' | 'EXISTS' | 'ERROR';
export interface RowResult { line: number; reference: string | null; status: RowStatus; orderNo?: string; errors?: string[] }
export interface UploadResult { dryRun: boolean; rows: RowResult[]; created: number; ready: number; existing: number; errors: number }

export const ROW_TEXT: Record<RowStatus, string> = { CREATED: 'Created', READY: 'Ready', EXISTS: 'Already uploaded', ERROR: 'Not taken' };
export const ROW_BADGE: Record<RowStatus, string> = { CREATED: 'ACTIVE', READY: 'OPEN', EXISTS: 'CLOSED', ERROR: 'FAILED' };

/** Most characters the server takes in one sheet. */
export const MAX_SHEET_CHARS = 240_000;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line saying what the check or the upload did. */
export function uploadSummary(r: UploadResult): string {
  const parts = r.dryRun
    ? [plural(r.ready, 'row') + ' ready', r.existing ? `${r.existing} already uploaded` : '', r.errors ? plural(r.errors, 'row') + ' to fix' : '']
    : [plural(r.created, 'order') + ' created', r.existing ? `${r.existing} already uploaded` : '', r.errors ? plural(r.errors, 'row') + ' not taken' : ''];
  return parts.filter(Boolean).join(', ');
}

/** Why a file cannot be sent, or undefined. */
export function sheetFileError(file: { name: string; size: number } | null): string | undefined {
  if (!file) return 'Choose the sheet (a .csv file)';
  if (!/\.csv$/i.test(file.name)) return 'Save the sheet as CSV (comma-separated) and choose that file';
  if (file.size > MAX_SHEET_CHARS) return 'The sheet is too big: split it into sheets of up to 500 orders';
  return undefined;
}

/** Largest request the server reads (its JSON body limit is 256 KB), with room for the other fields. */
export const MAX_REQUEST_BYTES = 255_000;

/**
 * Why a sheet's text cannot be sent, or undefined: quotes and line breaks grow when the text is put in the request, so a
 * file under the size limit can still be too big to send (review of L33).
 */
export function sheetTextError(text: string): string | undefined {
  if (text.length > MAX_SHEET_CHARS || new TextEncoder().encode(JSON.stringify(text)).length > MAX_REQUEST_BYTES) {
    return 'The sheet is too big: split it into sheets of up to 500 orders';
  }
  return undefined;
}

/** The rows to fix, in a form staff can copy back to whoever made the sheet. */
export const errorReport = (rows: readonly RowResult[]): string =>
  rows.filter((r) => r.status === 'ERROR').map((r) => `Line ${r.line}${r.reference ? ` (${r.reference})` : ''}: ${(r.errors ?? []).join('; ')}`).join('\n');
