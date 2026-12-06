/**
 * The settings editor's fields (staff Settings screen): which input a setting takes, how its stored value shows, and
 * how what was typed turns back into the stored value. Mirrors the API's checks (`src/domain/settings.ts`).
 */
import { bpsToPercent, paiseToInput, parseRupees, percentToBps } from './money';
import type { SettingValue } from './types';

export type FieldKind = 'bool' | 'text' | 'percent' | 'rupees' | 'number' | 'list' | 'words';

/** List settings that hold words, not numbers (the API's `STRING_LIST_SETTINGS`). */
export const WORD_LIST_SETTINGS = new Set(['bookingRules.restrictedWords', 'approvals.approverRoles', 'approvals.settingKeys']);
/** Text settings the API lets run past the usual 300 characters. */
const TEXT_MAX: Record<string, number> = { 'gig.disputeCommittee': 500, 'gig.boardContact': 500 };
export const textMax = (group: string, key: string): number => TEXT_MAX[`${group}.${key}`] ?? 300;

export function kindOf(group: string, key: string, value: SettingValue): FieldKind {
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'string') return 'text';
  if (Array.isArray(value)) return WORD_LIST_SETTINGS.has(`${group}.${key}`) ? 'words' : 'list';
  if (key.endsWith('Bps')) return 'percent';
  if (key.endsWith('Paise')) return 'rupees';
  return 'number';
}

export function toInput(kind: FieldKind, value: SettingValue): string | boolean {
  if (kind === 'bool') return value === true;
  if (kind === 'percent') return bpsToPercent(Number(value));
  if (kind === 'rupees') return paiseToInput(Number(value));
  if (kind === 'list' || kind === 'words') return (value as (number | string)[]).join(', ');
  return String(value);
}

/** Converts what was typed back to the stored type, or says why it is not acceptable. Every number is whole. */
export function fromInput(kind: FieldKind, raw: string | boolean): { value: SettingValue } | { error: string } {
  if (kind === 'bool') return { value: raw === true };
  const s = String(raw).trim();
  if (kind === 'text') return { value: s };
  if (kind === 'percent') {
    const bps = percentToBps(s);
    return bps == null ? { error: 'Enter a percentage from 0 to 100, with at most two decimals' } : { value: bps };
  }
  if (kind === 'rupees') {
    const paise = parseRupees(s);
    return paise == null ? { error: 'Enter an amount in rupees' } : { value: paise };
  }
  if (kind === 'words') {
    // Commas separate entries, so "nitric acid" stays one entry; repeats are dropped.
    const words = [...new Set(s.split(',').map((w) => w.trim().replace(/\s+/g, ' ')).filter(Boolean))];
    return { value: words };
  }
  if (kind === 'list') {
    const parts = s.split(/[\s,]+/).filter(Boolean);
    if (parts.some((x) => !/^\d+$/.test(x))) return { error: 'Enter whole numbers separated by commas' };
    return { value: parts.map(Number) };
  }
  if (!/^\d+$/.test(s)) return { error: 'Enter a whole number that is zero or more' };
  return { value: Number(s) };
}
