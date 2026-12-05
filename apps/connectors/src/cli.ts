import { readFileSync } from 'node:fs';
import { Sealer } from './crypto.js';
import { type ShopSetup, saveShop } from './shops.js';
import { FileStore } from './store.js';

/**
 * Connects a store, or changes one: `CONNECTOR_DATA_KEY=… npm run add-shop -- setup.json`. The file holds a ShopSetup
 * (src/shops.ts); delete it once saved, since it holds the store's secrets in plain text. Prints the addresses to give
 * the store and the platform.
 */
const file = process.argv[2];
if (!file) {
  process.stderr.write('Usage: npm run add-shop -- <setup.json>\n');
  process.exit(2);
}
const key = process.env.CONNECTOR_DATA_KEY;
if (!key) {
  process.stderr.write('CONNECTOR_DATA_KEY is required\n');
  process.exit(2);
}
const setup = JSON.parse(readFileSync(file, 'utf8')) as ShopSetup;
const result = saveShop(new FileStore(process.env.CONNECTOR_DATA_FILE ?? './connectors.json'), new Sealer(key), setup);
if ('error' in result) {
  process.stderr.write(`${result.error}\n`);
  process.exit(1);
}
const base = (process.env.CONNECTOR_PUBLIC_URL ?? 'https://<connector>').replace(/\/+$/, '');
process.stdout.write(`Saved ${result.id}.\n`);
process.stdout.write(`Platform webhook (API client → Status webhooks): ${base}/events/${result.id}\n`);
if (result.kind === 'woocommerce') process.stdout.write(`WooCommerce webhook (topic "Order updated"): ${base}/woocommerce/${result.id.slice(4)}/webhooks\n`);
