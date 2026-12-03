import { TaxModeCode, computeInvoiceTax } from './tax';

const base = { taxablePaise: 10_000_00, customerGstMode: 'RCM' as const, gtaForwardRateBps: 500, deliveryRateBps: 500, ourStateCode: '29', customerStateCode: '29' };

describe('invoice tax by the order tax mode', () => {
  it('GTA follows the customer: reverse charge shows no tax', () => {
    expect(computeInvoiceTax({ ...base, taxMode: 'GTA' })).toEqual({ rateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 10_000_00, gstMode: 'RCM' });
  });

  it('GTA forward charge uses the GTA rate, split within the state', () => {
    expect(computeInvoiceTax({ ...base, taxMode: 'GTA', customerGstMode: 'FORWARD', gtaForwardRateBps: 1800 })).toMatchObject({ rateBps: 1800, cgstPaise: 900_00, sgstPaise: 900_00, igstPaise: 0, totalPaise: 11_800_00, gstMode: 'FORWARD' });
  });

  it('a delivery service is 5% forward charge even for a reverse-charge customer, IGST across states', () => {
    expect(computeInvoiceTax({ ...base, taxMode: 'DELIVERY', customerStateCode: '27' })).toMatchObject({ rateBps: 500, igstPaise: 500_00, cgstPaise: 0, totalPaise: 10_500_00, gstMode: 'FORWARD' });
    expect(computeInvoiceTax({ ...base, taxMode: 'DELIVERY', gtaForwardRateBps: 1800 }).rateBps).toBe(500);
  });

  it('vehicle hire without a consignment note is exempt', () => {
    expect(computeInvoiceTax({ ...base, taxMode: 'EXEMPT', customerGstMode: 'FORWARD' })).toEqual({ rateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 10_000_00, gstMode: null });
  });

  it('fails on an unknown mode instead of issuing an untaxed invoice', () => {
    expect(() => computeInvoiceTax({ ...base, taxMode: 'ZERO' as TaxModeCode })).toThrow(/Unknown tax mode/);
  });
});
