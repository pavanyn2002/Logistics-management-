/** The checkout slot picker a store embeds (PRD STF-3; task L34): what the console checks and shows. */

export interface EmbedSettings { id: string; embedKey: string | null; embedOrigins: string[] }

export const MAX_EMBED_ORIGINS = 10;

/** The sites typed one per line (or separated by commas), blank lines dropped. */
export const originsFrom = (text: string): string[] =>
  text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

/** As the server checks them: the address of each site only, https (http only to this machine, for testing). */
export function originsError(text: string): string | undefined {
  const list = originsFrom(text);
  if (list.length > MAX_EMBED_ORIGINS) return `At most ${MAX_EMBED_ORIGINS} sites`;
  for (const raw of list) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return `"${raw}" is not a web address`;
    }
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return `"${raw}": the site's address only, with no path`;
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return `"${raw}" must start with https://`;
  }
  return undefined;
}

export type SnippetFlavour = 'html' | 'shopify';

/**
 * The code a store pastes where the checkout asks for the delivery slot. `base` is this install's address.
 * - html: any checkout page with its own PIN code field (#shipping-pincode); hidden inputs delivery_hold, delivery_slot
 *   and delivery_hub go to the store's server with the form.
 * - shopify: the cart page (Shopify's checkout itself takes no scripts): a PIN code box of its own, and the choice saved
 *   as cart attributes, which Shopify copies onto the order for the connector (`attributes[...]`, in the form id="cart").
 */
export function pickerSnippet(base: string, key: string, flavour: SnippetFlavour = 'html'): string {
  const root = base.replace(/\/+$/, '');
  const script = `<script src="${root}/api/v1/embed/slot-picker.js" async></script>`;
  const targets = 'data-target="#delivery-hold" data-slot-target="#delivery-slot" data-hub-target="#delivery-hub"';
  if (flavour === 'shopify') {
    const hidden = (id: string, name: string) => `<input type="hidden" id="${id}" name="attributes[${name}]" form="cart">`;
    return `<label for="delivery-pincode">Delivery PIN code</label> <input id="delivery-pincode" inputmode="numeric" maxlength="6" autocomplete="postal-code">`
      + `<div data-lms-slot-picker data-key="${key}" data-pincode-input="#delivery-pincode" ${targets}></div>`
      + `${hidden('delivery-hold', 'delivery_hold')}${hidden('delivery-slot', 'delivery_slot')}${hidden('delivery-hub', 'delivery_hub')}${script}`;
  }
  const hidden = (id: string, name: string) => `<input type="hidden" id="${id}" name="${name}">`;
  return `<div data-lms-slot-picker data-key="${key}" data-pincode-input="#shipping-pincode" ${targets}></div>`
    + `${hidden('delivery-hold', 'delivery_hold')}${hidden('delivery-slot', 'delivery_slot')}${hidden('delivery-hub', 'delivery_hub')}${script}`;
}
