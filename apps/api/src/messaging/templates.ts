/**
 * Every message the platform sends, with its parameters and its English wording. The wording is what the client
 * registers on DLT (SMS) and with Meta (WhatsApp); the provider settings map each kind (and language) to the
 * registered template id. Hindi and Kannada are in `locales.ts` (L20).
 */
import type { Language } from '../domain/languages';
import { PRESET_TEXTS, SIDE_NAMES } from '../domain/trip-messages';
import { DOCUMENT_NAMES, LOCALES } from './locales';

export interface MessageTemplate {
  params: readonly string[];
  /** A one-time code: sent over SMS unless the install allows WhatsApp for codes, never retried after it expires. */
  oneTimeCode?: boolean;
  /** Title for a push notification. */
  title: string;
  /** Sent to staff (the control room), so always in English. */
  staffOnly?: boolean;
  render(p: Record<string, string>): string;
}

const t = <P extends string>(params: readonly P[], title: string, render: (p: Record<P, string>) => string, oneTimeCode = false, staffOnly = false): MessageTemplate =>
  ({ params, title, oneTimeCode, staffOnly, render: render as (p: Record<string, string>) => string });

export const TEMPLATES = {
  LOGIN_CODE: t(['code'], 'Login code', (p) => `${p.code} is your login code. It is valid for 5 minutes. Do not share it.`, true),
  BOOKING_CODE: t(['code'], 'Booking code', (p) => `${p.code} is your booking code. It is valid for 5 minutes. Do not share it.`, true),
  DELIVERY_CODE: t(['tripNo', 'code'], 'Delivery code', (p) => `Delivery code for ${p.tripNo}: ${p.code}. Share it with the driver only after you receive the goods.`, true),
  PARTNER_NUMBER: t([], 'Sign-in refused', () => 'This number has a partner login, so it cannot sign in to book. Use another number.'),
  TRIP_ASSIGNED: t(['tripNo', 'from', 'to', 'vehicle', 'pickupName', 'reportBy'], 'New trip',
    (p) => `Trip ${p.tripNo}: ${p.from} to ${p.to}, vehicle ${p.vehicle}. Report at ${p.pickupName} by ${p.reportBy}.`),
  ROUTE_ASSIGNED: t(['routeNo', 'hub', 'stops', 'vehicle', 'reportBy'], 'New route',
    (p) => `Route ${p.routeNo}: ${p.stops} deliveries from ${p.hub}, vehicle ${p.vehicle}. Report at ${p.hub} by ${p.reportBy}.`),
  IN_TRANSIT: t(['consignment', 'from', 'vehicle', 'expectedBy', 'trackUrl'], 'On its way',
    (p) => `Consignment ${p.consignment} from ${p.from} is on its way in vehicle ${p.vehicle}. Expected by ${p.expectedBy}.${p.trackUrl ? ` Track: ${p.trackUrl}` : ''}`),
  DELIVERED: t(['orderNo', 'from', 'to', 'consignment'], 'Delivered',
    (p) => `Delivered: order ${p.orderNo} (${p.from} to ${p.to}), consignment ${p.consignment}. Proof of delivery is available in your account.`),
  DOCUMENT_EXPIRING: t(['document', 'subject', 'days'], 'Document expiring',
    (p) => `Reminder: the ${p.document} of ${p.subject} expires in ${p.days} day(s). Please renew it and share the new copy, or trips cannot be assigned.`),
  DOCUMENT_EXPIRED: t(['document', 'subject'], 'Document expired',
    (p) => `Reminder: the ${p.document} of ${p.subject} has expired. Please renew it and share the new copy, or trips cannot be assigned.`),
  SOS: t(['who', 'phone', 'vehicle', 'tripNo', 'note', 'where'], 'SOS',
    (p) => `SOS from ${p.who} (${p.phone}), vehicle ${p.vehicle}, trip ${p.tripNo}.${p.note ? ' ' + p.note : ''}${p.where}`, false, true),
  NEW_OFFER: t(['from', 'to', 'earning'], 'New order offer', (p) => `New order: ${p.from} to ${p.to}, you earn ${p.earning}. Open the app to accept.`),
  // Trip safeguards (L21).
  PICKUP_CODE: t(['tripNo', 'code', 'vehicle'], 'Pickup code',
    (p) => `Pickup code for trip ${p.tripNo}: ${p.code}. Give it to the driver of ${p.vehicle} only when you hand over the goods.`),
  TRIP_MESSAGE: t(['from', 'tripNo', 'text'], 'Message about your trip', (p) => `${p.from} (trip ${p.tripNo}): ${p.text}`),
  DELIVERY_RETURNING: t(['orderNo', 'pickupName', 'charge'], 'Delivery not completed',
    (p) => `Order ${p.orderNo} could not be delivered: the receiver was not available. The goods are being returned to ${p.pickupName}.${p.charge ? ` Return charge: ${p.charge}.` : ''}`),
  DELIVERY_HELD: t(['orderNo'], 'Delivery not completed',
    (p) => `Order ${p.orderNo} could not be delivered: the receiver was not available. We are holding the goods and will call you to arrange delivery.`),
  TRIP_CANCELLED: t(['tripNo'], 'Trip cancelled', (p) => `Trip ${p.tripNo} was cancelled by the customer. Do not go to the pickup.`),
  DROP_CHANGED: t(['tripNo', 'dropName', 'dropAddress'], 'Drop changed',
    (p) => `Trip ${p.tripNo}: the drop has changed to ${p.dropName}, ${p.dropAddress}. Open the app for the new route.`),
  TICKET_RECEIVED: t(['ticketNo', 'hours', 'days'], 'Complaint received',
    (p) => `We have received your complaint ${p.ticketNo}. We will reply within ${p.hours} hours and resolve it within ${p.days} days.`),
  TICKET_ACKNOWLEDGED: t(['ticketNo'], 'Complaint acknowledged', (p) => `Your complaint ${p.ticketNo} is being looked into.`),
  TICKET_REPLY: t(['ticketNo'], 'Reply to your complaint', (p) => `There is a reply to your complaint ${p.ticketNo}. Open the app to read it.`),
  TICKET_RESOLVED: t(['ticketNo'], 'Complaint resolved',
    (p) => `Your complaint ${p.ticketNo} is resolved. Open the app to see what was done; reopen it there if you are not satisfied.`),
  TERMS_CHANGED: t(['version', 'date'], 'Your terms are changing',
    (p) => `Your partner terms change on ${p.date} (version ${p.version}). Open the app to read what changes.`),
  DEACTIVATION_NOTICE: t(['date', 'contact'], 'Notice about your account',
    (p) => `There is a notice about your partner account, taking effect on ${p.date}. Open the app to read the reasons and to appeal${p.contact ? `; if you cannot sign in, call ${p.contact}` : ''}.`),
  APPEAL_DECIDED: t([], 'Your appeal is decided', () => 'Your appeal has been decided. Open the app to read the decision.'),
  // The receiver's day (L36).
  DELIVERY_WINDOW: t(['orderNo', 'store', 'window', 'trackUrl'], 'Delivery today',
    (p) => `Your order ${p.orderNo} from ${p.store} arrives today, ${p.window}. Leave instructions for the driver or change the slot: ${p.trackUrl}`),
  DELIVERY_NEXT: t(['orderNo', 'minutes', 'trackUrl'], 'You are next',
    (p) => `You are next: the driver with order ${p.orderNo} arrives in about ${p.minutes} minutes. Track: ${p.trackUrl}`),
  DELIVERY_WINDOW_CHANGED: t(['orderNo', 'store', 'window', 'trackUrl'], 'Delivery time changed',
    (p) => `New delivery time for your order ${p.orderNo} from ${p.store}: today, ${p.window}. Track it or leave instructions for the driver: ${p.trackUrl}`),
  // Reverse pickups (L43): to the person handing the goods over.
  PICKUP_WINDOW: t(['orderNo', 'store', 'window', 'trackUrl'], 'Pickup today',
    (p) => `We collect order ${p.orderNo} for ${p.store} from you today, ${p.window}. Keep it ready; leave instructions for the driver: ${p.trackUrl}`),
  PICKUP_WINDOW_CHANGED: t(['orderNo', 'store', 'window', 'trackUrl'], 'Pickup time changed',
    (p) => `New pickup time for order ${p.orderNo} for ${p.store}: today, ${p.window}. Track it or leave instructions for the driver: ${p.trackUrl}`),
  PICKUP_NEXT: t(['orderNo', 'minutes', 'trackUrl'], 'You are next',
    (p) => `You are next: the driver collecting order ${p.orderNo} arrives in about ${p.minutes} minutes. Track: ${p.trackUrl}`),
  DELIVERY_MISSED: t(['orderNo', 'trackUrl'], 'We missed you',
    (p) => `We could not deliver order ${p.orderNo} today. We are holding it: choose another delivery slot here: ${p.trackUrl}`),
} as const satisfies Record<string, MessageTemplate>;

