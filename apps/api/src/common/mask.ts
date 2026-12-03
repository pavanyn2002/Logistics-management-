/** Credentials never leave the server; staff see the last four characters to recognise them. */
export function maskCredentials(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(config).map(([k, v]) => [k, /token|secret|key|password/i.test(k) && typeof v === 'string' ? `…${v.slice(-4)}` : maskUrlQuery(v)]));
}

/** An address's query string can carry an API key (`?apikey=…`): staff see that it has one, not what it is. */
function maskUrlQuery(v: unknown): unknown {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v) || !v.includes('?')) return v;
  return `${v.slice(0, v.indexOf('?'))}?…`;
}

/** A mobile number as staff see it in logs: the last four digits. */
export const maskPhone = (phone: string | null) => (phone ? `******${phone.slice(-4)}` : null);
