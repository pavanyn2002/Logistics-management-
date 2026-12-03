/**
 * Every message the platform sends, with its parameters and its English wording. The wording is what the client
 * registers on DLT (SMS) and with Meta (WhatsApp); the provider settings map each kind to the registered template id.
 * Translations come with L20.
 */
export interface MessageTemplate {
  params: readonly string[];
  /** A one-time code: sent over SMS unless the install allows WhatsApp for codes, never retried after it expires. */
  oneTimeCode?: boolean;
  /** Title for a push notification. */
  title: string;
  render(p: Record<string, string>): string;
}

const t = <P extends string>(params: readonly P[], title: string, render: (p: Record<P, string>) => string, oneTimeCode = false): MessageTemplate =>
  ({ params, title, oneTimeCode, render: render as (p: Record<string, string>) => string });

export const TEMPLATES = {
  LOGIN_CODE: t(['code'], 'Login code', (p) => `${p.code} is your login code. It is valid for 5 minutes. Do not share it.`, true),
  BOOKING_CODE: t(['code'], 'Booking code', (p) => `${p.code} is your booking code. It is valid for 5 minutes. Do not share it.`, true),
  DELIVERY_CODE: t(['tripNo', 'code'], 'Delivery code', (p) => `Delivery code for ${p.tripNo}: ${p.code}. Share it with the driver only after you receive the goods.`, true),
  PARTNER_NUMBER: t([], 'Sign-in refused', () => 'This number has a partner login, so it cannot sign in to book. Use another number.'),
  TRIP_ASSIGNED: t(['tripNo', 'from', 'to', 'vehicle', 'pickupName', 'reportBy'], 'New trip',
    (p) => `Trip ${p.tripNo}: ${p.from} to ${p.to}, vehicle ${p.vehicle}. Report at ${p.pickupName} by ${p.reportBy}.`),
  IN_TRANSIT: t(['consignment', 'from', 'vehicle', 'expectedBy', 'trackUrl'], 'On its way',
    (p) => `Consignment ${p.consignment} from ${p.from} is on its way in vehicle ${p.vehicle}. Expected by ${p.expectedBy}.${p.trackUrl ? ` Track: ${p.trackUrl}` : ''}`),
  DELIVERED: t(['orderNo', 'from', 'to', 'consignment'], 'Delivered',
    (p) => `Delivered: order ${p.orderNo} (${p.from} to ${p.to}), consignment ${p.consignment}. Proof of delivery is available in your account.`),
  DOCUMENT_EXPIRING: t(['document', 'subject', 'days'], 'Document expiring',
    (p) => `Reminder: ${p.document} of ${p.subject} expires in ${p.days} day(s). Please renew it and share the new copy, or trips cannot be assigned.`),
  DOCUMENT_EXPIRED: t(['document', 'subject'], 'Document expired',
    (p) => `Reminder: ${p.document} of ${p.subject} has expired. Please renew it and share the new copy, or trips cannot be assigned.`),
  SOS: t(['who', 'phone', 'vehicle', 'tripNo', 'note', 'where'], 'SOS',
    (p) => `SOS from ${p.who} (${p.phone}), vehicle ${p.vehicle}, trip ${p.tripNo}.${p.note ? ' ' + p.note : ''}${p.where}`),
  NEW_OFFER: t(['from', 'to', 'earning'], 'New order offer', (p) => `New order: ${p.from} to ${p.to}, you earn ${p.earning}. Open the app to accept.`),
} as const satisfies Record<string, MessageTemplate>;

export type MessageKind = keyof typeof TEMPLATES;
export const MESSAGE_KINDS = Object.keys(TEMPLATES) as MessageKind[];

/** The text for a kind, with every declared parameter present (missing ones read as empty). */
export function renderMessage(kind: MessageKind, params: Record<string, string>): string {
  const tpl: MessageTemplate = TEMPLATES[kind];
  const full = Object.fromEntries(tpl.params.map((k) => [k, params[k] ?? '']));
  return tpl.render(full);
}
