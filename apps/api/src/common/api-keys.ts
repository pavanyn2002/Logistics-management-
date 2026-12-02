import { createHash, randomBytes } from 'crypto';

/**
 * API keys for platform clients look like `lms_<prefix>_<secret>`.
 * The prefix (8 characters) identifies the key in lists and logs; the whole key is never stored, only its SHA-256.
 * The secret has 32 random bytes, so a fast hash is enough: there is nothing to brute-force.
 */
const KEY_PATTERN = /^lms_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

export interface NewApiKey {
  key: string;
  prefix: string;
  hash: string;
}

const alnum = (n: number): string => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = randomBytes(n);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

export const hashApiKey = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex');

export function generateApiKey(): NewApiKey {
  const prefix = alnum(8);
  const key = `lms_${prefix}_${randomBytes(32).toString('base64url')}`;
  return { key, prefix, hash: hashApiKey(key) };
}

/** True when the text has the shape of one of our keys. Checked before any database lookup. */
export const looksLikeApiKey = (raw: string): boolean => KEY_PATTERN.test(raw);

/** Short, non-reversible tag for a presented key, used to count rate limits per key without storing the key. */
export const apiKeyTag = (raw: string): string => hashApiKey(raw).slice(0, 24);
