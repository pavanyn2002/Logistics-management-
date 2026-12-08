import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Call, CallStatus, Prisma, Role, VoiceAccount } from '@prisma/client';
import { IsBoolean, IsEnum, IsIn, IsObject, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import type { Request } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { decryptField, encryptField } from '../common/crypto';
import { PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { maskCredentials, maskPhone } from '../common/mask';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { CALLABLE_TRIP_STATUSES, CallParty, advances, calleeFor, isCallable, isFinal } from '../domain/calls';
import { withCountryCode } from '../messaging/types';
import { MockVoice } from '../voice/mock';
import { CallReport, ConnectDecision, VoiceConfig, VoiceProvider } from '../voice/types';
import { WebhookVoice } from '../voice/webhook';
import { bookingAccount } from './booking-account';
import { SettingsService } from './settings';

/** The voice adapters this build carries. A named provider (Exotel, Knowlarity…) is added here when the client picks one. */
export const VOICE_PROVIDERS: VoiceProvider[] = [new MockVoice(), new WebhookVoice()];

const RECORDING_NOTICE = 'This call may be recorded for quality and safety.';
const NOT_LIVE = 'This number connects calls for trips in progress only. Goodbye.';
const PURGE_EVERY_MS = 60 * 60_000;
/** Inbound calls a number may make in an hour before it is refused (a matched party ringing a driver over and over). */
const INBOUND_PER_HOUR = 30;
const LIVE_CANDIDATES = 5;
const ALL_STATUSES: CallStatus[] = ['REQUESTED', 'RINGING', 'IN_PROGRESS', 'COMPLETED', 'NO_ANSWER', 'BUSY', 'FAILED', 'REFUSED'];

interface Active {
  adapter: VoiceProvider;
  config: VoiceConfig;
}

class ConfigureVoiceDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsBoolean() enabled: boolean;
  @IsObject() config: Record<string, unknown>;
  /** The secret the provider signs its callbacks with; left out, the stored one is kept. */
  @IsOptional() @IsString() @Length(16, 200) webhookSecret?: string;
}

class TripCallDto {
  @IsIn(['CUSTOMER', 'CONSIGNEE']) to: 'CUSTOMER' | 'CONSIGNEE';
}

class CallQuery extends PageQuery {
  @IsOptional() @IsUUID() tripId?: string;
  @IsOptional() @IsEnum(CallStatus) status?: CallStatus;
}

type LiveTrip = Prisma.TripGetPayload<{ include: { driver: { select: { phone: true } }; order: { select: { consigneePhone: true; customer: { select: { phone: true } } } } } }>;
const LIVE_TRIP_INCLUDE = { driver: { select: { phone: true } }, order: { select: { consigneePhone: true, customer: { select: { phone: true } } } } } as const;

/** Masked calling between a trip's driver and its customer or consignee (PRD CTL-5; task L15b). */
@Injectable()
export class VoiceService {
  private readonly logger = new Logger('Voice');
  private readonly adapters = new Map(VOICE_PROVIDERS.map((a) => [a.code, a]));

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  adapter(code: string): VoiceProvider {
    const a = this.adapters.get(code);
    if (!a) throw new DomainError('NOT_FOUND', 'No such voice provider', 404);
    if (a.testOnly && this.config.env === 'production') throw new DomainError('TEST_PROVIDER', 'The test provider cannot be used in production', 403);
    return a;
  }

  private configOf(account: VoiceAccount): VoiceConfig {
    return JSON.parse(decryptField(account.configEnc, this.config.dataKey)) as VoiceConfig;
  }

  private async active(): Promise<Active | null> {
    const account = await this.prisma.voiceAccount.findFirst({ where: { enabled: true } });
    const adapter = account && this.adapters.get(account.code);
    if (!account || !adapter || (adapter.testOnly && this.config.env === 'production')) return null;
    return { adapter, config: this.configOf(account) };
  }

  // ---------- set-up ----------

  async providers() {
    const accounts = await this.prisma.voiceAccount.findMany();
    return VOICE_PROVIDERS.filter((a) => !(a.testOnly && this.config.env === 'production')).map((a) => {
      const acc = accounts.find((x) => x.code === a.code);
      return {
        code: a.code, adapterName: a.name, configured: !!acc,
        ...(acc ? { name: acc.name, enabled: acc.enabled, config: maskCredentials(this.configOf(acc)), hasWebhookSecret: !!acc.webhookSecretEnc, updatedAt: acc.updatedAt } : {}),
      };
    });
  }

  /** Switching one provider on switches the others off. */
  async configure(code: string, dto: ConfigureVoiceDto) {
    const adapter = this.adapter(code);
    const checked = adapter.checkConfig(dto.config);
    if (typeof checked === 'string') throw new DomainError('BAD_PROVIDER_CONFIG', checked, 400);
    const configEnc = encryptField(JSON.stringify(checked), this.config.dataKey);
    const webhookSecretEnc = dto.webhookSecret ? encryptField(dto.webhookSecret, this.config.dataKey) : undefined;
    const name = dto.name ?? adapter.name;
    await this.prisma.$transaction(async (tx) => {
      if (dto.enabled) await tx.voiceAccount.updateMany({ where: { code: { not: code }, enabled: true }, data: { enabled: false } });
      await tx.voiceAccount.upsert({
        where: { code },
        create: { code, name, enabled: dto.enabled, configEnc, webhookSecretEnc: webhookSecretEnc ?? null },
        update: { name, enabled: dto.enabled, configEnc, ...(webhookSecretEnc ? { webhookSecretEnc } : {}) },
      });
    });
    return (await this.providers()).find((p) => p.code === code);
  }

  /** The number to dial for a live trip with a driver, or null (shown on the tracking page for the consignee). */
  async callNumberFor(trip: { status: string; driverId: string | null }): Promise<string | null> {
    if (!trip.driverId || !isCallable(trip.status)) return null;
    const active = await this.active().catch((err) => {
      this.logger.error(`Voice provider settings could not be read: ${(err as Error).message}`);
      return null;
    });
    return active ? active.adapter.virtualNumber(active.config) : null;
  }

  // ---------- calls from the apps ----------

  /** The trip's own driver calls its customer or consignee. */
  async callFromTrip(user: AuthUser, tripId: string, to: 'CUSTOMER' | 'CONSIGNEE') {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, driverId: user.partyId ?? '-' }, include: LIVE_TRIP_INCLUDE });
    if (!trip) throw notFound('Trip');
    const toPhone = to === 'CONSIGNEE' ? trip.order.consigneePhone : trip.order.customer.phone;
    return this.bridge(trip, user, 'DRIVER', trip.driver?.phone ?? null, to, toPhone);
  }

  /** A booking customer calls the driver of their order's live trip. */
  async callFromOrder(user: AuthUser, orderId: string) {
    // The login as it is now: deactivated or moved logins stop at once, and only while booking is open.
    const { party, phone: loginPhone } = await bookingAccount(this.prisma, user.id);
    if (!(await this.settings.get()).channels.bookingEnabled) throw new DomainError('CHANNEL_CLOSED', 'Booking is not open', 403);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: party.id },
      include: { trips: { where: { status: { in: [...CALLABLE_TRIP_STATUSES] } }, include: LIVE_TRIP_INCLUDE, orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!order) throw notFound('Order');
    const trip = order.trips[0];
    if (!trip) throw conflict('TRIP_NOT_LIVE', 'Calls are possible only while the trip is in progress');
    return this.bridge(trip, user, 'CUSTOMER', loginPhone, 'DRIVER', trip.driver?.phone ?? null);
  }

  private async bridge(trip: LiveTrip, user: AuthUser, fromParty: CallParty, fromRaw: string | null, toParty: CallParty, toRaw: string | null) {
    if (!isCallable(trip.status)) throw conflict('TRIP_NOT_LIVE', 'Calls are possible only while the trip is in progress');
    const from = normalisePhone(fromRaw ?? '');
    const to = normalisePhone(toRaw ?? '');
    if (!from) throw conflict('NO_CALLER_NUMBER', 'There is no mobile number on your record to ring');
    if (!to) throw conflict('NO_NUMBER', `There is no mobile number for the ${toParty.toLowerCase()} of this trip`);
    const active = await this.active();
    if (!active) throw new DomainError('VOICE_NOT_SET_UP', 'Calling is not set up on this install', 503);
    const { voice } = await this.settings.get();
    const callerId = active.adapter.virtualNumber(active.config);
    const call = await this.prisma.call.create({
      data: { tripId: trip.id, direction: 'BRIDGE', fromParty, toParty, fromPhone: from, toPhone: to, userId: user.id, providerCode: active.adapter.code, recorded: voice.recording },
    });
    let providerRef: string;
    try {
      ({ providerRef } = await active.adapter.bridge(
        { reference: call.id, from: withCountryCode(from), to: withCountryCode(to), callerId, record: voice.recording, maxSeconds: voice.maxCallMinutes * 60, announce: voice.recording ? RECORDING_NOTICE : null },
        active.config,
      ));
    } catch (err) {
      this.logger.warn(`Call ${call.id} not placed: ${(err as Error).message}`);
      await this.prisma.call.update({ where: { id: call.id }, data: { status: 'FAILED', lastError: (err as Error).message.slice(0, 300), endedAt: new Date() } });
      throw new DomainError('CALL_FAILED', 'The call could not be placed; try again', 502);
    }
    await this.saveRef(call.id, providerRef);
    // The caller learns only the number their phone will show, never the other side's.
    return { callId: call.id, status: 'REQUESTED' as const, callerId };
  }

  /** A provider that repeats an id keeps the call, without an id its reports could match. */
  private async saveRef(id: string, providerRef: string) {
    try {
      await this.prisma.call.update({ where: { id }, data: { providerRef } });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      this.logger.warn(`Voice provider repeated call id ${providerRef}`);
    }
  }

  // ---------- callbacks from the provider ----------

  private async verified(code: string, rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>): Promise<VoiceProvider> {
    const account = await this.prisma.voiceAccount.findUnique({ where: { code } });
    const adapter = this.adapters.get(code);
    const refused = () => new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    // Unknown, switched off, unsigned and test-in-production all answer alike.
    if (!account?.enabled || !account.webhookSecretEnc || !rawBody || !adapter || (adapter.testOnly && this.config.env === 'production')) throw refused();
    if (!adapter.verifyWebhook(rawBody, headers, decryptField(account.webhookSecretEnc, this.config.dataKey))) throw refused();
    return adapter;
  }

  /** Someone dialled the virtual number: connect them to the other side of their live trip, or refuse. */
  async inbound(code: string, rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>, body: unknown) {
    const adapter = await this.verified(code, rawBody, headers);
    let incoming;
    try {
      incoming = adapter.parseInbound(body);
    } catch (err) {
      throw new DomainError('BAD_EVENT', `Could not read the call: ${(err as Error).message}`, 400);
    }
    const from = normalisePhone(incoming.from);
    const fromPhone = from ?? incoming.from.replace(/\D/g, '').slice(-15);
    // Both phones show the virtual number: without it most providers pass the caller's own number through.
    const callerId = await this.virtualNumberOf(adapter, code);
    // The provider asking again about the same call gets the same answer, but only for the same caller.
    const seen = await this.prisma.call.findUnique({ where: { providerCode_providerRef: { providerCode: code, providerRef: incoming.providerRef } } });
    if (seen) return adapter.answer(await this.decisionFor(seen.fromPhone === fromPhone ? seen : null, callerId));
    const recent = await this.prisma.call.count({ where: { direction: 'INBOUND', fromPhone, createdAt: { gt: new Date(Date.now() - 3_600_000) } } });
    const match = from && recent < INBOUND_PER_HOUR ? await this.liveTripFor(from) : null;
    const base = { direction: 'INBOUND' as const, fromPhone, providerCode: code, providerRef: incoming.providerRef };
    const { voice } = await this.settings.get();
    try {
      const call = match
        ? await this.prisma.call.create({ data: { ...base, tripId: match.trip.id, fromParty: match.fromParty, toParty: match.toParty, toPhone: match.toPhone, recorded: voice.recording } })
        : await this.prisma.call.create({ data: { ...base, status: 'REFUSED', lastError: recent >= INBOUND_PER_HOUR ? 'Too many calls from this number' : 'The caller is not on a trip in progress', endedAt: new Date() } });
      return adapter.answer(await this.decisionFor(call, callerId));
    } catch (err) {
      // Two deliveries of the same call at once: answer like the first.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
      const first = await this.prisma.call.findUniqueOrThrow({ where: { providerCode_providerRef: { providerCode: code, providerRef: incoming.providerRef } } });
      return adapter.answer(await this.decisionFor(first.fromPhone === fromPhone ? first : null, callerId));
    }
  }

  private async virtualNumberOf(adapter: VoiceProvider, code: string): Promise<string> {
    const account = await this.prisma.voiceAccount.findUniqueOrThrow({ where: { code } });
    return adapter.virtualNumber(this.configOf(account));
  }

  private async decisionFor(call: Call | null, callerId: string): Promise<ConnectDecision> {
    if (!call || call.status === 'REFUSED' || !call.toPhone) return { connect: null, callerId, record: false, maxSeconds: 0, announce: NOT_LIVE };
    const { voice } = await this.settings.get();
    return { connect: withCountryCode(call.toPhone), callerId, record: call.recorded, maxSeconds: voice.maxCallMinutes * 60, announce: call.recorded ? RECORDING_NOTICE : null };
  }

  /** The most recently active live trip the number belongs to on which the other side can be reached, and whom to connect. */
  private async liveTripFor(phone: string): Promise<{ trip: LiveTrip; fromParty: CallParty; toParty: CallParty; toPhone: string } | null> {
    const trips = await this.prisma.trip.findMany({
      where: {
        status: { in: [...CALLABLE_TRIP_STATUSES] },
        // A trip run by a carrier has no driver of ours to connect.
        driverId: { not: null },
        OR: [
          { driver: { phone } },
          { order: { consigneePhone: phone } },
          { order: { customer: { OR: [{ phone }, { users: { some: { phone, role: Role.CUSTOMER, active: true } } }] } } },
        ],
      },
      include: LIVE_TRIP_INCLUDE,
      orderBy: { updatedAt: 'desc' },
      take: LIVE_CANDIDATES,
    });
    for (const trip of trips) {
      const fromParty: CallParty = trip.driver?.phone === phone ? 'DRIVER' : trip.order.consigneePhone === phone ? 'CONSIGNEE' : 'CUSTOMER';
      const toParty = calleeFor(fromParty, trip.status, !!normalisePhone(trip.order.consigneePhone ?? ''));
      const raw = toParty === 'DRIVER' ? trip.driver?.phone : toParty === 'CONSIGNEE' ? trip.order.consigneePhone : trip.order.customer.phone;
      const toPhone = normalisePhone(raw ?? '');
      if (toPhone) return { trip, fromParty, toParty, toPhone };
    }
    return null;
  }

  /** Status reports: forward only; a recording link is kept only for a call made while recording was on. */
  async reports(code: string, rawBody: Buffer | undefined, headers: Record<string, string | string[] | undefined>, body: unknown) {
    const adapter = await this.verified(code, rawBody, headers);
    let reports: CallReport[];
    try {
      reports = adapter.parseReports(body);
    } catch (err) {
      throw new DomainError('BAD_EVENT', `Could not read the report: ${(err as Error).message}`, 400);
    }
    let applied = 0;
    for (const r of reports) {
      const call = await this.findReported(code, r);
      if (!call) continue;
      const from = ALL_STATUSES.filter((s) => advances(s, r.status));
      const now = new Date();
      const moved = await this.prisma.call.updateMany({
        where: { id: call.id, status: { in: from } },
        data: { status: r.status, ...(isFinal(r.status) ? { endedAt: now } : {}), ...(r.durationSec !== undefined ? { durationSec: r.durationSec } : {}) },
      });
      // Answered: a call in progress, or one completed with some length. The first time counts.
      const answered = r.status === 'IN_PROGRESS' || (r.status === 'COMPLETED' && (r.durationSec ?? 0) > 0);
      if (moved.count && answered) await this.prisma.call.updateMany({ where: { id: call.id, answeredAt: null }, data: { answeredAt: now } });
      // Providers often send the length or the recording in a later report, after the final status.
      let filled = 0;
      if (!moved.count && r.durationSec !== undefined) filled += (await this.prisma.call.updateMany({ where: { id: call.id, durationSec: null }, data: { durationSec: r.durationSec } })).count;
      if (r.recordingUrl) filled += (await this.prisma.call.updateMany({ where: { id: call.id, recorded: true, recordingUrl: null }, data: { recordingUrl: r.recordingUrl } })).count;
      applied += moved.count || (filled ? 1 : 0);
    }
    return { received: reports.length, applied };
  }

  /** By the provider's id, or by our call id for a report that came before the provider's answer was saved. */
  private async findReported(code: string, r: CallReport): Promise<Call | null> {
    const byRef = await this.prisma.call.findUnique({ where: { providerCode_providerRef: { providerCode: code, providerRef: r.providerRef } } });
    if (byRef || !r.reference || !/^[0-9a-f-]{36}$/.test(r.reference)) return byRef;
    return this.prisma.call.findFirst({ where: { id: r.reference, providerCode: code } });
  }

  // ---------- the log ----------

  async list(q: CallQuery, user: AuthUser) {
    const where = { tripId: q.tripId, status: q.status };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.call.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.call.count({ where }),
    ]);
    return {
      items: items.map((c) => ({
        id: c.id, tripId: c.tripId, direction: c.direction, fromParty: c.fromParty, toParty: c.toParty, from: maskPhone(c.fromPhone), to: maskPhone(c.toPhone),
        // Recordings are for admins only.
        status: c.status, durationSec: c.durationSec, recorded: c.recorded, hasRecording: !!c.recordingUrl, recordingUrl: user.role === Role.ADMIN ? c.recordingUrl : null, lastError: c.lastError,
        createdAt: c.createdAt, answeredAt: c.answeredAt, endedAt: c.endedAt,
      })),
      total, page: q.page, pageSize: q.pageSize,
    };
  }

  @Interval(PURGE_EVERY_MS)
  async tick() {
    if (this.config.env === 'test') return;
    await this.purge().catch((err) => this.logger.error(`Call log purge failed: ${(err as Error).message}`));
  }

  /** Drops call log rows past the retention period. */
  async purge(now = new Date()) {
    const { voice } = await this.settings.get();
    const { count } = await this.prisma.call.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - voice.retentionDays * 86_400_000) } } });
    return count;
  }
}

