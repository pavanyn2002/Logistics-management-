import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Sealer } from '../src/crypto.js';
import { type StoreOrder, moneyToPaise, phoneDigits, platformOrder } from '../src/orders.js';
import { fromShopifyOrder, installState, installStateOk, shopDomainOk } from '../src/shopify.js';
import { saveShop } from '../src/shops.js';
import { platformEventOk, shopifyQueryOk, shopifyWebhookOk, wooWebhookOk } from '../src/signatures.js';
import { gstStateCode } from '../src/states.js';
import { DEFAULT_SETTINGS, FileStore, MemoryStore, remember } from '../src/store.js';
import { fromWooOrder } from '../src/woocommerce.js';

const settings = { ...DEFAULT_SETTINGS, defaultHubCode: 'MAIN', vehicleType: 'THREE_WHEELER' };
const order = (over: Partial<StoreOrder> = {}): StoreOrder => ({
  externalRef: 'shopify-1001', label: '#1001',
  address: { name: 'Asha Rao', line1: '12, 4th Cross', line2: 'BTM 2nd Stage', city: 'Bengaluru', state: 'KA', zip: '560 076', phone: '+91 98450 12345', lat: 12.91, lng: 77.61 },
  items: [{ quantity: 2, grams: 700, shipped: true }, { quantity: 1, grams: null, shipped: true }, { quantity: 1, grams: 0, shipped: false }],
  hubCode: null, slotId: null, holdId: null, valueRupees: 1499.5, codPaise: 0, placedAt: new Date('2026-12-06T04:00:00Z'), ...over,
});

