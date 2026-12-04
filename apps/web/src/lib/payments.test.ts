import { describe, expect, it } from 'vitest';
import { gatewayBody, refundBody, refundLeft, yesterdayInIndia } from './payments';

const refund = (amountPaise: number, status: 'PENDING' | 'PROCESSED' | 'FAILED') => ({
  id: 'r', amountPaise, status, providerRefundId: null, reason: 'x', error: null, createdAt: '', processedAt: null,
});

describe('gatewayBody', () => {
  it('sends the settings and the secret, never a PAN', () => {
    const r = gatewayBody({ name: ' Test ', enabled: true, config: '{"keyId":"k"}', webhookSecret: 'whsec-12345' });
    expect(r.body).toEqual({ name: 'Test', enabled: true, config: { keyId: 'k' }, webhookSecret: 'whsec-12345' });
  });

  it('refuses masked credentials and settings that are not an object', () => {
    expect(gatewayBody({ name: '', enabled: false, config: '{"keySecret":"…abcd"}', webhookSecret: '' }).errors).toHaveProperty('config');
    expect(gatewayBody({ name: '', enabled: false, config: '[1]', webhookSecret: '' }).errors).toHaveProperty('config');
    expect(gatewayBody({ name: '', enabled: false, config: '{}', webhookSecret: 'short' }).errors).toHaveProperty('webhookSecret');
  });
});

describe('refundLeft', () => {
  it('is the paid amount less refunds that did not fail', () => {
    expect(refundLeft({ status: 'PAID', amountPaise: 1000, refunds: [refund(300, 'PROCESSED'), refund(200, 'PENDING'), refund(400, 'FAILED')] })).toBe(500);
  });

  it('is nothing on an unpaid payment and never below nothing', () => {
    expect(refundLeft({ status: 'CREATED', amountPaise: 1000, refunds: [] })).toBe(0);
    expect(refundLeft({ status: 'PAID', amountPaise: 1000, refunds: [refund(1200, 'PROCESSED')] })).toBe(0);
  });
});

describe('refundBody', () => {
  it('turns rupees into paise and trims the reason', () => {
    expect(refundBody({ amount: '250.50', reason: '  Late vehicle ' }, 50_000).body).toEqual({ amountPaise: 25_050, reason: 'Late vehicle' });
    expect(refundBody({ amount: '500', reason: 'All of it' }, 50_000).body).toEqual({ amountPaise: 50_000, reason: 'All of it' });
  });

  it('refuses more than is left, nothing, and a missing reason', () => {
    expect(refundBody({ amount: '500.01', reason: 'Too much' }, 50_000).errors).toEqual({ amount: 'At most ₹500.00 is left to refund' });
    expect(refundBody({ amount: '0', reason: 'Nothing' }, 50_000).errors).toHaveProperty('amount');
    expect(refundBody({ amount: 'ten', reason: 'Words' }, 50_000).errors).toHaveProperty('amount');
    expect(refundBody({ amount: '10', reason: ' a ' }, 50_000).errors).toEqual({ reason: 'Say why, in 3 to 300 characters' });
  });
});

describe('yesterdayInIndia', () => {
  it('is the India day before, across the UTC midnight', () => {
    expect(yesterdayInIndia(new Date('2026-12-10T19:00:00Z'))).toBe('2026-12-10'); // 00:30 on the 11th in India
    expect(yesterdayInIndia(new Date('2026-12-10T18:00:00Z'))).toBe('2026-12-09'); // 23:30 on the 10th in India
  });
});
