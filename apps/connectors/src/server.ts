import { createServer } from 'node:http';
import { createHandler } from './app.js';
import { Sealer } from './crypto.js';
import { PlatformApi } from './platform.js';
import { FileStore } from './store.js';

/**
 * Runs the store connectors. Environment:
 *   CONNECTOR_PUBLIC_URL   where stores and the platform reach this service (https)
 *   PLATFORM_URL           the platform install (https://lms.example.in)
 *   CONNECTOR_DATA_KEY     at least 32 random characters; seals the stores' secrets at rest
 *   CONNECTOR_DATA_FILE    the data file (default ./connectors.json)
 *   SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET   the Shopify app's credentials (leave out to run WooCommerce only)
 *   PORT                   default 3100
 */
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

const publicUrl = required('CONNECTOR_PUBLIC_URL').replace(/\/+$/, '');
const sealer = new Sealer(required('CONNECTOR_DATA_KEY'));
const store = new FileStore(process.env.CONNECTOR_DATA_FILE ?? './connectors.json');
const shopify = process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET ? { clientId: process.env.SHOPIFY_CLIENT_ID, clientSecret: process.env.SHOPIFY_CLIENT_SECRET } : null;

const log = (level: string, message: string, data?: Record<string, unknown>) => {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level, message, ...data })}\n`);
};

const handler = createHandler({ publicUrl, shopify }, { store, platform: new PlatformApi(required('PLATFORM_URL')), sealer, log });
const port = Number(process.env.PORT ?? 3100);
createServer((req, res) => void handler(req, res)).listen(port, () => log('info', `Connectors listening on ${port}`));
