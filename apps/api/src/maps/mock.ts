import { haversineKm } from '../domain/eway';
import { LatLng, MapsAdapter, MapsConfig, MapsError, MatrixOptions, Place, RoadMatrix, RoadRoute, RouteProfile } from './types';

/** A few Bengaluru places the test provider knows, so search and the booking app's address field can be tried. */
export const TEST_PLACES: Place[] = [
  { name: 'Peenya 2nd Stage', address: 'Peenya 2nd Stage, Peenya, Bengaluru, Karnataka', lat: 13.0285, lng: 77.5197, pincode: '560058' },
  { name: 'Malleswaram 8th Cross', address: '8th Cross, Malleswaram, Bengaluru, Karnataka', lat: 13.0035, lng: 77.5709, pincode: '560003' },
  { name: 'Jayanagar 4th Block', address: '4th Block, Jayanagar, Bengaluru, Karnataka', lat: 12.925, lng: 77.5938, pincode: '560011' },
  { name: 'Whitefield ITPL', address: 'ITPL Main Road, Whitefield, Bengaluru, Karnataka', lat: 12.9857, lng: 77.7337, pincode: '560066' },
  { name: 'Electronic City Phase 1', address: 'Electronic City Phase 1, Bengaluru, Karnataka', lat: 12.8452, lng: 77.6602, pincode: '560100' },
  { name: 'Yeshwanthpur APMC Yard', address: 'APMC Yard, Yeshwanthpur, Bengaluru, Karnataka', lat: 13.0237, lng: 77.5474, pincode: '560022' },
  { name: 'KR Market', address: 'Krishna Rajendra Market, Kalasipalya, Bengaluru, Karnataka', lat: 12.9634, lng: 77.5775, pincode: '560002' },
];

/** Roads in the test provider are this much longer than the straight line, so tests can tell them from the estimate. */
export const TEST_ROAD_FACTOR = 1.4;
const TEST_SPEED_KMPH = 20;

interface TestConfig {
  unreachable: boolean;
  noRoute: boolean;
}

/**
 * The test maps provider (task L17): roads from straight lines, a built-in list of places, no network. Settings
 * `{"unreachable": true}` or `{"noRoute": true}` try the failure paths. Never offered in production.
 */
export class TestMaps implements MapsAdapter {
  readonly code = 'test';
  readonly name = 'Test maps (no network)';
  readonly testOnly = true;

  checkConfig(config: MapsConfig): MapsConfig {
    for (const k of Object.keys(config)) {
      if (k !== 'unreachable' && k !== 'noRoute') throw new MapsError(`Unknown setting "${k}"`, true);
      if (typeof config[k] !== 'boolean') throw new MapsError(`${k} must be true or false`, true);
    }
    return { unreachable: config.unreachable === true, noRoute: config.noRoute === true };
  }

  private reach(config: MapsConfig): TestConfig {
    const c = config as unknown as TestConfig;
    if (c.unreachable) throw new MapsError('The test maps provider is set to be unreachable', false);
    return c;
  }

  async route(points: LatLng[], _profile: RouteProfile, config: MapsConfig): Promise<RoadRoute | null> {
    if (this.reach(config).noRoute) return null;
    let km = 0;
    for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
    const distanceM = Math.round(km * TEST_ROAD_FACTOR * 1000);
    return { distanceM, durationS: Math.round((distanceM / 1000 / TEST_SPEED_KMPH) * 3600) };
  }

  async matrix(sources: LatLng[], destinations: LatLng[], _profile: RouteProfile, config: MapsConfig, opts: MatrixOptions = {}): Promise<RoadMatrix> {
    const noRoute = this.reach(config).noRoute;
    const distances = sources.map((a) => destinations.map((b) => (noRoute ? null : Math.round(haversineKm(a.lat, a.lng, b.lat, b.lng) * TEST_ROAD_FACTOR * 1000))));
    const m = { distances, durations: distances.map((row) => row.map((d) => (d == null ? null : Math.round((d / 1000 / TEST_SPEED_KMPH) * 3600)))) };
    opts.onBlock?.(0, 0, m);
    return m;
  }

  async search(query: string, near: LatLng | null, limit: number, config: MapsConfig): Promise<Place[]> {
    this.reach(config);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const found = TEST_PLACES.filter((p) => words.every((w) => `${p.name} ${p.address} ${p.pincode}`.toLowerCase().includes(w)));
    const away = (p: Place) => (near ? haversineKm(near.lat, near.lng, p.lat, p.lng) : 0);
    return [...found].sort((a, b) => away(a) - away(b)).slice(0, limit);
  }

  async reverse(point: LatLng, config: MapsConfig): Promise<Place | null> {
    this.reach(config);
    const nearest = [...TEST_PLACES].sort((a, b) => haversineKm(point.lat, point.lng, a.lat, a.lng) - haversineKm(point.lat, point.lng, b.lat, b.lng))[0];
    // Only within 3 km: beyond that the test provider does not know the address.
    return nearest && haversineKm(point.lat, point.lng, nearest.lat, nearest.lng) <= 3 ? { ...nearest, lat: point.lat, lng: point.lng } : null;
  }
}
