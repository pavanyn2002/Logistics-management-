# Store connectors (Shopify, WooCommerce)

PRD STF-3 to STF-5, task L34. Connectors are built **over the platform's storefront API, as any outside integrator
builds them**: they hold each store's API key and call `POST /api/v1/platform/orders` like a custom-built store would.
There is no store-specific code in the API (PRD A9).

| Piece | Where |
|---|---|
| Checkout slot picker (any store) | Served by the API at `/api/v1/embed/slot-picker.js`; key and sites in Admin → API clients → *Checkout slot picker* |
| Connector service | `apps/connectors` (Node, no framework): Shopify app, WooCommerce webhooks, the platform's status events |
| WooCommerce plugin | `woocommerce-plugin/lms-delivery-slots/`: the picker in the classic checkout, the choice saved in order meta |

## How an order flows

1. The shopper chooses a slot in the picker; it holds a place and writes the slot, the hold and the slot's hub:
   `delivery_slot`, `delivery_hold`, `delivery_hub` (Shopify cart attributes, from the console's *Shopify cart page*
   code) or `_lms_slot_id`, `_lms_hold_id`, `_lms_hub_code` (WooCommerce order meta). A new PIN code lets the hold go.
   The public picker may hold at most half of a slot's places at once; the rest stays for orders without a hold.
2. The store tells the connector the order is ready to deliver: Shopify's `orders/paid` webhook, or `orders/create`
   for an order paid by cash on delivery (Shopify marks it paid only at the door); WooCommerce's "Order updated"
   webhook once the order is *processing* (paid, or cash on delivery).
3. The connector sends the platform order with the store's key: reference `shopify-<id>` or `woo-<shop>-<id>`, the hub
   (from the cart, the Shopify location's mapping, the WooCommerce shipping method's mapping, or the default), the slot
   and hold, the address, weight and packages. A repeated webhook sends the same request, so the platform returns the
   same order; the connector also remembers what it booked, so WooCommerce sending the order again on each change
   books nothing new. A hold that lapsed before the order arrived is dropped and the slot booked without it, if it still
   has room. A store not yet given its platform key gets the order flagged, not refused (WooCommerce turns a webhook
   off after a few failures). An order the platform refuses is tagged `delivery-not-booked` (Shopify) or gets a private note
   (WooCommerce); one the platform could not take because it was down is answered 503, so the store sends it again.
4. The platform's status events (Admin → API clients → Status webhooks, pointing at `/events/<shop id>`) come back
   as a Shopify fulfilment with the tracking link and fulfilment events, or WooCommerce notes for the shopper, the
   tracking link in `_lms_tracking_url`, and *completed* on delivery. Cancelling in the store cancels on the platform.

## Running it

```bash
npm run build -w apps/connectors
CONNECTOR_PUBLIC_URL=https://connectors.example.in PLATFORM_URL=https://lms.example.in \
CONNECTOR_DATA_KEY=<32+ random characters> SHOPIFY_CLIENT_ID=… SHOPIFY_CLIENT_SECRET=… \
npm start -w apps/connectors
```

Connect a store with a setup file (see `ShopSetup` in `src/shops.ts`; delete the file afterwards, it holds secrets):

```bash
CONNECTOR_DATA_KEY=… npm run add-shop -w apps/connectors -- setup.json
```

The command prints the addresses to give the platform (status webhooks) and WooCommerce (the order webhook).

## Not done yet

- **Publishing the Shopify app** needs the owner's Shopify Partner account and a development store (PLAN L34). The app
  config (`shopify.app.toml`, compliance webhook addresses) is made then. Until then the app is tested against a fake
  Shopify (`test/app.test.ts`).
- **Shopify checkout**: the picker goes on the cart page (cart attributes). Inside checkout it needs a checkout UI
  extension, which only Shopify Plus stores can use.
- **WooCommerce block checkout**: the plugin covers the classic checkout. The block checkout needs the Additional
  Checkout Fields API.
- **The PHP plugin is not run by the gate** (no PHP on the gate VM). Its logic is small; the connector it feeds is tested.
- **Deployment**: the connector runs as its own process; adding it to `deploy/docker-compose.yml` behind nginx comes
  with the first store that uses it.
- **Cash on delivery**: a Shopify order paid by a manual "Cash on Delivery" method sends what is still to pay
  (`total_outstanding`, else the total) as `codPaise`; a WooCommerce order with `payment_method` `cod` sends its total.
  An amount above the operator's cash on delivery limit is refused by the platform and flagged on the store.
