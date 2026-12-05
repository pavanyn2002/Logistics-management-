/** The platform's storefront API, called with the store's own key, exactly as any outside integrator calls it. */

export interface PlatformAnswer<T = Record<string, unknown>> {
  status: number;
  body: T & { code?: string; message?: string };
}

/** Allows a few seconds per call; the stores that called the connector are waiting on the answer. */
const TIMEOUT_MS = 15_000;

export class PlatformApi {
  constructor(private readonly baseUrl: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call<T>(key: string, method: string, path: string, body?: unknown): Promise<PlatformAnswer<T>> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, '')}/api/v1${path}`, {
      method,
      headers: { 'X-Api-Key': key, 'content-type': 'application/json', 'user-agent': 'lms-connectors/1' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text.slice(0, 300) };
    }
    return { status: res.status, body: parsed as PlatformAnswer<T>['body'] };
  }

  /** Creates the order, or returns the one already created for this reference (the platform is idempotent by it). */
  createOrder(key: string, body: Record<string, unknown>) {
    return this.call<{ orderNo: string; externalRef: string }>(key, 'POST', '/platform/orders', body);
  }

  cancelOrder(key: string, externalRef: string) {
    return this.call(key, 'POST', `/platform/orders/${encodeURIComponent(externalRef)}/cancel`, {});
  }
}
