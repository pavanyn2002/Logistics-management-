import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../common/auth';
import { ROTATION_OVERLAP_DEFAULT_HOURS, ROTATION_OVERLAP_MAX_HOURS, WEBHOOK_EVENTS } from '../domain/webhooks';

/**
 * The storefront and platform API as an OpenAPI 3.1 document, with examples (PRD STF-1; task L33), served at
 * GET /api/v1/platform/openapi.json. `docs/PLATFORM_API.md` is the prose guide; a test keeps this document's paths and
 * the API's routes the same.
 */

type Obj = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const str = (description?: string, extra: Obj = {}) => ({ type: 'string', ...(description ? { description } : {}), ...extra });
const int = (description?: string, extra: Obj = {}) => ({ type: 'integer', ...(description ? { description } : {}), ...extra });
const num = (description?: string) => ({ type: 'number', ...(description ? { description } : {}) });
const bool = (description?: string) => ({ type: 'boolean', ...(description ? { description } : {}) });
const nullable = (schema: Obj) => ({ anyOf: [schema, { type: 'null' }] });
const obj = (properties: Obj, required: string[] = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const arr = (items: Obj) => ({ type: 'array', items });
const json = (schema: Obj, example: unknown) => ({ 'application/json': { schema, example } });

const ERROR_RESPONSES = {
  400: { description: 'The body or parameters are not valid; unknown fields are refused.', content: json(ref('Error'), { code: 'BAD_REQUEST', message: 'dropPincode must be a six-digit PIN code' }) },
  401: { description: 'Missing, unknown or revoked API key.', content: json(ref('Error'), { code: 'API_KEY_INVALID', message: 'API key is missing or invalid' }) },
  403: { description: 'The operator has switched the API channel off.', content: json(ref('Error'), { code: 'CHANNEL_CLOSED', message: 'Platform API orders are switched off for this install.' }) },
  429: { description: 'Too many requests; `Retry-After` says when to try again.', content: json(ref('Error'), { code: 'RATE_LIMITED', message: 'Too many requests' }) },
};
const errors = (...codes: (keyof typeof ERROR_RESPONSES)[]) => Object.fromEntries(codes.map((c) => [c, ERROR_RESPONSES[c]]));
const refused = (status: 404 | 409 | 422, description: string, code: string, message: string) => ({ [status]: { description, content: json(ref('Error'), { code, message }) } });

const REF_PARAM = { name: 'ref', in: 'path', required: true, description: 'Your externalRef of the order.', schema: str(undefined, { pattern: '^[A-Za-z0-9._:-]{1,100}$' }) };
const query = (name: string, schema: Obj, description: string, required = false) => ({ name, in: 'query', required, description, schema });

// ---------- examples ----------

const HUB = {
  code: 'WH-01', name: 'Jayanagar store', kind: 'STORE', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
  city: { code: 'bengaluru', name: 'Bengaluru' }, openingHours: { mon: [['09:00', '21:00']] }, holidays: ['2026-12-25'], vehicleTypes: ['TWO_WHEELER', 'THREE_WHEELER'], priority: 1, active: true,
};
const DELIVERY_FIGURES = {
  routes: int(), drops: int(), delivered: int(), failed: int(), open: int('Drops not yet made or failed.'),
  promised: int("Finished drops with a promise: the slot's end, or the expected delivery time."), onTime: int('Of those, delivered by the promise.'),
  onTimeBps: nullable(int('onTime over promised, in basis points (8333 is 83.33%).')),
  dropsPerRoute: nullable(num('Finished drops per route, to one decimal.')), dropsPerHour: nullable(num("Finished drops per hour from the route's start to its last drop.")),
  costPaise: nullable(int("Your share of the routes' cost (their trips' hire and own costs: wage, vehicle, fuel, tolls), an equal share per order; null unless you deliver your own goods.")), costPerDropPaise: nullable(int('Cost over drops delivered; null as costPaise is.')),
  failReasons: obj({}, []),
};
const FIGURES = {
  routes: 2, drops: 18, delivered: 16, failed: 2, open: 0, promised: 18, onTime: 15, onTimeBps: 8333, dropsPerRoute: 9, dropsPerHour: 2.6,
  costPaise: 2400_00, costPerDropPaise: 150_00, failReasons: { RECEIVER_ABSENT: 2 },
};
const DELIVERY_REPORT = {
  from: '2026-12-08', to: '2026-12-08', costShown: true, truncated: false,
  rows: [{ date: '2026-12-08', hubId: '6b1d8f3a-2c4e-4f6a-8b0c-1d2e3f4a5b6c', hub: { id: '6b1d8f3a-2c4e-4f6a-8b0c-1d2e3f4a5b6c', code: 'WH-01', name: 'Jayanagar store' }, ...FIGURES }],
  slots: [{ window: '10:00-12:00', delivered: 8, failed: 1, promised: 9, onTime: 8, onTimeBps: 8889 }, { window: '14:00-16:00', delivered: 8, failed: 1, promised: 9, onTime: 7, onTimeBps: 7778 }],
  totals: FIGURES,
};
const SLOT = { slotId: '1d1f7a0e-4b6a-4c55-9b1e-2f1a6b0c9d11@2026-12-08', date: '2026-12-08', from: '10:00', to: '12:00', startsAt: '2026-12-08T04:30:00.000Z', endsAt: '2026-12-08T06:30:00.000Z', cutoffAt: '2026-12-08T03:30:00.000Z', feePaise: 0 };
const PLACE = (name: string, address: string, pincode: string, lat: number, lng: number) => ({ name, address, city: 'Bengaluru', state: '29', pincode, lat, lng });
const ORDER = {
  id: '8a6c1e52-7d0f-4a8e-9a43-2e7f0c6b5d10', orderNo: 'ORD/2026-27/000123', externalRef: 'SHOP-1001', status: 'ASSIGNED', serviceType: 'CITY_SCHEDULED',
  pricePaise: 12050, pricing: 'RATE_CARD', fareLines: [{ code: 'FREIGHT', label: 'Freight', amountPaise: 12050 }], quoteId: null, helpers: 0, hubCode: 'WH-01',
  slot: { slotId: SLOT.slotId, date: SLOT.date, from: SLOT.from, to: SLOT.to, startsAt: SLOT.startsAt, endsAt: SLOT.endsAt },
  pickup: PLACE('Jayanagar store', '9th Main, Jayanagar', '560011', 12.93, 77.58), drop: PLACE('Asha', '12, 4th Cross, BTM 2nd Stage', '560076', 12.91, 77.61),
  material: 'Groceries', weightKg: 12, packages: 2, volumeL: null, vehicleType: 'THREE_WHEELER', reportingAt: '2026-12-08T04:30:00.000Z', expectedDeliveryAt: '2026-12-08T06:30:00.000Z',
  trip: { tripNo: 'TRP/2026-27/000456', status: 'ASSIGNED', lrNumber: null, trackingUrl: 'https://logistics.example.in/track/Xy7…', pickupCode: null },
  codPaise: 149950, fareAtDrop: false, toHub: false, transferToHubCode: null, attempts: 1, cod: null,
  createdAt: '2026-12-06T10:15:00.000Z', updatedAt: '2026-12-08T03:55:00.000Z',
};
const REMITTANCE = {
  id: '3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d', remittanceNo: 'COD/2026-27/000012', customerId: '6f5e4d3c-2b1a-4c0d-9e8f-7a6b5c4d3e2f',
  customer: { id: '6f5e4d3c-2b1a-4c0d-9e8f-7a6b5c4d3e2f', name: 'Acme Stores' }, status: 'PAID', codPaise: 2655100, nettedPaise: 105200, totalPaise: 2549900, reference: 'HDFCR52026120912345',
  createdAt: '2026-12-09T05:00:00.000Z', paidAt: '2026-12-09T09:30:00.000Z',
};
const ORDER_BODY = {
  externalRef: 'SHOP-1001', serviceType: 'CITY_SCHEDULED', hubCode: 'WH-01', slotId: SLOT.slotId, slotHoldId: '5c0a8f6e-1d2b-4e3f-8a9b-0c1d2e3f4a5b',
  dropName: 'Asha', dropAddress: '12, 4th Cross, BTM 2nd Stage', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61,
  consigneePhone: '9876543210', material: 'Groceries', weightKg: 12, packages: 2, vehicleType: 'THREE_WHEELER', reportingAt: '2026-12-08T04:30:00.000Z',
};
const QUOTE = {
  quoteId: '0f9e8d7c-6b5a-4c3d-2e1f-0a9b8c7d6e5f', expiresAt: '2026-12-06T10:25:00.000Z', serviceType: 'CITY_ON_DEMAND', vehicleType: 'THREE_WHEELER', vehicleName: 'Three-wheeler',
  pricePaise: 23400, currency: 'INR', pricing: 'FARE_ENGINE', estimated: true, distanceKm: 7, durationMin: 28,
  lines: [{ code: 'BASE', label: 'Base fare', amountPaise: 9000 }, { code: 'DISTANCE', label: '7 km', amountPaise: 14400 }], city: 'Bengaluru', cityCode: 'bengaluru', transitDays: 0,
};
const WEBHOOK_ORDER = { orderNo: ORDER.orderNo, externalRef: 'SHOP-1001', hubCode: 'WH-01' };
const WEBHOOK_TRIP = { tripNo: 'TRP/2026-27/000456', status: 'AT_DROP', previousStatus: 'IN_TRANSIT', changedAt: '2026-12-03T08:59:58.000Z', milestone: 'at_drop', returnToSender: false, failReason: null, trackingUrl: 'https://logistics.example.in/track/Xy7…' };
const WEBHOOK_ROUTE = { routeNo: 'RTE/2026-27/000031', date: '2026-12-08', startsAt: '2026-12-08T04:30:00.000Z', endsAt: '2026-12-08T12:30:00.000Z', stopSeq: 4, plannedArrivalAt: '2026-12-08T05:42:00.000Z' };
const EVENT_ID = '3b6f2c1a-9d8e-4f7a-b6c5-d4e3f2a1b0c9';
const WEBHOOK_EXAMPLES: Record<string, Obj> = {
  'order.created': { order: { ...WEBHOOK_ORDER, status: 'OPEN' } },
  'order.cancelled': { order: { ...WEBHOOK_ORDER, status: 'CANCELLED' } },
  'order.slot_changed': { order: WEBHOOK_ORDER, slot: { slotId: SLOT.slotId, date: SLOT.date, from: '14:00', to: '16:00', startsAt: '2026-12-08T08:30:00.000Z', endsAt: '2026-12-08T10:30:00.000Z' } },
  'order.eta_changed': { order: WEBHOOK_ORDER, route: { routeNo: WEBHOOK_ROUTE.routeNo, date: WEBHOOK_ROUTE.date, stopSeq: 4, plannedArrivalAt: '2026-12-08T07:10:00.000Z', previousPlannedArrivalAt: '2026-12-08T06:40:00.000Z' } },
  'trip.assigned': { order: WEBHOOK_ORDER, trip: { ...WEBHOOK_TRIP, status: 'ASSIGNED', previousStatus: undefined, milestone: 'assigned' }, route: WEBHOOK_ROUTE },
  'trip.status_changed': { order: WEBHOOK_ORDER, trip: WEBHOOK_TRIP, route: WEBHOOK_ROUTE },
  'order.delivered': { order: { ...WEBHOOK_ORDER, status: 'DELIVERED' }, trip: { tripNo: WEBHOOK_TRIP.tripNo }, pod: { receiverName: 'Asha', otpVerified: true, verifiedAt: '2026-12-08T06:05:00.000Z' } },
  'order.returned': { order: { ...WEBHOOK_ORDER, status: 'RETURNED' }, trip: { tripNo: WEBHOOK_TRIP.tripNo }, pod: { receiverName: 'Store manager', otpVerified: true, verifiedAt: '2026-12-08T09:10:00.000Z' } },
};
const WEBHOOK_TEXT: Record<string, string> = {
  'order.created': 'An order was created for you (by this API, or by the operator on your account through it).',
  'order.cancelled': 'The order was cancelled, by you or by the operator.',
  'order.slot_changed': 'The order was moved to another delivery slot.',
  'order.eta_changed': "The operator re-planned the order's route on the road and the expected arrival at its drop moved by 15 minutes or more from the last time you were sent (with `trip.*` events or an earlier change), earlier or later: `route.plannedArrivalAt` and `previousPlannedArrivalAt` (null when no time had been sent: an order added on the road). For a reverse pickup the drop is the hub.",
  'trip.assigned': 'A vehicle was given the order. On a route, `route` names it and the order\'s drop stop.',
  'trip.status_changed': 'The trip moved on: at the pickup, loaded, at the drop, delivered, held after a failed attempt (`failReason`), returning, and so on. `milestone` is carrier-neutral.',
  'order.delivered': 'The proof of delivery was checked by the operator: the order is delivered.',
  'order.returned': 'The goods are back with the sender and the proof of the return was checked.',
};

// ---------- the document ----------

const PLATFORM_ORDER_SCHEMA = obj({
  id: str(), orderNo: str(), externalRef: nullable(str()), status: str('OPEN, ASSIGNED, IN_PROGRESS, DELIVERED, RETURNED, CANCELLED, …'), serviceType: str(),
  pricePaise: int('Your price in paise.'), pricing: nullable(str('RATE_CARD, FARE_ENGINE or MANUAL')), fareLines: nullable(arr(obj({ code: str(), label: str(), amountPaise: int() }))),
  quoteId: nullable(str()), helpers: int(), hubCode: nullable(str()), slot: nullable(ref('BookedSlot')), pickup: ref('Place'), drop: ref('Place'),
  material: str(), weightKg: int(), packages: nullable(int()), volumeL: nullable(int()), vehicleType: str(), reportingAt: str(undefined, { format: 'date-time' }), expectedDeliveryAt: nullable(str(undefined, { format: 'date-time' })),
  trip: nullable(obj({ tripNo: str(), status: str(), lrNumber: nullable(str()), trackingUrl: nullable(str()), pickupCode: nullable(str('The handover code, while the vehicle is on its way to or at the pickup.')) })),
  codPaise: int('Cash on delivery the driver takes for you at the drop, in paise; 0 for none.'), fareAtDrop: bool('The receiver pays the fare at the drop.'),
  toHub: bool('A reverse pickup: collected at the drop address sent and brought to the hub.'),
  transferToHubCode: nullable(str('A transfer between your hubs: the code of the hub it is delivered to.')), attempts: int('Delivery attempts made or booked: 2 after a missed delivery is booked in another slot.'),
  cod: nullable(obj({ amountPaise: int(), mode: str('CASH or UPI'), collectedAt: str(undefined, { format: 'date-time' }), remittanceNo: nullable(str('The statement it was paid on to you in, once drafted.')) })),
  createdAt: str(undefined, { format: 'date-time' }), updatedAt: str(undefined, { format: 'date-time' }),
});

const REMITTANCE_FIELDS = {
  id: str(), remittanceNo: str(), customerId: str(), customer: obj({ id: str(), name: str() }), status: str('DRAFT, PAID or CANCELLED'),
  codPaise: int('The cash on delivery collected for you on this statement.'),
  nettedPaise: int('Your unpaid delivery invoices taken off it, when that is agreed with you (listed on the statement); 0 otherwise.'),
  totalPaise: int('What is paid to you: codPaise less nettedPaise.'),
  reference: nullable(str('The bank transfer reference (UTR), once paid.')), createdAt: str(undefined, { format: 'date-time' }), paidAt: nullable(str(undefined, { format: 'date-time' })),
};
const REMITTANCE_SCHEMA = obj(REMITTANCE_FIELDS);

const ORDER_CREATE_SCHEMA = obj({
  externalRef: str('Your order id; sending it again returns the order already made.', { pattern: '^[A-Za-z0-9._:-]{1,100}$' }),
  serviceType: str(undefined, { enum: ['INTERCITY_FTL', 'CITY_ON_DEMAND', 'CITY_SCHEDULED'] }),
  hubCode: str('Your code of the hub it ships from; the pickup is then the hub\'s (send no pickup fields).'),
  slotId: str('A slot of that hub, from GET /platform/slots.'), slotHoldId: str('Your hold on that slot.', { format: 'uuid' }),
  pickupName: str(), pickupAddress: str(), pickupCity: str(), pickupState: str('Two-digit GST state code.'), pickupPincode: str(), pickupLat: num(), pickupLng: num(),
  dropName: str('Required unless transferToHubCode is sent.'), dropAddress: str('Required unless transferToHubCode is sent.'), dropCity: str('Required unless transferToHubCode is sent.'), dropState: str('Required unless transferToHubCode is sent.'), dropPincode: str(), dropLat: num(), dropLng: num(),
  consigneePhone: str('The receiver\'s mobile; gets the delivery code.'), material: str(), weightKg: int(undefined, { minimum: 1 }), packages: int(), volumeL: int(),
  declaredValueRupees: int(), isHazmat: bool(), isOdc: bool(), vehicleType: str(), reportingAt: str(undefined, { format: 'date-time' }), expectedDeliveryAt: str(undefined, { format: 'date-time' }),
  distanceKm: int(), notes: str(), helpers: int("At most the operator's limit (6 unless changed); more is refused with TOO_MANY_HELPERS.", { minimum: 0, maximum: 20 }), quoteId: str(undefined, { format: 'uuid' }),
  codPaise: int("Cash on delivery: the goods' value the driver takes from the receiver for you, in paise, up to the operator's limit.", { minimum: 0 }),
  fareAtDrop: bool('The receiver pays the fare at the drop, in cash or by UPI.'),
  toHub: bool('A reverse pickup (a return or exchange): with hubCode, the goods are collected at the drop address sent and brought to the hub; the slot is when they are collected. No codPaise or fareAtDrop.'),
  transferToHubCode: str("A transfer between two of your hubs (stock replenishment): with hubCode, the goods go from that hub to this one. Leave out the drop address (it is the receiving hub's), slotId, codPaise and fareAtDrop. The receiving hub's contact phone gets the delivery code."),
}, ['externalRef', 'serviceType', 'material', 'weightKg', 'vehicleType', 'reportingAt']);

const op = (summary: string, extra: Obj) => ({ summary, security: [{ apiKey: [] }], ...extra });

const ENDPOINT_ID = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
const ENDPOINT = { id: ENDPOINT_ID, clientId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', url: 'https://shop.example.in/hooks/logistics', events: [], active: true, offByOperator: false, previousSecretUntil: null, createdAt: '2026-12-08T04:00:00.000Z', updatedAt: '2026-12-08T04:00:00.000Z' };
const ENDPOINT_FIELDS = {
  id: str(), clientId: str(), url: str(), events: arr(str(undefined, { enum: [...WEBHOOK_EVENTS] })), active: bool(),
  offByOperator: bool('Switched off by the operator: only the operator can switch it on again.'),
  previousSecretUntil: nullable(str('After a rotation, until when the old secret still signs beside the new one.')), createdAt: str(), updatedAt: str(),
};
const WID_PARAM = { name: 'wid', in: 'path', required: true, description: 'The endpoint id.', schema: str(undefined, { format: 'uuid' }) };
const NO_ENDPOINT = refused(404, 'No such endpoint of yours.', 'NOT_FOUND', 'Webhook endpoint not found');
const ENDPOINT_BODY = {
  url: str('https; at most 500 characters, no user name, password or #fragment. Addresses on private networks are not sent to.'),
  events: arr(str(undefined, { enum: [...WEBHOOK_EVENTS] })),
};

function webhooks(): Obj {
  return Object.fromEntries(
    WEBHOOK_EVENTS.map((type) => [
      type,
      {
        post: {
          summary: WEBHOOK_TEXT[type],
          parameters: [
            { name: 'webhook-id', in: 'header', required: true, schema: str('msg_<event id>: the same on every try of this event; drop a repeat.') },
            { name: 'webhook-timestamp', in: 'header', required: true, schema: str('Unix seconds of this try; refuse one more than 5 minutes from your clock.') },
            { name: 'webhook-signature', in: 'header', required: true, schema: str('v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>">, keyed by the base64 part of your whsec_ secret; several may be listed, space-separated.') },
          ],
          requestBody: { required: true, content: json(ref('WebhookEnvelope'), { type, timestamp: '2026-12-08T05:41:07.120Z', sequence: 48213, data: { eventId: EVENT_ID, ...WEBHOOK_EXAMPLES[type] } }) },
          responses: { '2XX': { description: 'Received. Anything else, or no answer within 10 seconds, is tried again after 5 s, 5 min, 30 min, 2 h, 5 h, 10 h and 10 h.' } },
        },
      },
    ]),
  );
}

export function platformOpenApi(): Obj {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Logistics platform and storefront API',
      version: '1.0.0',
      description: 'Book deliveries from your store or marketplace: find the hub that serves an address, offer and hold delivery slots, create, change and cancel orders, follow them by webhook or by polling, and fetch the proof of delivery. Amounts are integer paise; times are ISO 8601 (slots also give local `from`/`to`). See docs/PLATFORM_API.md for the full guide.',
    },
    servers: [{ url: '/api/v1' }],
    components: {
      securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key', description: 'lms_<8>_<43>: shown once when the operator makes it.' } },
      schemas: {
        Error: obj({ code: str(), message: str(), details: {} }, ['code', 'message']),
        Place: obj({ name: str(), address: str(), city: str(), state: str(), pincode: nullable(str()), lat: nullable(num()), lng: nullable(num()) }),
        Hub: obj({ code: str(), name: str(), kind: str(), addressLine: str(), pincode: str(), lat: num(), lng: num(), city: obj({ code: str(), name: str() }), openingHours: { type: 'object' }, holidays: arr(str()), vehicleTypes: arr(str()), priority: int(), active: bool() }),
        DeliveryFigures: obj(DELIVERY_FIGURES),
        DeliveryReport: obj({
          from: str(), to: str(), costShown: bool('Whether the cost figures are given (to merchants delivering their own goods).'), truncated: bool('True when the range held more routes than one report reads: ask for fewer days.'),
          rows: arr(obj({ date: str(), hubId: str(), hub: nullable(obj({ id: str(), code: str(), name: str() })), ...DELIVERY_FIGURES })),
          slots: arr(obj({ window: str('HH:MM-HH:MM'), delivered: int(), failed: int(), promised: int(), onTime: int(), onTimeBps: nullable(int()) })),
          totals: ref('DeliveryFigures'),
        }),
        Slot: obj({ slotId: str('Opaque.'), date: str(), from: str(), to: str('May be 24:00.'), startsAt: str(), endsAt: str(), cutoffAt: str(), feePaise: int("The delivery fee a place in this slot adds to the order's fare, in paise (a fare line SLOT_FEE); 0 is free. Show it to the shopper before they choose.") }),
        BookedSlot: obj({ slotId: str(), date: str(), from: str(), to: str(), startsAt: str(), endsAt: str() }),
        PlatformOrder: PLATFORM_ORDER_SCHEMA,
        OrderCreate: ORDER_CREATE_SCHEMA,
        Remittance: REMITTANCE_SCHEMA,
        Quote: obj({ quoteId: str(), expiresAt: str(), serviceType: str(), vehicleType: str(), vehicleName: str(), pricePaise: int(), currency: str(), pricing: str(), estimated: bool(), distanceKm: nullable(int()), durationMin: nullable(int()), lines: arr(obj({ code: str(), label: str(), amountPaise: int() })), city: str(), cityCode: str(), transitDays: int() }),
        Event: obj({ at: str(), kind: str(undefined, { enum: ['ORDER_CREATED', 'TRIP_STATUS', 'ORDER_CANCELLED'] }), milestone: str(), tripNo: nullable(str()), tripStatus: nullable(str()) }),
        Pod: obj({ tripNo: str(), status: str(undefined, { enum: ['SUBMITTED', 'VERIFIED', 'REJECTED'] }), receiverName: nullable(str()), otpVerified: bool(), shortageNote: nullable(str()), submittedAt: str(), verifiedAt: nullable(str()), files: arr(obj({ id: str(), mime: str(), size: int(), path: str() })) }),
        WebhookEnvelope: obj({
          type: str(undefined, { enum: [...WEBHOOK_EVENTS, 'webhook.test'] }), timestamp: str(undefined, { format: 'date-time' }),
          sequence: int('Rises with every event. Of two trip events about one order, the higher is the later change: skip a trip event whose sequence is lower than one you already applied (a retry that arrived late). Compare trip events with trip events only.'),
          data: obj({
            eventId: str(), order: obj({ orderNo: str(), externalRef: nullable(str()), hubCode: nullable(str()), status: str('On order.* events.') }),
            trip: obj({ tripNo: str(), status: str(), previousStatus: str(), changedAt: nullable(str('When the trip reached this status: the `at` of the same step in the events list, so a webhook and a poll of one step can be matched.', { format: 'date-time' })), milestone: str(), returnToSender: bool(), failReason: nullable(str()), trackingUrl: nullable(str()) }),
            route: nullable(obj({ routeNo: str(), date: str(), startsAt: str(), endsAt: str(), stopSeq: nullable(int()), plannedArrivalAt: nullable(str()), previousPlannedArrivalAt: nullable(str('On order.eta_changed.')) })),
            slot: ref('BookedSlot'), pod: obj({ receiverName: nullable(str()), otpVerified: bool(), verifiedAt: str() }),
          }, ['eventId', 'order']),
        }, ['type', 'timestamp', 'sequence', 'data']),
        WebhookEndpoint: obj(ENDPOINT_FIELDS),
      },
    },
    paths: {
      '/platform/openapi.json': { get: { summary: 'This document.', security: [], responses: { 200: { description: 'OpenAPI 3.1' } } } },
      '/platform/cod/remittances': {
        get: op('Your cash on delivery statements, newest first.', { responses: { 200: { description: 'OK', content: json(obj({ items: arr(ref('Remittance')) }), { items: [REMITTANCE] }) }, ...errors(401, 429) } }),
      },
      '/platform/cod/remittances/{id}': {
        get: op('A statement with the collections on it, and any of your delivery invoices taken off it.', {
          parameters: [{ name: 'id', in: 'path', required: true, schema: str(undefined, { format: 'uuid' }) }],
          responses: {
            200: {
              description: 'OK',
              content: json(obj({ ...REMITTANCE_FIELDS, collections: arr(obj({ id: str(), amountPaise: int(), mode: str(), reference: nullable(str()), collectedAt: str(), order: obj({ id: str(), orderNo: str(), externalRef: nullable(str()) }) })),
                invoices: arr(obj({ id: str(), invoiceNo: str(), issuedAt: str(undefined, { format: 'date-time' }), nettedPaise: int(), trip: obj({ tripNo: str() }) })) }), {
                ...REMITTANCE, collections: [{ id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', amountPaise: 149950, mode: 'CASH', reference: null, collectedAt: '2026-12-08T06:10:00.000Z', order: { id: ORDER.id, orderNo: ORDER.orderNo, externalRef: ORDER.externalRef } }],
                invoices: [{ id: '7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928', invoiceNo: 'INV/2026-27/000431', issuedAt: '2026-12-08T12:00:00.000Z', nettedPaise: 105200, trip: { tripNo: 'TRP/2026-27/001207' } }],
              }),
            },
            ...errors(401, 429), ...refused(404, 'No such statement of yours.', 'NOT_FOUND', 'Remittance not found'),
          },
        }),
      },
      '/platform/cod/remittances/{id}/csv': {
        get: op('The statement as CSV, with a total, any invoices taken off and what is paid.', {
          parameters: [{ name: 'id', in: 'path', required: true, schema: str(undefined, { format: 'uuid' }) }],
          responses: { 200: { description: 'CSV', content: { 'text/csv': { schema: str() } } }, ...errors(401, 429), ...refused(404, 'No such statement of yours.', 'NOT_FOUND', 'Remittance not found') },
        }),
      },
      '/platform/reports/deliveries': {
        get: op('How your hubs delivered, by hub and day (up to 31 days): on-time rate by slot, drops per route and per hour, why drops failed, and the cost per delivered drop.', {
          parameters: [
            { name: 'from', in: 'query', required: true, schema: str('YYYY-MM-DD') },
            { name: 'to', in: 'query', required: true, schema: str('YYYY-MM-DD, at most 30 days after from') },
            { name: 'hubCode', in: 'query', required: false, schema: str('One of your hubs; all of them when left out.') },
          ],
          responses: {
            200: { description: 'OK', content: json(ref('DeliveryReport'), DELIVERY_REPORT) },
            ...errors(400, 401, 429),
          },
        }),
      },
      '/platform/webhooks': {
        get: op('Your webhook endpoints. Secrets are never listed.', { responses: { 200: { description: 'OK', content: json(obj({ items: arr(ref('WebhookEndpoint')) }), { items: [ENDPOINT] }) }, ...errors(401, 429) } }),
        post: op('Add an endpoint (at most 5). Its signing secret is in this answer only: keep it.', {
          requestBody: { required: true, content: json(obj(ENDPOINT_BODY, ['url']), { url: ENDPOINT.url, events: ['order.delivered', 'order.returned'] }) },
          responses: {
            201: { description: 'Added', content: json(obj({ ...ENDPOINT_FIELDS, secret: str('whsec_...: shown once.') }), { ...ENDPOINT, events: ['order.delivered', 'order.returned'], secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw' }) },
            ...errors(400, 401, 429), ...refused(409, 'Five endpoints already.', 'TOO_MANY_ENDPOINTS', 'A client has at most 5 webhook endpoints'),
          },
        }),
      },
      '/platform/webhooks/{wid}': {
        patch: op('Change where an endpoint points, what it takes, or switch it off (deliveries waiting for it then fail).', {
          parameters: [WID_PARAM],
          requestBody: { required: true, content: json(obj({ ...ENDPOINT_BODY, active: bool() }), { active: false }) },
          responses: {
            200: { description: 'OK', content: json(ref('WebhookEndpoint'), { ...ENDPOINT, active: false }) }, ...errors(400, 401, 429), ...NO_ENDPOINT,
            ...refused(409, 'The operator switched it off.', 'ENDPOINT_OFF_BY_OPERATOR', 'The operator switched this endpoint off: ask them to switch it on'),
          },
        }),
      },
      '/platform/webhooks/{wid}/rotate-secret': {
        post: op(`A new signing secret, in this answer only. The old one keeps signing beside it (two signatures in webhook-signature) for keepOldSecretHours, ${ROTATION_OVERLAP_DEFAULT_HOURS} by default, so you can switch without refusing messages; send 0 if the old one leaked.`, {
          parameters: [WID_PARAM],
          requestBody: { required: false, content: json(obj({ keepOldSecretHours: int(undefined, { minimum: 0, maximum: ROTATION_OVERLAP_MAX_HOURS }) }), { keepOldSecretHours: ROTATION_OVERLAP_DEFAULT_HOURS }) },
          responses: {
            200: { description: 'Rotated', content: json(obj({ ...ENDPOINT_FIELDS, secret: str() }), { ...ENDPOINT, previousSecretUntil: '2026-12-09T04:00:00.000Z', secret: 'whsec_9p3vXq0bG2kq8mUu4o1nZ6l5a7Rr2yTt3wEe8sDd1fA=' }) },
            ...errors(400, 401, 429), ...NO_ENDPOINT,
          },
        }),
      },
      '/platform/webhooks/{wid}/test': {
        post: op('Send a webhook.test event to this endpoint only, to check your receiver.', {
          parameters: [WID_PARAM],
          responses: { 200: { description: 'Queued', content: json(obj({ eventId: str() }), { eventId: EVENT_ID }) }, ...errors(401, 429), ...NO_ENDPOINT, ...refused(409, 'The endpoint is switched off.', 'ENDPOINT_OFF', 'Switch the endpoint on to send it a test') },
        }),
      },
      '/platform/webhooks/{wid}/deliveries': {
        get: op('What was sent to this endpoint, newest first, with each delivery\'s tries and the last answer (kept 30 days).', {
          parameters: [WID_PARAM, query('status', str(undefined, { enum: ['PENDING', 'SENDING', 'SUCCEEDED', 'FAILED'] }), ''), query('page', int(undefined, { minimum: 1 }), ''), query('pageSize', int(undefined, { minimum: 1, maximum: 200 }), '')],
          responses: {
            200: {
              description: 'OK',
              content: json(obj({ total: int(), items: arr(obj({ id: str(), status: str(), attempts: int(), nextAttemptAt: str(), lastAttemptAt: nullable(str()), lastStatus: nullable(int()), lastError: nullable(str()), deliveredAt: nullable(str()), createdAt: str(), event: obj({ id: str(), type: str(), orderId: nullable(str()), payload: ref('WebhookEnvelope'), createdAt: str() }) })) }), {
                total: 1,
                items: [{ id: '7f8e9d0c-1b2a-4c3d-8e4f-5a6b7c8d9e0f', status: 'FAILED', attempts: 8, nextAttemptAt: '2026-12-09T08:00:00.000Z', lastAttemptAt: '2026-12-09T08:00:00.000Z', lastStatus: 500, lastError: 'Answered 500: broken', deliveredAt: null, createdAt: '2026-12-08T05:41:07.120Z', event: { id: EVENT_ID, type: 'order.created', orderId: ORDER.id, payload: { type: 'order.created', timestamp: '2026-12-08T05:41:07.120Z', sequence: 48213, data: { eventId: EVENT_ID, ...WEBHOOK_EXAMPLES['order.created'] } }, createdAt: '2026-12-08T05:41:07.120Z' } }],
              }),
            },
            ...errors(400, 401, 429), ...NO_ENDPOINT,
          },
        }),
      },
      '/platform/webhooks/deliveries/{id}/redeliver': {
        post: op('Send a finished delivery again from its first try; its webhook-id stays the same, so you can drop a repeat.', {
          parameters: [{ name: 'id', in: 'path', required: true, description: 'The delivery id.', schema: str(undefined, { format: 'uuid' }) }],
          responses: {
            200: { description: 'Queued', content: json(obj({ id: str(), status: str(), attempts: int(), nextAttemptAt: str() }), { id: '7f8e9d0c-1b2a-4c3d-8e4f-5a6b7c8d9e0f', status: 'PENDING', attempts: 0, nextAttemptAt: '2026-12-09T09:00:00.000Z' }) },
            ...errors(401, 429), ...refused(404, 'No such delivery to your endpoints.', 'NOT_FOUND', 'Delivery not found'),
          },
        }),
      },
      '/platform/hubs': { get: op('Your hubs, closed ones included.', { responses: { 200: { description: 'OK', content: json(obj({ items: arr(ref('Hub')) }), { items: [HUB] }) }, ...errors(401, 429) } }) },
      '/platform/hubs/lookup': {
        get: op('Which of your hubs deliver to an address, best first.', {
          parameters: [query('pincode', str(), 'The customer\'s PIN code.'), query('lat', num(), 'With lng.'), query('lng', num(), 'With lat.')],
          responses: { 200: { description: 'OK', content: json(obj({ items: arr(obj({ hub: ref('Hub'), distanceKm: nullable(num()) })) }), { items: [{ hub: HUB, distanceKm: 2.4 }] }) }, ...errors(400, 401, 403, 429) },
        }),
      },
      '/platform/slots': {
        get: op('Delivery slots to offer at checkout.', {
          parameters: [query('hubCode', str(), 'A hub of yours; left out, the best hub for the address with a slot free.'), query('pincode', str(), ''), query('lat', num(), ''), query('lng', num(), ''), query('days', int(undefined, { minimum: 1, maximum: 60 }), 'How many days ahead.')],
          responses: { 200: { description: 'OK', content: json(obj({ hub: nullable(ref('Hub')), slots: arr(ref('Slot')) }), { hub: HUB, slots: [SLOT] }) }, ...errors(400, 401, 403, 429), ...refused(422, 'The hub does not deliver there.', 'HUB_DOES_NOT_SERVE', 'The hub "WH-01" does not deliver to this address') },
        }),
      },
      '/platform/slots/holds': {
        post: op('Hold a place in a slot during checkout.', {
          requestBody: { required: true, content: json(obj({ slotId: str() }, ['slotId']), { slotId: SLOT.slotId }) },
          responses: { 201: { description: 'Held', content: json(obj({ holdId: str(), slotId: str(), expiresAt: str() }), { holdId: '5c0a8f6e-1d2b-4e3f-8a9b-0c1d2e3f4a5b', slotId: SLOT.slotId, expiresAt: '2026-12-06T10:25:00.000Z' }) }, ...errors(400, 401, 403, 429), ...refused(409, 'The slot is full or past its cut-off.', 'SLOT_FULL', 'That slot is full: choose another') },
        }),
      },
      '/platform/slots/holds/{id}': {
        delete: op('Let a hold go.', {
          parameters: [{ name: 'id', in: 'path', required: true, schema: str(undefined, { format: 'uuid' }) }],
          responses: { 200: { description: 'Let go', content: json(obj({ holdId: str(), released: bool() }), { holdId: '5c0a8f6e-1d2b-4e3f-8a9b-0c1d2e3f4a5b', released: true }) }, ...errors(401, 429) },
        }),
      },
      '/platform/serviceability': {
        get: op('Whether both ends are in one city\'s zones.', {
          parameters: [query('serviceType', str(), '', true), query('pickupPincode', str(), ''), query('dropPincode', str(), '', true), query('pickupLat', num(), ''), query('pickupLng', num(), ''), query('dropLat', num(), ''), query('dropLng', num(), '')],
          responses: { 200: { description: 'OK', content: json(obj({ serviceable: bool(), city: nullable(str()), cityCode: nullable(str()), transitDays: nullable(int()), reason: str() }), { serviceable: true, city: 'Bengaluru', cityCode: 'bengaluru', transitDays: 0 }) }, ...errors(400, 401, 403, 429) },
        }),
      },
      '/platform/quotes': {
        post: op('A price kept for 10 minutes, to book on with quoteId.', {
          requestBody: { required: true, content: json(obj({ serviceType: str(), hubCode: str(), pickupPincode: str(), dropPincode: str(), pickupLat: num(), pickupLng: num(), dropLat: num(), dropLng: num(), weightKg: int(), vehicleType: str(), distanceKm: int(), helpers: int(), pickupAt: str() }, ['serviceType', 'dropPincode', 'weightKg']), { serviceType: 'CITY_ON_DEMAND', hubCode: 'WH-01', dropPincode: '560076', dropLat: 12.91, dropLng: 77.61, weightKg: 12 }) },
          responses: { 200: { description: 'OK', content: json(ref('Quote'), QUOTE) }, ...errors(400, 401, 403, 429), ...refused(422, 'Not served, no price, or a rule refused it.', 'NOT_SERVICEABLE', 'The drop is outside the zones served') },
        }),
      },
      '/platform/orders': {
        post: op('Create an order (idempotent by externalRef).', {
          requestBody: { required: true, content: json(ref('OrderCreate'), ORDER_BODY) },
          responses: {
            201: { description: 'Created', content: json(ref('PlatformOrder'), { ...ORDER, status: 'OPEN', trip: null }) },
            200: { description: 'The same request was already accepted: the original order, with `Idempotent-Replayed: true`.', headers: { 'Idempotent-Replayed': { schema: str() } }, content: json(ref('PlatformOrder'), { ...ORDER, status: 'OPEN', trip: null }) },
            ...errors(400, 401, 403, 429),
            ...refused(409, 'The reference was used with other details, the slot is full, or the hold lapsed.', 'IDEMPOTENCY_CONFLICT', 'An order with externalRef "SHOP-1001" already exists with different details.'),
            ...refused(422, 'A business rule refused it.', 'HUB_DOES_NOT_SERVE', 'The hub "WH-01" does not deliver to this drop'),
          },
        }),
        get: op('Your orders, newest first.', {
          parameters: [query('status', str(), 'Only orders in this status.'), query('page', int(undefined, { minimum: 1 }), ''), query('pageSize', int(undefined, { minimum: 1, maximum: 200 }), '')],
          responses: { 200: { description: 'OK', content: json(obj({ items: arr(ref('PlatformOrder')), total: int() }), { items: [ORDER], total: 1 }) }, ...errors(400, 401, 429) },
        }),
      },
      '/platform/orders/{ref}': {
        get: op('One order, with its slot, trip status and tracking link.', { parameters: [REF_PARAM], responses: { 200: { description: 'OK', content: json(ref('PlatformOrder'), ORDER) }, ...errors(401, 429), ...refused(404, 'No order of yours with that reference.', 'NOT_FOUND', 'Order not found') } }),
      },
      '/platform/orders/{ref}/slot': {
        post: op('Move the order to another slot of its hub before the cut-off.', {
          parameters: [REF_PARAM],
          requestBody: { required: true, content: json(obj({ slotId: str(), slotHoldId: str() }, ['slotId']), { slotId: '1d1f7a0e-4b6a-4c55-9b1e-2f1a6b0c9d11@2026-12-09' }) },
          responses: { 200: { description: 'Moved', content: json(ref('PlatformOrder'), ORDER) }, ...errors(400, 401, 403, 429), ...refused(409, 'Past the cut-off, or picked up.', 'SLOT_CUTOFF_PASSED', 'The slot\'s cut-off has passed') },
        }),
      },
      '/platform/orders/{ref}/cancel': {
        post: op('Cancel while no vehicle is assigned; repeating it is safe.', { parameters: [REF_PARAM], responses: { 201: { description: 'Cancelled', content: json(ref('PlatformOrder'), { ...ORDER, status: 'CANCELLED', trip: null }) }, ...errors(401, 429), ...refused(409, 'A vehicle is assigned.', 'NOT_CANCELLABLE', 'Only an open order with no vehicle assigned can be cancelled.') } }),
      },
      '/platform/orders/{ref}/events': {
        get: op('Status history, oldest first, for polling.', { parameters: [REF_PARAM], responses: { 200: { description: 'OK', content: json(obj({ items: arr(ref('Event')) }), { items: [{ at: '2026-12-06T10:15:00.000Z', kind: 'ORDER_CREATED', milestone: 'created', tripNo: null, tripStatus: null }, { at: '2026-12-08T03:55:00.000Z', kind: 'TRIP_STATUS', milestone: 'assigned', tripNo: 'TRP/2026-27/000456', tripStatus: 'ASSIGNED' }] }) }, ...errors(401, 429) } }),
      },
      '/platform/orders/{ref}/pod': {
        get: op('Proof of delivery once submitted.', { parameters: [REF_PARAM], responses: { 200: { description: 'OK', content: json(ref('Pod'), { tripNo: 'TRP/2026-27/000456', status: 'VERIFIED', receiverName: 'Asha', otpVerified: true, shortageNote: null, submittedAt: '2026-12-08T05:58:00.000Z', verifiedAt: '2026-12-08T06:05:00.000Z', files: [{ id: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f', mime: 'image/jpeg', size: 182044, path: '/platform/orders/SHOP-1001/pod/files/c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f' }] }) }, ...errors(401, 429), ...refused(404, 'None submitted yet.', 'POD_NOT_AVAILABLE', 'No proof of delivery has been submitted for this order yet') } }),
      },
      '/platform/orders/{ref}/pod/files/{fileId}': {
        get: op('A photo or scan listed in the proof of delivery.', { parameters: [REF_PARAM, { name: 'fileId', in: 'path', required: true, schema: str(undefined, { format: 'uuid' }) }], responses: { 200: { description: 'The file', content: { 'image/jpeg': {}, 'image/png': {}, 'application/pdf': {} } }, ...errors(401, 429) } }),
      },
    },
    webhooks: webhooks(),
  };
}

const DOCUMENT = JSON.stringify(platformOpenApi());

@Controller('platform/openapi.json')
export class PlatformOpenApiController {
  @Get()
  @Public()
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  get() {
    return DOCUMENT;
  }
}
