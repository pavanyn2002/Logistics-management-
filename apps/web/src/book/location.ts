/**
 * Where a booking starts and ends (PRD BKG-2). Until the map provider arrives (task L17) the customer gives a point
 * by sharing their phone's position, or by pasting a map link or coordinates: the link a maps app shares, or the
 * location a WhatsApp message carries. The fare is worked out from these points on the server.
 */
export interface LatLng {
  lat: number;
  lng: number;
}

/** India's bounding box: a point outside it is a typo (swapped or missing digits), never a real pickup. */
const INDIA = { latMin: 6, latMax: 37.6, lngMin: 68, lngMax: 97.5 };

export const inIndia = (p: LatLng): boolean => p.lat >= INDIA.latMin && p.lat <= INDIA.latMax && p.lng >= INDIA.lngMin && p.lng <= INDIA.lngMax;

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;

/** Precise first: a place's own pin, then a query, then the map's centre, then plain coordinates. */
const PATTERNS: RegExp[] = [
  new RegExp(String.raw`!3d${NUM}!4d${NUM}`),
  new RegExp(String.raw`[?&](?:q|query|ll|destination|daddr)=(?:loc:)?${NUM},\s*${NUM}`),
  new RegExp(String.raw`@${NUM},${NUM}`),
  new RegExp(String.raw`^geo:${NUM},${NUM}`),
  new RegExp(String.raw`^${NUM}\s*[,\s]\s*${NUM}$`),
];

function decode(input: string): string {
  try {
    return decodeURIComponent(input.replace(/\+/g, ' '));
  } catch {
    return input;
  }
}

/** The point in a pasted map link or a "lat, lng" pair, or null when there is none or it is not in India. */
export function parseLocation(input: string): LatLng | null {
  const text = decode(input.trim());
  if (!text) return null;
  for (const re of PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const p = { lat: round6(Number(m[1])), lng: round6(Number(m[2])) };
    if (Number.isFinite(p.lat) && Number.isFinite(p.lng) && inIndia(p)) return p;
  }
  return null;
}

/** A short link (maps.app.goo.gl) hides its point until it is opened; the customer must open it and copy the full one. */
export const isShortMapLink = (input: string): boolean => /(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i.test(input);

export const formatLatLng = (p: LatLng): string => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;

/** Straight-line distance in km, to warn when pickup and drop are the same place. */
export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
