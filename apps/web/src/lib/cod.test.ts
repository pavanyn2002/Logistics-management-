import { describe, expect, it } from 'vitest';
import { codText, stillToTake, upiRefError, utrError } from './cod';

describe('cash on delivery checks', () => {
  it('checks UPI and bank references as the server does', () => {
    expect(upiRefError('4123 5678 9012')).toBeUndefined();
    expect(upiRefError('')).toMatch(/Enter/);
    expect(upiRefError('12-34')).toMatch(/6 to 35/);
    expect(utrError('HDFCR52026120612345')).toBeUndefined();
    expect(utrError('UTR 1')).toMatch(/UTR/);
  });

  it('tells the driver what is still to take at the drop: the goods\' value, and the fare when the receiver pays it', () => {
    const collected = { amountPaise: 500_00, mode: 'CASH' as const, collectedAt: '2026-12-06T06:00:00Z' };
    expect(stillToTake({ codPaise: 500_00, collection: null }, { paymentMode: 'CASH', toCollectPaise: 120_00, atDrop: true, collection: null })).toEqual({ codPaise: 500_00, farePaise: 120_00 });
    expect(stillToTake({ codPaise: 500_00, collection: collected }, { paymentMode: 'CASH', toCollectPaise: 120_00, atDrop: false, collection: null })).toEqual({ codPaise: 0, farePaise: 0 });
    expect(stillToTake(undefined, { paymentMode: 'CREDIT', toCollectPaise: null, collection: null })).toEqual({ codPaise: 0, farePaise: 0 });
  });

  it("says where an order's cash on delivery stands", () => {
    const cash = { amountPaise: 500_00, mode: 'CASH' as const, outstandingPaise: 500_00, remittance: null };
    expect(codText(null)).toBe('to take at the drop');
    expect(codText(cash)).toMatch(/in cash; still with the driver/);
    expect(codText({ ...cash, outstandingPaise: 0 })).toMatch(/ready to pay on/);
    expect(codText({ ...cash, mode: 'UPI', outstandingPaise: 0, remittance: { remittanceNo: 'COD/2026-27/000001', status: 'DRAFT' } })).toBe('taken by UPI; on statement COD/2026-27/000001, not yet paid');
    expect(codText({ ...cash, outstandingPaise: 0, remittance: { remittanceNo: 'COD/2026-27/000001', status: 'PAID' } })).toMatch(/paid on to the customer on COD/);
    // A withdrawn statement leaves the money ready to go on the next one.
    expect(codText({ ...cash, outstandingPaise: 0, remittance: { remittanceNo: 'COD/2026-27/000001', status: 'CANCELLED' } })).toMatch(/ready to pay on/);
  });
});
