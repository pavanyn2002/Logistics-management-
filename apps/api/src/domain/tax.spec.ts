import { DEFAULT_SETTINGS } from './settings';
import { TaxModeCode, computeInvoiceTax, invoiceTaxFor } from './tax';

describe('invoice tax from the settings', () => {
  it('uses the GTA and delivery rates and the company state', () => {
    const s = { ...DEFAULT_SETTINGS, company: { ...DEFAULT_SETTINGS.company, stateCode: '29' }, gst: { forwardRateBps: 1800, deliveryRateBps: 500 } };
    expect(invoiceTaxFor(s, { gstMode: 'FORWARD', stateCode: '29', gstin: '29AAACC1206D1ZO' }, 'GTA', 1_000_00)).toMatchObject({ rateBps: 1800, cgstPaise: 90_00, sgstPaise: 90_00, totalPaise: 1_180_00 });
    expect(invoiceTaxFor(s, { gstMode: 'FORWARD', stateCode: '27', gstin: '27AAACC1206D1ZM' }, 'DELIVERY', 1_000_00)).toMatchObject({ rateBps: 500, igstPaise: 50_00, totalPaise: 1_050_00 });
    expect(invoiceTaxFor(s, { gstMode: 'RCM', stateCode: '29', gstin: '29AAACC1206D1ZO' }, 'GTA', 1_000_00).totalPaise).toBe(1_000_00);
  });

  it('taxes a customer without a GSTIN at the pickup state, under the charge set on the customer', () => {
    const s = { ...DEFAULT_SETTINGS, company: { ...DEFAULT_SETTINGS.company, stateCode: '29' } };
    const person = invoiceTaxFor(s, { gstMode: 'FORWARD', stateCode: null, gstin: null }, 'GTA', 1_000_00, '29');
    expect(person).toMatchObject({ gstMode: 'FORWARD', cgstPaise: 25_00, sgstPaise: 25_00, totalPaise: 1_050_00 });
    // Some unregistered recipients (a body corporate, a factory, a firm) still pay GTA tax under reverse charge.
    expect(invoiceTaxFor(s, { gstMode: 'RCM', stateCode: null, gstin: null }, 'GTA', 1_000_00, '29')).toMatchObject({ gstMode: 'RCM', totalPaise: 1_000_00 });
    // The place of supply is where the goods are handed over, not the customer's address.
    expect(invoiceTaxFor(s, { gstMode: 'FORWARD', stateCode: '29', gstin: null }, 'GTA', 1_000_00, '27')).toMatchObject({ igstPaise: 50_00, cgstPaise: 0 });
    expect(invoiceTaxFor(s, { gstMode: 'FORWARD', stateCode: null, gstin: '' }, 'EXEMPT', 1_000_00, '29').totalPaise).toBe(1_000_00);
  });
});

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
