import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../common/crypto';
import { BridgeRequest, CallReport, ConnectDecision, InboundCall, VoiceConfig, VoiceError, VoiceProvider, checkVirtualNumber, readInbound, readReports } from './types';

/**
 * The test voice provider: keeps the calls it was asked to bridge in memory. `unreachable: true` makes it fail.
 * Callbacks are signed like the gateway's, in `X-Mock-Signature`.
 */
export class MockVoice implements VoiceProvider {
  readonly code = 'mock';
  readonly name = 'Test voice provider';
  readonly testOnly = true;
  static readonly bridged: Array<BridgeRequest & { providerRef: string }> = [];

  static sign(body: string, secret: string): string {
    return createHmac('sha256', secret).update(body).digest('hex');
  }

  checkConfig(raw: Record<string, unknown>): VoiceConfig | string {
    const virtualNumber = checkVirtualNumber(raw.virtualNumber);
    if (!virtualNumber) return 'virtualNumber must be 10 to 13 digits';
    if (raw.unreachable !== undefined && typeof raw.unreachable !== 'boolean') return 'unreachable is true or false';
    return { virtualNumber, unreachable: raw.unreachable === true };
  }

  virtualNumber(config: VoiceConfig): string {
    return String(config.virtualNumber);
  }

  async bridge(req: BridgeRequest, config: VoiceConfig): Promise<{ providerRef: string }> {
    if (config.unreachable) throw new VoiceError('The test voice provider is unreachable');
    const providerRef = `MOCKCALL-${randomUUID()}`;
    MockVoice.bridged.push({ ...req, providerRef });
    return { providerRef };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean {
    const sig = headers['x-mock-signature'];
    return typeof sig === 'string' && safeEqual(sig, MockVoice.sign(rawBody.toString('utf8'), secret));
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
