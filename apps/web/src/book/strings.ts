/** The booking app's texts in English, Hindi and Kannada (task L10), on the language chosen on this device. */
import { useLang, type Lang } from '../lib/i18n';
import { bookEn, type BookKey } from './strings.en';
import { bookHi } from './strings.hi';
import { bookKn } from './strings.kn';

export type { BookKey };
export const BOOK_DICT: Record<Lang, Record<BookKey, string>> = { en: bookEn, hi: bookHi, kn: bookKn };

/** Puts values into `{name}` placeholders; a missing value leaves the placeholder visible rather than "undefined". */
export function fill(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, k: string) => (k in vars ? String(vars[k]) : whole));
}

export type BookT = (key: BookKey, vars?: Record<string, string | number>) => string;

export function useBookT(): { t: BookT; lang: Lang; setLang: (l: Lang) => void } {
  const { lang, setLang } = useLang();
  const t: BookT = (key, vars) => fill(BOOK_DICT[lang][key] || bookEn[key], vars);
  return { t, lang, setLang };
}