export type MessageKind = keyof typeof TEMPLATES;
export const MESSAGE_KINDS = Object.keys(TEMPLATES) as MessageKind[];
/** The kinds people receive in their own language (SOS goes to the control room in English). */
export type TranslatedKind = Exclude<MessageKind, 'SOS'>;

/** The language a kind is actually sent in: staff messages stay in English. */
export const languageFor = (kind: MessageKind, wanted: Language): Language => ((TEMPLATES[kind] as MessageTemplate).staffOnly ? 'en' : wanted);

function local(kind: MessageKind, lang: Language) {
  if (lang === 'en' || kind === 'SOS') return null;
  return LOCALES[lang][kind];
}

/**
 * The parameters as they read in a language: a document type becomes its name, and a tracking link opens the page in
 * that language. What a provider is given to fill a registered template with, and what `renderMessage` is given.
 */
export function localParams(params: Record<string, string>, lang: Language): Record<string, string> {
  const out = { ...params };
  if (out.document && Object.hasOwn(DOCUMENT_NAMES[lang], out.document)) out.document = DOCUMENT_NAMES[lang][out.document];
  // A preset trip message (L21) reads in the reader's language, from a sender named in it.
  if (out.preset && Object.hasOwn(PRESET_TEXTS[lang], out.preset)) out.text = PRESET_TEXTS[lang][out.preset as keyof (typeof PRESET_TEXTS)['en']];
  if (out.side && Object.hasOwn(SIDE_NAMES[lang], out.side)) out.from = SIDE_NAMES[lang][out.side as keyof (typeof SIDE_NAMES)['en']];
  if (out.trackUrl && lang !== 'en') {
    try {
      const url = new URL(out.trackUrl);
      url.searchParams.set('lang', lang);
      out.trackUrl = url.toString();
    } catch {
      /* not a full address: left as it is */
    }
  }
  return out;
}

/** The text for a kind in a language, with every declared parameter present (missing ones read as empty). */
export function renderMessage(kind: MessageKind, params: Record<string, string>, lang: Language = 'en'): string {
  const tpl: MessageTemplate = TEMPLATES[kind];
  const full = Object.fromEntries(tpl.params.map((k) => [k, params[k] ?? '']));
  return (local(kind, lang) ?? tpl).render(full);
}

/** The push title for a kind in a language. */
export const messageTitle = (kind: MessageKind, lang: Language = 'en'): string => (local(kind, lang) ?? (TEMPLATES[kind] as MessageTemplate)).title;
