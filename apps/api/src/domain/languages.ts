/**
 * The languages people can choose (PRD CTL-7; task L20). Adding one means adding its translation files (messages in
 * `src/messaging/locales`, consent texts in `src/domain/consent-texts.ts`, screens in the web app's `lib/i18n`) and its
 * code here; the completeness tests then name every missing text.
 */
export const LANGUAGES = ['en', 'hi', 'kn'] as const;
export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ' };

export const isLanguage = (v: unknown): v is Language => typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);
