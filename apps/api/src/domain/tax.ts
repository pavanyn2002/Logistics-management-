import type { GstMode } from '@prisma/client';
import { GstResult, computeGst } from './money';
import type { AppSettings } from './settings';

/**
 * How an order is taxed (PRD TAX-1), chosen per service type by the client's accountant and fixed on the order when it
 * is created, so a later change of setting never re-taxes it. Definitions as changed on 1 Nov 2026 (Compliance §0.3):
 * - GTA: a goods transport agency issuing a consignment note; reverse or forward charge as the customer is set up,
 *   at the GTA forward rate (5% or 18%).
 * - DELIVERY: a delivery service supplied through an e-commerce operator; 5%, charged by the operator, which pays it
 *   under section 9(5) for drivers who need not register.
 * - EXEMPT: road transport without a consignment note (plain vehicle hire); no GST.
 */
export type TaxModeCode = 'GTA' | 'DELIVERY' | 'EXEMPT';
export const TAX_MODES: readonly TaxModeCode[] = ['GTA', 'DELIVERY', 'EXEMPT'];

export interface InvoiceTaxInput {
  taxablePaise: number;
  taxMode: TaxModeCode;
  /** The customer's GST set-up; used only for GTA. */
  customerGstMode: GstMode;
  gtaForwardRateBps: number;
  deliveryRateBps: number;
  ourStateCode: string;
  customerStateCode: string | null;
}

/**
 * The GST an invoice to this customer would carry, from the install's settings. For a customer without a GSTIN the
 * place of supply is where the goods are handed over for transport, the pickup state (IGST Act s.12(8)(b); ⚠ verify
 * with the accountant), rather than its address. The charge stays as set on the customer: individuals are forward
 * charge, but some unregistered recipients (a body corporate, a factory, a firm) pay GTA tax under reverse charge.
 */
export function invoiceTaxFor(
  settings: Pick<AppSettings, 'gst' | 'company'>,
  customer: { gstMode: GstMode; stateCode: string | null; gstin: string | null },
  taxMode: TaxModeCode,
  taxablePaise: number,
  pickupState?: string,
) {
  const registered = !!customer.gstin;
  return computeInvoiceTax({
    taxablePaise, taxMode, customerGstMode: customer.gstMode, gtaForwardRateBps: settings.gst.forwardRateBps,
    deliveryRateBps: settings.gst.deliveryRateBps, ourStateCode: settings.company.stateCode,
    customerStateCode: registered ? customer.stateCode : (pickupState ?? customer.stateCode),
  });
}

/** The GST on an invoice, and the charge it was raised under (null when exempt). */
export function computeInvoiceTax(input: InvoiceTaxInput): GstResult & { gstMode: GstMode | null } {
  const place = { taxablePaise: input.taxablePaise, ourStateCode: input.ourStateCode, customerStateCode: input.customerStateCode };
  switch (input.taxMode) {
    case 'GTA':
      return { ...computeGst({ ...place, mode: input.customerGstMode, forwardRateBps: input.gtaForwardRateBps }), gstMode: input.customerGstMode };
    case 'DELIVERY':
      return { ...computeGst({ ...place, mode: 'FORWARD', forwardRateBps: input.deliveryRateBps }), gstMode: 'FORWARD' };
    case 'EXEMPT':
      return { rateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: input.taxablePaise, gstMode: null };
    default:
      // A mode that does not exist must not silently issue an untaxed invoice.
      throw new Error(`Unknown tax mode ${String(input.taxMode)}`);
  }
}
