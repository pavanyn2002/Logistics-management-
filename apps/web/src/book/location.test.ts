import { describe, expect, it } from 'vitest';
import { distanceKm, formatLatLng, inIndia, isShortMapLink, parseLocation } from './location';

const MG_ROAD = { lat: 12.975, lng: 77.6063 };

describe('booking locations', () => {
  it('reads plain coordinates, with a comma or a space', () => {
    expect(parseLocation('12.975, 77.6063')).toEqual(MG_ROAD);
    expect(parseLocation(' 12.975 77.6063 ')).toEqual(MG_ROAD);
    expect(parseLocation('12.9750001,77.60630049')).toEqual({ lat: 12.975, lng: 77.6063 });
  });

  it('reads the links maps apps and WhatsApp share', () => {
    expect(parseLocation('https://www.google.com/maps?q=12.975,77.6063')).toEqual(MG_ROAD);
    expect(parseLocation('https://maps.google.com/?q=12.975%2C77.6063&z=16')).toEqual(MG_ROAD);
    expect(parseLocation('https://www.google.com/maps/search/?api=1&query=12.975,77.6063')).toEqual(MG_ROAD);
    expect(parseLocation('https://www.google.com/maps/@12.975,77.6063,17z')).toEqual(MG_ROAD);
    expect(parseLocation('geo:12.975,77.6063?z=17')).toEqual(MG_ROAD);
    expect(parseLocation('https://maps.google.com/maps?daddr=loc:12.975,77.6063')).toEqual(MG_ROAD);
  });

  it("prefers a place's own pin to the map's centre", () => {
    const link = 'https://www.google.com/maps/place/Shop/@12.9,77.5,15z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d12.975!4d77.6063';
    expect(parseLocation(link)).toEqual(MG_ROAD);
  });

  it('refuses points outside India and text with no point', () => {
    expect(parseLocation('77.6063, 12.975')).toBeNull();
    expect(parseLocation('51.5, -0.12')).toBeNull();
    expect(parseLocation('MG Road, Bengaluru')).toBeNull();
    expect(parseLocation('')).toBeNull();
    expect(parseLocation('12.975')).toBeNull();
    expect(parseLocation('%E0%A4')).toBeNull();
    expect(inIndia({ lat: 6, lng: 68 })).toBe(true);
    expect(inIndia({ lat: 5.99, lng: 77 })).toBe(false);
    expect(inIndia({ lat: 12, lng: 97.51 })).toBe(false);
  });

  it('spots a short link that must be opened first', () => {
    expect(isShortMapLink('https://maps.app.goo.gl/AbC123')).toBe(true);
    expect(isShortMapLink('https://goo.gl/maps/AbC123')).toBe(true);
    expect(isShortMapLink('https://www.google.com/maps?q=12.9,77.6')).toBe(false);
  });

  it('shows and measures points', () => {
    expect(formatLatLng(MG_ROAD)).toBe('12.97500, 77.60630');
    expect(distanceKm(MG_ROAD, MG_ROAD)).toBe(0);
    // MG Road to Whitefield is about 15 km in a straight line.
    const km = distanceKm(MG_ROAD, { lat: 12.9698, lng: 77.75 });
    expect(km).toBeGreaterThan(15);
    expect(km).toBeLessThan(16);
  });
});
