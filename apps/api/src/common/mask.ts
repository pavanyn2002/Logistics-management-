/** Credentials never leave the server; staff see the last four characters to recognise them. */
export function maskCredentials(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config).map(([k, v]) => [k, /token|secret|key|password/i.test(k) && typeof v === 'string' ? `…${v.slice(-4)}` : maskUrlQuery(v)]));
}

/** An address's query string can carry an API key (`?apikey=…`): staff see that it has one, not what it is. */
function maskUrlQuery(v: unknown): unknown {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v) || !v.includes('?')) return v;
  return `${v.slice(0, v.indexOf('?'))}?…`;
}

const CREDENTIAL_KEY = /token|secret|key|password/i;
const isMasked = (v: unknown): boolean => typeof v === 'string' && (v.startsWith('…') || /^https?:\/\/[^?]*\?…$/i.test(v));

/**
 * A carrier's new settings as an admin saved them, with the stored credentials kept where they were left out or sent
 * back masked: the console only ever sees them masked, so switching a carrier off must not need the token again. A
 * masked value with nothing stored behind it is refused (`maskedKey`), never saved as the credential.
 */
export function keepStoredCredentials(stored: Record<string, unknown>, incoming: Record<string, unknown>): { config: Record<string, unknown> } | { maskedKey: string } {
  const config: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(incoming)) {
    if (!isMasked(v)) config[k] = v;
    else if (k in stored) config[k] = stored[k];
    else return { maskedKey: k };
  }
  for (const [k, v] of Object.entries(stored)) if (!(k in incoming) && CREDENTIAL_KEY.test(k)) config[k] = v;
  return { config };
}

/** A mobile number as staff see it in logs: the last four digits. */
export const maskPhone = (phone: string | null) => (phone ? `******${phone.slice(-4)}` : null);
