/**
 * Masked calling through a voice provider's virtual number (PRD CTL-5; task L15b). Neither side sees the other's
 * number: both see the install's virtual number. Two ways in:
 * - **bridge**: an app's call button asks the provider to ring the caller, then connect the callee;
 * - **inbound**: someone dials the virtual number, the provider asks the platform whom to connect.
 */
import type { CallStatus } from '../domain/calls';

export interface VoiceConfig {
  [key: string]: unknown;
}

/** Numbers carry the country code (91XXXXXXXXXX). */
export interface BridgeRequest {
  /** Our call id; providers echo it in status reports where they can. */
  reference: string;
  from: string;
  to: string;
  /** The virtual number both phones show. */
  callerId: string;
  record: boolean;
  maxSeconds: number;
  /** Spoken to both sides before connecting (the recording notice), or null. */
  announce: string | null;
}

export interface InboundCall {
  providerRef: string;
  /** The caller's number as the provider gives it. */
  from: string;
}

/** What the platform tells the provider to do with an inbound call. */
export interface ConnectDecision {
  /** Whom to connect (with country code), or null to play `announce` and hang up. */
  connect: string | null;
  /** The number the callee's phone shows: the virtual number, never the caller's own. */
  callerId: string;
  record: boolean;
  maxSeconds: number;
  /** Spoken before connecting (the recording notice), or instead of connecting. */
  announce: string | null;
}

export interface CallReport {
  providerRef: string;
  /** Our call id, if the provider echoes it (lets a report that arrives before the bridge answer still match). */
  reference?: string;
  status: Exclude<CallStatus, 'REQUESTED' | 'REFUSED'>;
  durationSec?: number;
  recordingUrl?: string;
}

export class VoiceError extends Error {}

export interface VoiceProvider {
  readonly code: string;
  readonly name: string;
  /** Refused in production. */
  readonly testOnly?: boolean;
  checkConfig(raw: Record<string, unknown>): VoiceConfig | string;
  /** The virtual number of this set-up, 10 to 13 digits. */
  virtualNumber(config: VoiceConfig): string;
  bridge(req: BridgeRequest, config: VoiceConfig): Promise<{ providerRef: string }>;
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean;
  /** Throws VoiceError on a body it cannot read. */
  parseInbound(body: unknown): InboundCall;
  /** The answer body for the provider. */
  answer(decision: ConnectDecision): Record<string, unknown>;
  /** Throws VoiceError on a body it cannot read. */
  parseReports(body: unknown): CallReport[];
}

const REPORTED: Record<string, CallReport['status']> = {
  ringing: 'RINGING', 'in-progress': 'IN_PROGRESS', answered: 'IN_PROGRESS', completed: 'COMPLETED',
  'no-answer': 'NO_ANSWER', busy: 'BUSY', failed: 'FAILED', canceled: 'FAILED',
};

/** Reads the shared report shape `{ reports: [{ id, reference?, status, durationSec?, recordingUrl? }] }`. */
export function readReports(body: unknown): CallReport[] {
  const reports = (body as { reports?: unknown })?.reports;
  if (!Array.isArray(reports)) throw new VoiceError('reports must be a list');
  return reports.map((r: { id?: unknown; reference?: unknown; status?: unknown; durationSec?: unknown; recordingUrl?: unknown }) => {
    const status = REPORTED[String(r.status ?? '').toLowerCase()];
    if (typeof r.id !== 'string' || !r.id || r.id.length > 200 || !status) throw new VoiceError('Each report needs id and a known status');
    const duration = typeof r.durationSec === 'number' && Number.isInteger(r.durationSec) && r.durationSec >= 0 && r.durationSec < 86_400 ? r.durationSec : undefined;
    const url = typeof r.recordingUrl === 'string' && /^https:\/\/\S{1,1000}$/.test(r.recordingUrl) ? r.recordingUrl : undefined;
    const reference = typeof r.reference === 'string' && r.reference.length <= 64 ? r.reference : undefined;
    return { providerRef: r.id, reference, status, durationSec: duration, recordingUrl: url };
  });
}

/** Reads `{ callId, from }`. */
export function readInbound(body: unknown): InboundCall {
  const b = body as { callId?: unknown; from?: unknown };
  if (typeof b?.callId !== 'string' || !b.callId || b.callId.length > 200 || typeof b.from !== 'string' || b.from.length > 20) throw new VoiceError('callId and from are required');
  return { providerRef: b.callId, from: b.from };
}

export function checkVirtualNumber(raw: unknown): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 13 ? digits : null;
}
