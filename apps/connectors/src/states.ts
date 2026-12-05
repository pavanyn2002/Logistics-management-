/**
 * Indian state codes as stores write them (Shopify's province codes, WooCommerce's state codes, both close to ISO
 * 3166-2:IN) to the two-digit GST state codes the platform takes. Where the stores differ, every spelling is listed.
 */
const GST_BY_STORE_CODE: Record<string, string> = {
  JK: '01', HP: '02', PB: '03', CH: '04', UK: '05', UT: '05', UA: '05', HR: '06', DL: '07', RJ: '08', UP: '09', BR: '10',
  SK: '11', AR: '12', NL: '13', MN: '14', MZ: '15', TR: '16', ML: '17', AS: '18', WB: '19', JH: '20', OR: '21', OD: '21',
  CT: '22', CG: '22', MP: '23', GJ: '24', DD: '26', DN: '26', DH: '26', MH: '27', KA: '29', GA: '30', LD: '31', KL: '32',
  TN: '33', PY: '34', AN: '35', TS: '36', TG: '36', AP: '37', LA: '38',
};

/** The GST state code for a store's state code ("KA", "IN-KA"), or null when it is not an Indian state. */
export function gstStateCode(storeCode: string | null | undefined): string | null {
  if (!storeCode) return null;
  const code = storeCode.trim().toUpperCase().replace(/^IN-/, '');
  if (/^[0-9]{2}$/.test(code)) return code;
  return GST_BY_STORE_CODE[code] ?? null;
}
