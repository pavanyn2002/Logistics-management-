import { FetchLike, LatLng, MapsAdapter, MapsConfig, MapsError, MatrixOptions, Place, RoadMatrix, RoadRoute, RouteProfile, inIndia, num } from './types';

/**
 * Mappls (MapmyIndia) REST APIs (PRD RTE-1; TRD 16.9: the only provider with confirmed truck routing in India).
 * Docs read 4 Dec 2026: developer.mappls.com Routing API (route_adv), Reverse Geocoding and Geocoding. The static key
 * from the Mappls console goes in `access_token`; restrict it to the server's IP there.
 * ⚠ To confirm with a Mappls account (task L17 live check): the geocode answer's field names (`copResults`,
 * `latitude`, `longitude`, `formattedAddress`), which the docs read so far did not show verbatim, and whether the
 * account's plan includes the trucking profile.
 */
const HOSTS = { route: 'https://route.mappls.com', search: 'https://search.mappls.com' } as const;
const TIMEOUT_MS = 6_000;
const PROFILES: Record<RouteProfile, string> = { TRUCK: 'trucking', CAR: 'driving', TWO_WHEELER: 'biking' };
/**
 * The Distance Matrix API takes at most 100 points a request, sources and destinations together (docs read 5 Dec 2026:
 * developer.mappls.com "Distance Matrix API", `route/dm/distance_matrix/{profile}/{points}?sources=&destinations=`,
 * answers `results.distances` in metres and `results.durations` in seconds, rows by source). Bigger matrices go in
 * blocks of 50 sources by 50 destinations, a few at a time.
 */
const MATRIX_BLOCK = 50;
const MATRIX_CONCURRENCY = 4;

interface MapplsConfig {
  accessToken: string;
  /** Route goods vehicles with the trucking profile (heavy-vehicle restrictions); off routes them as cars. */
  truckProfile: boolean;
}

type Json = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);

export class MapplsMaps implements MapsAdapter {
  readonly code = 'mappls';
  readonly name = 'Mappls (MapmyIndia)';

  constructor(
    private readonly http: FetchLike = (url, init) => fetch(url, init),
    private readonly hosts: { route: string; search: string } = HOSTS,
  ) {}

