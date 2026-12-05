import { describe, expect, it } from 'vitest';
import { originsError, originsFrom, pickerSnippet } from './embed';

describe('checkout slot picker settings', () => {
  it('reads sites one per line or separated by commas', () => {
    expect(originsFrom(' https://a.in \n\nhttps://b.in, https://c.in ')).toEqual(['https://a.in', 'https://b.in', 'https://c.in']);
    expect(originsFrom('')).toEqual([]);
  });

  it('checks sites as the server does', () => {
    expect(originsError('https://shop.example.in\nhttp://localhost:5173')).toBeUndefined();
    expect(originsError('')).toBeUndefined();
    expect(originsError('http://shop.example.in')).toMatch(/https/);
    expect(originsError('https://shop.example.in/checkout')).toMatch(/no path/);
    expect(originsError('shop')).toMatch(/not a web address/);
    expect(originsError(Array.from({ length: 11 }, (_, i) => `https://s${i}.in`).join('\n'))).toMatch(/At most 10/);
  });

  it('gives the store the code to paste, loading the script from this install', () => {
    const s = pickerSnippet('https://lms.example.in/', 'pk_abc');
    expect(s).toContain('data-key="pk_abc"');
    expect(s).toContain('src="https://lms.example.in/api/v1/embed/slot-picker.js"');
    expect(s).toContain('id="delivery-hold"');
    expect(s).toContain('data-slot-target="#delivery-slot"');
    // The slot's hub goes with the order: a slot is booked only at its own hub.
    expect(s).toContain('data-hub-target="#delivery-hub"');
    expect(s).toContain('name="delivery_hub"');
  });

  it('gives Shopify stores code for the cart page, saving the choice as cart attributes', () => {
    const s = pickerSnippet('https://lms.example.in', 'pk_abc', 'shopify');
    for (const name of ['delivery_hold', 'delivery_slot', 'delivery_hub']) expect(s).toContain(`name="attributes[${name}]" form="cart"`);
    expect(s).toContain('data-pincode-input="#delivery-pincode"');
    expect(s).toContain('<input id="delivery-pincode"');
  });
});