@Controller()
export class VoiceController {
  constructor(private readonly voice: VoiceService) {}

  @Get('voice/providers')
  @Roles(Role.ADMIN, Role.OPS)
  providers() {
    return this.voice.providers();
  }

  @Put('voice/providers/:code')
  @Roles(Role.ADMIN)
  configure(@Param('code') code: string, @Body() dto: ConfigureVoiceDto) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw notFound('Voice provider');
    return this.voice.configure(code, dto);
  }

  @Post('trips/:id/calls')
  @Roles(Role.DRIVER, Role.SUPPLIER)
  @RateLimit({ name: 'masked-call', limit: 20, windowSec: 3600, by: 'user' })
  callFromTrip(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TripCallDto, @CurrentUser() user: AuthUser) {
    return this.voice.callFromTrip(user, id, dto.to);
  }

  @Post('booking/orders/:id/call')
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'masked-call', limit: 20, windowSec: 3600, by: 'user' })
  callFromOrder(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.voice.callFromOrder(user, id);
  }

  @Get('calls')
  @Roles(Role.ADMIN, Role.OPS)
  list(@Query() q: CallQuery, @CurrentUser() user: AuthUser) {
    return this.voice.list(q, user);
  }

  /** The provider asks whom to connect a caller to. */
  @Post('voice/:code/connect')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'voice-connect', limit: 600, windowSec: 60 })
  connect(@Param('code') code: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    return this.voice.inbound(code, req.rawBody, req.headers, body);
  }

  /** Call status reports from the provider. */
  @Post('voice/:code/webhook')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'voice-webhook', limit: 600, windowSec: 60 })
  webhook(@Param('code') code: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    return this.voice.reports(code, req.rawBody, req.headers, body);
  }
}