  checkConfig(config: MapsConfig): MapsConfig {
    const token = config.accessToken;
    if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{16,200}$/.test(token)) throw new MapsError('accessToken is the static key from the Mappls console (16 to 200 letters, digits, dots, dashes or underscores)', true);
    if (config.truckProfile !== undefined && typeof config.truckProfile !== 'boolean') throw new MapsError('truckProfile must be true or false', true);
    const unknown = Object.keys(config).find((k) => k !== 'accessToken' && k !== 'truckProfile');
    if (unknown) throw new MapsError(`Unknown setting "${unknown}"`, true);
    return { accessToken: token, truckProfile: config.truckProfile !== false };
  }

  private async get(url: string, stop?: AbortSignal): Promise<Json | null> {
    let res: { status: number; text(): Promise<string> };
    try {
      const signal = stop ? AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS);
      res = await this.http(url, { method: 'GET', headers: { Accept: 'application/json' }, signal });
    } catch (err) {
      throw new MapsError(`Mappls did not answer: ${(err as Error).message}`, false);
    }
    // 204 is "nothing found" (or, per the docs, a database error on their side: either way there is no answer).
    if (res.status === 204 || res.status === 404) return null;
    if (res.status === 401 || res.status === 403 || res.status === 412 || res.status === 400) {
      throw new MapsError(`Mappls refused the request (${res.status}${res.status === 403 ? ': a limit was reached, or the key does not allow this server' : ''})`, true);
    }
    if (res.status >= 300) throw new MapsError(`Mappls answered ${res.status}`, false);
    try {
      return JSON.parse(await res.text()) as Json;
    } catch {
      throw new MapsError('Mappls answered something that is not JSON', false);
    }
  }

  async route(points: LatLng[], profile: RouteProfile, config: MapsConfig): Promise<RoadRoute | null> {
    const c = config as unknown as MapplsConfig;
    const mode = profile === 'TRUCK' && !c.truckProfile ? 'driving' : PROFILES[profile];
    // Longitude first, points separated by semicolons.
    const path = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const body = await this.get(`${this.hosts.route}/route/direction/route_adv/${mode}/${path}?steps=false&overview=false&access_token=${encodeURIComponent(c.accessToken)}`);
    if (!body) return null;
    const code = String(body.code ?? '').toLowerCase();
    if (code && code !== 'ok') return null;
    const first = Array.isArray(body.routes) ? (body.routes[0] as Json | undefined) : undefined;
    const distanceM = num(first?.distance);
    const durationS = num(first?.duration);
    if (distanceM == null || durationS == null || distanceM < 0 || durationS < 0) return null;
    return { distanceM: Math.round(distanceM), durationS: Math.round(durationS) };
  }

  async matrix(sources: LatLng[], destinations: LatLng[], profile: RouteProfile, config: MapsConfig, opts: MatrixOptions = {}): Promise<RoadMatrix> {
    const c = config as unknown as MapplsConfig;
    const mode = profile === 'TRUCK' && !c.truckProfile ? 'driving' : PROFILES[profile];
    const out: RoadMatrix = { distances: sources.map(() => destinations.map(() => null)), durations: sources.map(() => destinations.map(() => null)) };
    const blocks: [number, number][] = [];
    for (let s = 0; s < sources.length; s += MATRIX_BLOCK) for (let d = 0; d < destinations.length; d += MATRIX_BLOCK) blocks.push([s, d]);
    const one = async ([s0, d0]: [number, number]) => {
      const src = sources.slice(s0, s0 + MATRIX_BLOCK);
      const dst = destinations.slice(d0, d0 + MATRIX_BLOCK);
      const path = [...src, ...dst].map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
      const q = `sources=${src.map((_p, i) => i).join(';')}&destinations=${dst.map((_p, i) => src.length + i).join(';')}`;
      const body = await this.get(`${this.hosts.route}/route/dm/distance_matrix/${mode}/${path}?${q}&access_token=${encodeURIComponent(c.accessToken)}`, opts.signal);
      const results = body?.results as Json | undefined;
      const code = String(results?.code ?? body?.responseCode ?? 'ok').toLowerCase();
      if (!results || (code !== 'ok' && code !== '200')) return;
      const cell = (grid: unknown, i: number, j: number) => {
        const row = Array.isArray(grid) ? grid[i] : undefined;
        const v = Array.isArray(row) ? num(row[j]) : null;
        return v != null && v >= 0 ? Math.round(v) : null;
      };
      const block: RoadMatrix = { distances: src.map((_a, i) => dst.map((_b, j) => cell(results.distances, i, j))), durations: src.map((_a, i) => dst.map((_b, j) => cell(results.durations, i, j))) };
      for (let i = 0; i < src.length; i++) {
        for (let j = 0; j < dst.length; j++) {
          out.distances[s0 + i][d0 + j] = block.distances[i][j];
          out.durations[s0 + i][d0 + j] = block.durations[i][j];
        }
      }
      opts.onBlock?.(s0, d0, block);
    };
    for (let k = 0; k < blocks.length; k += MATRIX_CONCURRENCY) {
      if (opts.signal?.aborted) throw new MapsError('Mappls took too long for the whole matrix', false);
      await Promise.all(blocks.slice(k, k + MATRIX_CONCURRENCY).map(one));
    }
    return out;
  }

  async search(query: string, near: LatLng | null, limit: number, config: MapsConfig): Promise<Place[]> {
    const c = config as unknown as MapplsConfig;
    const q = new URLSearchParams({ address: query.slice(0, 120), itemCount: String(limit), access_token: c.accessToken });
    const body = await this.get(`${this.hosts.search}/search/address/geocode?${q}`);
    if (!body) return [];
    const raw = body.copResults;
    const rows = (Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : []) as Json[];
    const places = rows.map(geocodePlace).filter((p): p is Place => !!p);
    // The geocoder takes no location bias: the nearest of its answers come first here.
    const away = (p: Place) => (near ? (p.lat - near.lat) ** 2 + (p.lng - near.lng) ** 2 : 0);
    return places.sort((a, b) => away(a) - away(b)).slice(0, limit);
  }

  async reverse(point: LatLng, config: MapsConfig): Promise<Place | null> {
    const c = config as unknown as MapplsConfig;
    const q = new URLSearchParams({ lat: String(point.lat), lng: String(point.lng), access_token: c.accessToken });
    const body = await this.get(`${this.hosts.search}/search/address/rev-geocode?${q}`);
    const first = body && Array.isArray(body.results) ? (body.results[0] as Json | undefined) : undefined;
    if (!first) return null;
    const address = str(first.formatted_address);
    if (!address) return null;
    const name = str(first.poi) ?? str(first.houseName) ?? str(first.street) ?? str(first.locality) ?? str(first.subLocality) ?? address.split(',')[0];
    return { name, address, lat: point.lat, lng: point.lng, pincode: pin(first.pincode) };
  }
}

/** A six-digit Indian PIN code, or null. */
function pin(v: unknown): string | null {
  const s = str(v);
  return s && /^[1-9]\d{5}$/.test(s) ? s : null;
}

function geocodePlace(r: Json): Place | null {
  const lat = num(r.latitude);
  const lng = num(r.longitude);
  const address = str(r.formattedAddress);
  if (lat == null || lng == null || !address || !inIndia({ lat, lng })) return null;
  const name = str(r.poi) ?? str(r.houseName) ?? str(r.street) ?? str(r.locality) ?? address.split(',')[0];
  return { name, address, lat, lng, pincode: pin(r.pincode) };
}
