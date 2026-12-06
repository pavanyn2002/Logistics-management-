import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';

/** What a connected store ships with: its own defaults, applied to every order it sends. */
export interface ShopSettings {
  /** The hub an order ships from when the store names none (a Shopify location without a mapping, any WooCommerce order). */
  defaultHubCode: string | null;
  /** Shopify location id (or WooCommerce shipping method id) to the merchant's hub code. */
  hubs: Record<string, string>;
  vehicleType: string;
  serviceType: 'CITY_SCHEDULED' | 'CITY_ON_DEMAND';
  /** Used when a line item carries no weight (WooCommerce line items never do). */
  gramsPerItem: number;
  material: string;
  /** How long after the order arrives the goods are ready at the hub, for an order without a slot. */
  leadMinutes: number;
  /** The carrier name the store shows its shoppers on the fulfilment. */
  carrierName: string;
}

export const DEFAULT_SETTINGS: ShopSettings = {
  defaultHubCode: null, hubs: {}, vehicleType: 'TWO_WHEELER', serviceType: 'CITY_SCHEDULED', gramsPerItem: 500,
  material: 'Retail goods', leadMinutes: 60, carrierName: 'Local delivery',
};

export interface Shop {
  /** `shopify:<shop>.myshopify.com` or `woo:<id>`. */
  id: string;
  kind: 'shopify' | 'woocommerce';
  /** The myshopify.com domain, or the WooCommerce site's https address. */
  domain: string;
  /** Sealed secrets (see Sealer). */
  platformKey: string | null;
  platformEventSecret: string | null;
  shopifyToken: string | null;
  wooKey: string | null;
  wooSecret: string | null;
  wooWebhookSecret: string | null;
  settings: ShopSettings;
  /** Store order id to the Shopify fulfilment made for it, so it is made once. */
  fulfilments: Record<string, string>;
  /** Store order reference to the platform order booked for it, so an order the store sends again is not booked again. */
  booked?: Record<string, string>;
  /** Store order id to the sequence of the newest trip status written back for it, so a late older one is skipped. */
  sequences?: Record<string, number>;
  installedAt: string;
}

/** Most booked references kept per shop; the platform's own idempotency covers anything older. */
export const MAX_BOOKED = 5_000;

/** Adds one entry to a bounded map, dropping the oldest first. */
export function remember<T>(map: Record<string, T> | undefined, key: string, value: T, max = MAX_BOOKED): Record<string, T> {
  const next = { ...(map ?? {}) };
  delete next[key];
  next[key] = value;
  const keys = Object.keys(next);
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) delete next[k];
  return next;
}

/** Where connected stores and the webhooks already handled are kept. */
export interface ConnectorStore {
  shop(id: string): Shop | undefined;
  save(shop: Shop): void;
  /** Changes a shop as it is stored now (not as it was read before a slow call), and answers the result. */
  update(id: string, change: (shop: Shop) => Shop): Shop | undefined;
  remove(id: string): void;
  /** True the first time a delivery id is seen; false for a repeat (stores and the platform both retry). */
  firstSeen(deliveryId: string): boolean;
  /** Forgets a delivery id, so a delivery that failed is processed again when it is retried. */
  forget(deliveryId: string): void;
}

/** Most delivery ids remembered; older ones are dropped first. Stores retry for up to two days at most. */
const MAX_SEEN = 20_000;

export class MemoryStore implements ConnectorStore {
  protected shops = new Map<string, Shop>();
  protected seen = new Map<string, number>();

  shop(id: string) {
    this.refresh();
    const s = this.shops.get(id);
    return s ? structuredClone(s) : undefined;
  }

  save(shop: Shop) {
    this.refresh();
    this.shops.set(shop.id, structuredClone(shop));
    this.persist();
  }

  update(id: string, change: (shop: Shop) => Shop) {
    this.refresh();
    const s = this.shops.get(id);
    if (!s) return undefined;
    const next = change(structuredClone(s));
    this.shops.set(id, structuredClone(next));
    this.persist();
    return next;
  }

  remove(id: string) {
    this.refresh();
    this.shops.delete(id);
    this.persist();
  }

  firstSeen(deliveryId: string) {
    this.refresh();
    if (this.seen.has(deliveryId)) return false;
    this.seen.set(deliveryId, Date.now());
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.keys().next().value as string);
    this.persist();
    return true;
  }

  forget(deliveryId: string) {
    this.refresh();
    this.seen.delete(deliveryId);
    this.persist();
  }

  protected refresh(): void {
    // In memory only: nothing else writes.
  }

  protected persist(): void {
    // In memory only.
  }
}

/**
 * One JSON file, replaced whole on each change (write then rename), for one connector process on one VM. The add-shop
 * command writes the same file while the service runs, so the file is read again whenever it changed since this process
 * last read or wrote it: before every read and before every change, which then applies to what is on disk.
 */
export class FileStore extends MemoryStore {
  /** The file's modification time and size when this process last read or wrote it. */
  private version = '';

  constructor(private readonly file: string) {
    super();
    this.refresh();
  }

  private stamp(): string {
    if (!existsSync(this.file)) return '';
    const st = statSync(this.file);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  }

  protected override refresh() {
    const now = this.stamp();
    if (now === this.version) return;
    if (now === '') {
      this.shops = new Map();
      this.seen = new Map();
    } else {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as { shops: Shop[]; seen: Array<[string, number]> };
      this.shops = new Map(data.shops.map((s) => [s.id, s]));
      this.seen = new Map(data.seen);
    }
    this.version = now;
  }

  protected override persist() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ shops: [...this.shops.values()], seen: [...this.seen.entries()] }), { mode: 0o600 });
    renameSync(tmp, this.file);
    this.version = this.stamp();
  }
}
