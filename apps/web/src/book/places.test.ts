import { describe, expect, it } from 'vitest';
import { fromPlace, placeLine, placeQuery, refill, suggestAddress, type Place } from './places';

const peenya: Place = { name: 'Peenya 2nd Stage', address: 'Peenya 2nd Stage, Peenya, Bengaluru, Karnataka', lat: 13.0285, lng: 77.5197, pincode: '560058' };

describe('address search', () => {
  it('searches once three letters are typed, tidied, nearest the point given', () => {
    expect(placeQuery('  pe ', null)).toBeNull();
    expect(placeQuery('pee', null)).toEqual({ q: 'pee' });
    expect(placeQuery('  8th   cross  ', { lat: 13.0035123, lng: 77.5709 })).toEqual({ q: '8th cross', lat: '13.00351', lng: '77.57090' });
    expect(placeQuery('x'.repeat(200), null)!.q).toHaveLength(120);
  });

  it('takes a chosen place as the point, the address and its PIN code when it is a real one', () => {
    expect(fromPlace(peenya)).toEqual({ point: { lat: 13.0285, lng: 77.5197 }, address: peenya.address, pincode: '560058' });
    expect(fromPlace({ ...peenya, pincode: null }).pincode).toBeNull();
    expect(fromPlace({ ...peenya, pincode: '056005' }).pincode).toBeNull();
    expect(fromPlace({ ...peenya, address: `  ${'a'.repeat(400)}` }).address).toHaveLength(300);
  });

  it('shows a place by its name and the rest of its address', () => {
    expect(placeLine(peenya)).toEqual({ title: 'Peenya 2nd Stage', detail: 'Peenya, Bengaluru, Karnataka' });
    expect(placeLine({ ...peenya, name: 'APMC Yard' })).toEqual({ title: 'APMC Yard', detail: peenya.address });
  });

  it('fills the address only while the customer has not written their own', () => {
    expect(suggestAddress('', null, peenya)).toBe(peenya.address);
    expect(suggestAddress('  ', null, peenya)).toBe(peenya.address);
    expect(suggestAddress('Old suggestion', 'Old suggestion', peenya)).toBe(peenya.address);
    expect(suggestAddress('Shop 4, behind the bus stop', 'Old suggestion', peenya)).toBe('Shop 4, behind the bus stop');
    // A point with no address found empties what was filled for the old one, and keeps what the customer wrote.
    expect(refill('560058', '560058', '')).toBe('');
    expect(refill('560003', '560058', '')).toBe('560003');
    expect(refill('', null, '')).toBe('');
  });
});