describe('store orders to platform orders', () => {
  it('maps the address, weight, packages and hub, and counts the reporting time from when the order was placed', () => {
    const plan = platformOrder(order(), settings);
    expect(plan).toEqual({
      body: {
        externalRef: 'shopify-1001', hubCode: 'MAIN', serviceType: 'CITY_SCHEDULED', dropName: 'Asha Rao', dropAddress: '12, 4th Cross, BTM 2nd Stage',
        dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', consigneePhone: '9845012345', dropLat: 12.91, dropLng: 77.61,
        material: 'Retail goods', weightKg: 2, packages: 3, vehicleType: 'THREE_WHEELER', reportingAt: '2026-12-06T05:00:00.000Z',
        notes: 'Store order #1001', declaredValueRupees: 1499,
      },
    });
    // The same order gives the same request, so a retried webhook is the platform's repeat, not a new order.
    expect(platformOrder(order(), settings)).toEqual(plan);
  });

  it('takes the slot and hold the shopper chose, and the hub the store named', () => {
    const slotId = '0b3c6f0e-6f1d-4b6a-9c43-1a2b3c4d5e6f@2026-12-08';
    const plan = platformOrder(order({ hubCode: 'JAYA', slotId, holdId: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' }), settings);
    expect(plan).toMatchObject({ body: { hubCode: 'JAYA', slotId, slotHoldId: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' } });
    // A hold without a slot, or a slot that is not one, is left out rather than sent broken.
    expect(platformOrder(order({ slotId: 'nonsense', holdId: '5f0f4c1e-2d3b-4a59-8e6f-7a8b9c0d1e2f' }), settings)).not.toHaveProperty('body.slotHoldId');
  });

  it('skips orders with nothing to deliver and lists what the merchant must fix', () => {
    expect(platformOrder(order({ items: [{ quantity: 1, grams: 0, shipped: false }] }), settings)).toEqual({ skip: 'Nothing in the order needs delivering' });
    const plan = platformOrder(order({ address: { ...order().address, state: 'CA', line1: '', line2: '', city: '' } }), { ...settings, defaultHubCode: null });
    expect(plan).toEqual({ problems: [expect.stringMatching(/"CA" is not an Indian state/), 'The delivery address is empty', 'The delivery city is empty', expect.stringMatching(/No hub/)] });
  });

  it('reads phone numbers and state codes as stores write them', () => {
    expect(phoneDigits('+91-98450-12345')).toBe('9845012345');
    expect(phoneDigits('098450 12345')).toBe('9845012345');
    expect(phoneDigits('12345')).toBeNull();
    expect(['KA', 'IN-KA', 'ka', 'TS', 'TG', 'OR', 'OD', 'UK', 'UT', 'CT', '29'].map(gstStateCode)).toEqual(['29', '29', '29', '36', '36', '21', '21', '05', '05', '22', '29']);
    expect(gstStateCode('NY')).toBeNull();
    expect(gstStateCode('')).toBeNull();
  });

  it('reads a Shopify order: note attributes from the cart, the location mapped to a hub, India only', () => {
    const s = fromShopifyOrder({
      id: 5001, name: '#1001', created_at: '2026-12-06T09:30:00+05:30', total_price: '999.00', location_id: 77,
      shipping_address: { first_name: 'Asha', last_name: 'Rao', address1: '12, 4th Cross', city: 'Bengaluru', province_code: 'KA', zip: '560076', country_code: 'IN' },
      phone: '+919845012345', line_items: [{ quantity: 1, grams: 250, requires_shipping: true }],
      note_attributes: [{ name: 'delivery_slot', value: 'x@2026-12-08' }, { name: 'delivery_hold', value: 'h' }],
    }, { 77: 'JAYA' });
    expect(s).toMatchObject({ externalRef: 'shopify-5001', hubCode: 'JAYA', slotId: 'x@2026-12-08', holdId: 'h', address: { name: 'Asha Rao', phone: '+919845012345' }, placedAt: new Date('2026-12-06T04:00:00Z') });
    expect(fromShopifyOrder({ id: 1, name: '#1', created_at: '2026-12-06T00:00:00Z', line_items: [], shipping_address: { country_code: 'US' } }, {})).toBeNull();
  });

  it('takes the amount still to pay at the door on a cash on delivery order, and none on a paid one', () => {
    const base = {
      id: 5002, name: '#1002', created_at: '2026-12-06T04:00:00Z', total_price: '1,499.50', line_items: [{ quantity: 1 }],
      shipping_address: { address1: 'BTM', city: 'Bengaluru', province_code: 'KA', zip: '560076', country_code: 'IN' },
    };
    expect(fromShopifyOrder({ ...base, payment_gateway_names: ['Cash on Delivery (COD)'] }, {})?.codPaise).toBe(1499_50);
    // Part paid by a gift card: only what is outstanding is taken at the door.
    expect(fromShopifyOrder({ ...base, payment_gateway_names: ['gift_card', 'Cash on Delivery (COD)'], total_outstanding: '999.5' }, {})?.codPaise).toBe(999_50);
    expect(fromShopifyOrder({ ...base, payment_gateway_names: ['razorpay'] }, {})?.codPaise).toBe(0);
    expect(platformOrder({ ...order(), codPaise: 1499_50 }, settings)).toMatchObject({ body: { codPaise: 1499_50 } });
    expect('codPaise' in ((platformOrder(order(), settings) as { body: object }).body)).toBe(false);
  });

  it('reads store money figures in paise without rounding errors', () => {
    expect(['0.1', '0.29', '1499.5', '1,23,456.78', '7'].map(moneyToPaise)).toEqual([10, 29, 1499_50, 1_23_456_78, 700]);
    expect(['', '-5', '1.234', 'abc', undefined].map(moneyToPaise)).toEqual([null, null, null, null, null]);
  });

  it('reads a WooCommerce order: the plugin\'s meta, the shipping method mapped to a hub, the billing phone', () => {
    const w = fromWooOrder({
      id: 88, number: '88', status: 'processing', date_created_gmt: '2026-12-06T04:00:00', total: '450.00',
      shipping: { first_name: 'Ravi', address_1: 'MG Road', city: 'Bengaluru', state: 'KA', postcode: '560001', country: 'IN' },
      billing: { phone: '9845012345' }, line_items: [{ quantity: 3 }], shipping_lines: [{ method_id: 'flat_rate', instance_id: '4' }],
      meta_data: [{ key: '_lms_slot_id', value: 's@2026-12-08' }, { key: '_lms_hold_id', value: 'h' }],
    }, 'acme', { 'flat_rate:4': 'MAIN' });
    expect(w).toMatchObject({ externalRef: 'woo-acme-88', label: '#88', hubCode: 'MAIN', slotId: 's@2026-12-08', holdId: 'h', address: { phone: '9845012345' }, placedAt: new Date('2026-12-06T04:00:00Z'), codPaise: 0 });
    const cod = fromWooOrder({ id: 89, status: 'processing', total: '450.00', payment_method: 'cod', billing: { address_1: 'MG Road', city: 'Bengaluru', state: 'KA', country: 'IN' }, line_items: [{ quantity: 1 }] }, 'acme', {});
    expect(cod?.codPaise).toBe(450_00);
  });
});

describe('signatures', () => {
  it('checks Shopify webhooks and the install redirect (Shopify\'s documented example)', () => {
    const body = Buffer.from('{"id":1}');
    const good = createHmac('sha256', 'secret').update(body).digest('base64');
    expect(shopifyWebhookOk(body, good, 'secret')).toBe(true);
    expect(shopifyWebhookOk(Buffer.from('{"id":2}'), good, 'secret')).toBe(false);
    expect(shopifyWebhookOk(body, undefined, 'secret')).toBe(false);
    const q = new URLSearchParams('code=0907a61c0c8d55e99db179b68161bc00&hmac=700e2dadb827fcc8609e9d5ce208b2e9cdaab9df07390d2cbca10d7c328fc4bf&shop=some-shop.myshopify.com&state=0.6784241404160823&timestamp=1337178173');
    expect(shopifyQueryOk(q, 'hush')).toBe(true);
    q.set('shop', 'other-shop.myshopify.com');
    expect(shopifyQueryOk(q, 'hush')).toBe(false);
  });

  it('checks WooCommerce webhooks', () => {
    const body = Buffer.from('{"id":88}');
    expect(wooWebhookOk(body, createHmac('sha256', 'wc').update(body).digest('base64'), 'wc')).toBe(true);
    expect(wooWebhookOk(body, createHmac('sha256', 'other').update(body).digest('base64'), 'wc')).toBe(false);
  });

  it('checks the platform\'s events (the Standard Webhooks test vector), refusing old ones', () => {
    const headers = { id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', timestamp: '1614265330', signature: 'v1,bm9ldHZhbGlk v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=' };
    const body = Buffer.from('{"test": 2432232314}');
    expect(platformEventOk(headers, body, 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 1614265330)).toBe(true);
    expect(platformEventOk(headers, body, 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 1614265330 + 3600)).toBe(false);
    expect(platformEventOk({ ...headers, signature: 'v1,bm9ldHZhbGlk' }, body, 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 1614265330)).toBe(false);
  });

  it('binds an install to its shop and lets it expire', () => {
    const now = Date.now();
    const state = installState('acme.myshopify.com', 'secret', now);
    expect(installStateOk(state, 'acme.myshopify.com', 'secret', now)).toBe(true);
    expect(installStateOk(state, 'evil.myshopify.com', 'secret', now)).toBe(false);
    expect(installStateOk(state, 'acme.myshopify.com', 'secret', now + 11 * 60_000)).toBe(false);
    expect(installStateOk(`${state}0`, 'acme.myshopify.com', 'secret', now)).toBe(false);
    expect(['acme.myshopify.com', 'acme.myshopify.com.evil.in', 'evil.in', '127.0.0.1'].map(shopDomainOk)).toEqual([true, false, false, false]);
  });
});

describe('stores and their secrets', () => {
  const sealer = new Sealer('x'.repeat(32));

  it('seals secrets so the data file alone gives nothing away, and notices tampering', () => {
    const sealed = sealer.seal('shpat_secret');
    expect(sealed).not.toContain('shpat_secret');
    expect(sealer.open(sealed)).toBe('shpat_secret');
    expect(() => sealer.open(sealed.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).toThrow();
    expect(() => new Sealer('short')).toThrow(/32/);
  });

  it('connects a store only with a real address, and keeps secrets it is not given again', () => {
    const store = new MemoryStore();
    expect(saveShop(store, sealer, { kind: 'shopify', domain: 'evil.in' })).toEqual({ error: expect.stringMatching(/myshopify/) });
    expect(saveShop(store, sealer, { kind: 'woocommerce', domain: 'http://shop.in', key: 'acme' })).toEqual({ error: expect.stringMatching(/https/) });
    expect(saveShop(store, sealer, { kind: 'woocommerce', domain: 'https://shop.in', key: 'a/b' })).toEqual({ error: expect.stringMatching(/short id/) });
    const first = saveShop(store, sealer, { kind: 'woocommerce', domain: 'https://shop.in/wp/', key: 'acme', platformKey: 'pk-live', wooKey: 'ck', wooSecret: 'cs', settings: { defaultHubCode: 'MAIN' } });
    expect(first).toMatchObject({ id: 'woo:acme', domain: 'https://shop.in', settings: { defaultHubCode: 'MAIN', vehicleType: 'TWO_WHEELER' } });
    const again = saveShop(store, sealer, { kind: 'woocommerce', domain: 'https://shop.in', key: 'acme', settings: { vehicleType: 'THREE_WHEELER' } });
    expect('id' in again && sealer.open(again.platformKey ?? '')).toBe('pk-live');
    expect(again).toMatchObject({ settings: { defaultHubCode: 'MAIN', vehicleType: 'THREE_WHEELER' } });
  });

  it('sees a store the add-shop command saved while the service runs, and keeps it when the service saves next', () => {
    const dir = mkdtempSync(join(tmpdir(), 'connectors-'));
    try {
      const file = join(dir, 'shops.json');
      const service = new FileStore(file);
      const command = new FileStore(file);
      saveShop(service, sealer, { kind: 'woocommerce', domain: 'https://one.in', key: 'one' });
      saveShop(command, sealer, { kind: 'woocommerce', domain: 'https://two.in', key: 'two' });
      expect(service.shop('woo:two')?.domain).toBe('https://two.in');
      service.update('woo:one', (s) => ({ ...s, booked: { 'woo-one-1': 'ORD/1' } }));
      expect(new FileStore(file).shop('woo:two')).toBeDefined();
      expect(command.shop('woo:one')?.booked).toEqual({ 'woo-one-1': 'ORD/1' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the newest booked references only', () => {
    let m: Record<string, string> = {};
    for (let i = 1; i <= 5; i++) m = remember(m, `r${i}`, `o${i}`, 3);
    expect(m).toEqual({ r3: 'o3', r4: 'o4', r5: 'o5' });
    expect(remember(m, 'r3', 'again', 3)).toEqual({ r4: 'o4', r5: 'o5', r3: 'again' });
  });
});
