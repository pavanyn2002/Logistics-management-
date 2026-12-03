import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto';
import { BridgeRequest, CallReport, ConnectDecision, InboundCall, VoiceConfig, VoiceError, VoiceProvider, checkVirtualNumber, readInbound, readReports } from './types';

type Http = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;

const TIMEOUT_MS = 8000;

/**
 * A voice gateway the client runs or contracts (Exotel, Knowlarity, Plivo, or a small relay in front of one):
 * - bridge: `POST url` with `{ action: "bridge", reference, from, to, callerId, record, maxSeconds, announce }` and a bearer
 *   token; a 2xx answer with `{ "id" }` means the provider is ringing the caller;
 * - inbound: the gateway posts `{ callId, from }` to `/api/v1/voice/webhook/connect` and gets
 *   `{ connect, record, maxSeconds, announce, callerId }`;
 * - status: `{ reports: [{ id, reference?, status, durationSec?, recordingUrl? }] }` to `/api/v1/voice/webhook/webhook`.
 * Callbacks are signed with HMAC-SHA256 of the raw body (hex) in `X-Webhook-Signature`.
 */
export class WebhookVoice implements VoiceProvider {
  readonly code = 'webhook';
  readonly name = 'Voice gateway';

  constructor(private readonly http: Http = fetch as unknown as Http) {}

  checkConfig(raw: Record<string, unknown>): VoiceConfig | string {
    const url = String(raw.url ?? '');
    if (!/^https:\/\/[^\s]+$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) return 'url must be an https address';
    if (typeof raw.token !== 'string' || raw.token.length < 16) return 'token must be at least 16 characters';
    const virtualNumber = checkVirtualNumber(raw.virtualNumber);
    if (!virtualNumber) return 'virtualNumber must be 10 to 13 digits';
    return { url, token: raw.token, virtualNumber };
  }

  virtualNumber(config: VoiceConfig): string {
    return String(config.virtualNumber);
  }

  async bridge(req: BridgeRequest, config: VoiceConfig): Promise<{ providerRef: string }> {
    let res: { status: number; text(): Promise<string> };
    try {
      res = await this.http(String(config.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(config.token)}` },
        body: JSON.stringify({ action: 'bridge', ...req }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new VoiceError(`Voice gateway not reached: ${(err as Error).message}`);
    }
    if (res.status < 200 || res.status >= 300) throw new VoiceError(`Voice gateway answered ${res.status}`);
    let id: unknown;
    try {
      id = (JSON.parse(await res.text()) as { id?: unknown }).id;
    } catch {
      id = undefined;
    }
    return { providerRef: typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : `webhook:${req.reference}` };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean {
    const sig = headers['x-webhook-signature'];
    return typeof sig === 'string' && safeEqual(sig.toLowerCase(), createHmac('sha256', secret).update(rawBody).digest('hex'));
  }

  parseInbound(body: unknown): InboundCall {
    return readInbound(body);
  }

  answer(decision: ConnectDecision): Record<string, unknown> {
    return { ...decision };
  }

  parseReports(body: unknown): CallReport[] {
    return readReports(body);
  }
}
