/**
 * Address search in the booking app (PRD BKG-2; task L17): the customer types an address and picks one of the maps
 * provider's answers, or shares a point and gets the address there. Pure helpers, tested in `places.test.ts`.
 */
import type { LatLng } from './location';

/** A place the maps provider found. */
export interface Place {
  name: string;
  address: string;
  lat: number;
  lng: number;
  pincode: string | null;
}

/** Typing is looked up once it pauses this long. */
export const PLACE_SEARCH_PAUSE_MS = 400;
const MIN_CHARS = 3;
const MAX_CHARS = 120;

/** The query for what was typed, nearest the point given first; null while too short to search. */
export function placeQuery(typed: string, near: LatLng | null): Record<string, string> | null {
  const q = typed.trim().replace(/\s+/g, ' ').slice(0, MAX_CHARS);
  if (q.length < MIN_CHARS) return null;
  return near ? { q, lat: near.lat.toFixed(5), lng: near.lng.toFixed(5) } : { q };
}

/** What the trip needs from a chosen place: its point, its address and its PIN code when it has one. */
export function fromPlace(p: Place): { point: LatLng; address: string; pincode: string | null } {
  const pincode = p.pincode && /^[1-9]\d{5}$/.test(p.pincode) ? p.pincode : null;
  return { point: { lat: p.lat, lng: p.lng }, address: p.address.trim().slice(0, 300), pincode };
}

/** One line for a place in the answers: its name, then the rest of its address when that says more. */
export function placeLine(p: Place): { title: string; detail: string } {
  const rest = p.address.startsWith(p.name) ? p.address.slice(p.name.length).replace(/^[\s,]+/, '') : p.address;
  return { title: p.name, detail: rest };
}

/**
 * Fills an address field from a place only while the customer has not typed one of their own: an address they wrote
 * (a shop number, a landmark) is never replaced.
 */
export function suggestAddress(current: string, previousSuggestion: string | null, place: { address: string }): string {
  return refill(current, previousSuggestion, place.address);
}

/**
 * A field filled from the maps provider, when the point changes: the new value (blank when nothing is known for the new
 * point) while the field is empty or still holds what was filled last; what the customer wrote stays.
 */
export function refill(current: string, lastFilled: string | null, next: string): string {
  return current.trim() === '' || current === lastFilled ? next : current;
}

/** The pause after a point is typed or pasted before the address there is looked up, so each keystroke does not ask. */
export const REVERSE_PAUSE_MS = 600;
