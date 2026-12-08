import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { OrderChannel, OrderStatus, Prisma, Role, ServiceType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import * as path from 'node:path';
import type { Response } from 'express';
import { generateApiKey } from '../common/api-keys';
import { ApiClientPrincipal, AuthUser, CurrentClient, CurrentUser, PlatformClient, Roles } from '../common/auth';
import { PageQuery, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { capList, markCut } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { orderIntakeRefusal, requestHash } from '../domain/channels';
import { PINCODE, PlatformMilestone, milestoneFor } from '../domain/service-area';
import { CitiesService, ServedCity } from './cities';
import { FaresService, quoteView } from './fares';
import { HUB_CODE, HUB_CODE_MESSAGE, HubsService } from './hubs';
import { CURRENT_SLOT, MoveSlotDto, SlotsService, bookedSlotView } from './slots';
import { NO_HUB, OrderFieldsDto, OrdersService, hubOrPickup } from './orders';
import { SettingsService } from './settings';
import { proofFileIds } from '../domain/safeguards';

/** API clients listed at once, and status events returned for one order. */
const CLIENT_LIST_LIMIT = 200;
const EVENT_LIMIT = 500;
/** A client may hold a few live keys at once so it can rotate without downtime. */
const MAX_ACTIVE_KEYS_PER_CLIENT = 5;
/** No slash: the reference is used as a path segment (GET /platform/orders/:ref). */
const EXTERNAL_REF = /^[A-Za-z0-9._:-]{1,100}$/;

// ---------- DTOs ----------

class CreateApiClientDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsUUID() customerId: string;
}

class UpdateApiClientDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

class CreateKeyDto {
  @IsString() @MinLength(2) @MaxLength(80) label: string;
}

class PlatformOrderDto extends OrderFieldsDto {
  /** The platform's own order or shipment id. Sending it again returns the order already created for it. */
  @Matches(EXTERNAL_REF, { message: 'externalRef must be 1–100 characters: letters, digits and . _ : -' }) externalRef: string;
}

class PlatformOrderQuery extends PageQuery {
  @IsOptional() @IsEnum(OrderStatus) status?: OrderStatus;
}

class ExternalRefParam {
  @Matches(EXTERNAL_REF) ref: string;
}

class PodFileParam extends ExternalRefParam {
  @IsUUID() fileId: string;
}

class ServiceabilityQuery {
  /** Not required on a quote that names a hub (QuoteRequestDto.hubCode); serviceability takes no hub code, so required there. */
  @ValidateIf(NO_HUB) @Matches(PINCODE, { message: 'pickupPincode must be a six-digit PIN code' }) pickupPincode: string;
  @Matches(PINCODE, { message: 'dropPincode must be a six-digit PIN code' }) dropPincode: string;
  /** Coordinates, when the platform has them, are matched against zone shapes before PIN codes. */
  @IsOptional() @Type(() => Number) @IsLatitude() pickupLat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() pickupLng?: number;
  @IsOptional() @Type(() => Number) @IsLatitude() dropLat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() dropLng?: number;
  /** The service the platform will book, as on the order: these endpoints answer for trips inside one city's zones. */
  @IsEnum(ServiceType) serviceType: ServiceType;
}

class QuoteRequestDto extends ServiceabilityQuery {
  /** The storefront's own code of the hub the trip leaves from: the pickup is the hub's, as on the order (PRD HUB-4). */
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) hubCode?: string | null;
  @Type(() => Number) @IsInt() @Min(1) @Max(80000) weightKg: number;
  /** Leave empty to get the smallest vehicle type that can carry the weight and has a price. */
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(6000) distanceKm?: number;
  /** Loading or unloading helpers, priced by the fare rule; at most `fares.maxHelpers` (20 is only the field's sanity cap). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) helpers?: number;
  /** When the trip starts; defaults to now. Decides the night surcharge and which rates apply. */
  @IsOptional() @IsDateString() pickupAt?: string;
}

// ---------- what a platform is shown ----------

const PLATFORM_ORDER_SELECT = {
  id: true, orderNo: true, externalRef: true, status: true, serviceType: true, pricePaise: true, pricing: true, fareLines: true, quoteId: true, helpers: true,
  pickupName: true, pickupAddress: true, pickupCity: true, pickupState: true, pickupPincode: true, pickupLat: true, pickupLng: true,
  dropName: true, dropAddress: true, dropCity: true, dropState: true, dropPincode: true, dropLat: true, dropLng: true,
  material: true, weightKg: true, packages: true, volumeL: true, vehicleType: true, reportingAt: true, expectedDeliveryAt: true,
  externalRequestHash: true, createdAt: true, updatedAt: true, codPaise: true, fareAtDrop: true, toHub: true, attempts: true,
  codCollection: { select: { amountPaise: true, mode: true, collectedAt: true, remittance: { select: { remittanceNo: true, status: true } } } },
  hub: { select: { code: true } },
  transferToHub: { select: { code: true } },
  slotBookings: CURRENT_SLOT,
  trips: {
    select: { tripNo: true, status: true, trackingToken: true, trackingExpiresAt: true, lrNumber: true, pickupCode: { select: { code: true } } },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

type PlatformOrderRow = Prisma.OrderGetPayload<{ select: typeof PLATFORM_ORDER_SELECT }>;

export interface PlatformPlace { name: string; address: string; city: string; state: string; pincode: string | null; lat: number | null; lng: number | null }

export interface PlatformEvent {
  at: Date;
  kind: 'ORDER_CREATED' | 'TRIP_STATUS' | 'ORDER_CANCELLED';
  milestone: PlatformMilestone | 'created';
  tripNo: string | null;
  tripStatus: string | null;
}

export interface PlatformOrderView {
  id: string;
  orderNo: string;
  externalRef: string | null;
  status: OrderStatus;
  serviceType: string;
  pricePaise: number;
  /** RATE_CARD, FARE_ENGINE or MANUAL; null on orders made before fares. */
  pricing: string | null;
  /** The priced lines behind pricePaise. */
  fareLines: unknown;
  quoteId: string | null;
  helpers: number;
  /** The storefront's code of the hub the order ships from (PRD HUB-4), or null. */
  hubCode: string | null;
  /** The delivery slot it is booked in (PRD SLT-3), or null. */
  slot: ReturnType<typeof bookedSlotView> | null;
  pickup: PlatformPlace;
  drop: PlatformPlace;
  material: string;
  weightKg: number;
  packages: number | null;
  volumeL: number | null;
  vehicleType: string;
  reportingAt: Date;
  expectedDeliveryAt: Date | null;
  trip: { tripNo: string; status: string; lrNumber: string | null; trackingUrl: string | null; pickupCode: string | null } | null;
  /** Cash on delivery taken for the merchant at the drop (PRD BKG-13), and whether the receiver pays the fare there. */
  codPaise: number;
  fareAtDrop: boolean;
  toHub: boolean;
  /** A hub-to-hub transfer (PRD HUB-5): the code of the hub it is delivered to. */
  transferToHubCode: string | null;
  attempts: number;
  cod: { amountPaise: number; mode: string; collectedAt: Date; remittanceNo: string | null } | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Only what the booking platform needs. Hire price, supplier, driver identity and internal notes are never sent:
 * the platform is a customer, and the existing rule "hire price is never sent to the customer side" applies.
 */
export function toPlatformOrder(o: PlatformOrderRow, publicBaseUrl: string, now = new Date()): PlatformOrderView {
  const t = o.trips[0];
  const trackingLive = t && t.status !== 'CANCELLED' && (!t.trackingExpiresAt || t.trackingExpiresAt > now);
  return {
    id: o.id, orderNo: o.orderNo, externalRef: o.externalRef, status: o.status, serviceType: o.serviceType, pricePaise: o.pricePaise,
    pricing: o.pricing, fareLines: o.fareLines ?? null, quoteId: o.quoteId, helpers: o.helpers, hubCode: o.hub?.code ?? null,
    slot: o.slotBookings[0] ? bookedSlotView(o.slotBookings[0]) : null,
    pickup: { name: o.pickupName, address: o.pickupAddress, city: o.pickupCity, state: o.pickupState, pincode: o.pickupPincode, lat: o.pickupLat, lng: o.pickupLng },
    drop: { name: o.dropName, address: o.dropAddress, city: o.dropCity, state: o.dropState, pincode: o.dropPincode, lat: o.dropLat, lng: o.dropLng },
    material: o.material, weightKg: o.weightKg, packages: o.packages, volumeL: o.volumeL, vehicleType: o.vehicleType,
    reportingAt: o.reportingAt, expectedDeliveryAt: o.expectedDeliveryAt,
    trip: t
      ? {
          tripNo: t.tripNo, status: t.status, lrNumber: t.lrNumber, trackingUrl: trackingLive && publicBaseUrl ? `${publicBaseUrl}/track/${t.trackingToken}` : null,
          // The code the sender gives the driver at handover (PRD TRP-11), for the platform to show its seller until loading.
          pickupCode: t.pickupCode && (t.status === 'ASSIGNED' || t.status === 'AT_PICKUP') ? t.pickupCode.code : null,
        }
      : null,
    codPaise: o.codPaise, fareAtDrop: o.fareAtDrop, toHub: o.toHub, transferToHubCode: o.transferToHub?.code ?? null, attempts: o.attempts,
    cod: o.codCollection
      ? {
          amountPaise: o.codCollection.amountPaise, mode: o.codCollection.mode, collectedAt: o.codCollection.collectedAt,
          // A withdrawn draft's collections went back, so a statement named here is a live one.
          remittanceNo: o.codCollection.remittance && o.codCollection.remittance.status !== 'CANCELLED' ? o.codCollection.remittance.remittanceNo : null,
        }
      : null,
    createdAt: o.createdAt, updatedAt: o.updatedAt,
  };
}

// ---------- services ----------

/** Same-city on-demand goes the same day; scheduled takes the city's transit days. */
const transitDays = (city: ServedCity, serviceType: ServiceType) => (serviceType === ServiceType.CITY_ON_DEMAND ? 0 : city.scheduledTransitDays);

@Injectable()
export class ApiClientsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateApiClientDto, user: AuthUser) {
    const customer = await this.prisma.party.findUnique({ where: { id: dto.customerId } });
    if (!customer || !customer.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Customer not found');
    if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', `Customer is ${customer.status}`);
    return this.prisma.apiClient.create({ data: { name: dto.name.trim(), customerId: dto.customerId, createdById: user.id }, select: this.select });
  }

  /** The latest clients; an answer cut at the limit says so (X-List-Cut). */
  async list() {
    return capList(await this.prisma.apiClient.findMany({ select: this.select, orderBy: { createdAt: 'desc' }, take: CLIENT_LIST_LIMIT + 1 }), CLIENT_LIST_LIMIT);
  }

  async update(id: string, dto: UpdateApiClientDto) {
    await this.mustExist(id);
    return this.prisma.apiClient.update({ where: { id }, data: { name: dto.name?.trim(), active: dto.active }, select: this.select });
  }

  /** The key is returned once, here. Only its hash is stored. */
  async createKey(clientId: string, dto: CreateKeyDto, user: AuthUser) {
    return this.prisma.$transaction(async (tx) => {
      // Serialise key creation per client so the active-key cap holds under concurrent requests.
      await tx.$queryRaw`SELECT id FROM "ApiClient" WHERE id = ${clientId} FOR UPDATE`;
      const client = await tx.apiClient.findUnique({ where: { id: clientId } });
      if (!client) throw notFound('API client');
      const active = await tx.apiKey.count({ where: { clientId, revokedAt: null } });
      if (active >= MAX_ACTIVE_KEYS_PER_CLIENT) {
        throw conflict('TOO_MANY_KEYS', `This client already has ${MAX_ACTIVE_KEYS_PER_CLIENT} active keys. Revoke one first.`);
      }
      const generated = generateApiKey();
      const row = await tx.apiKey.create({ data: { clientId, label: dto.label.trim(), prefix: generated.prefix, keyHash: generated.hash, createdById: user.id } });
      return { id: row.id, label: row.label, prefix: row.prefix, createdAt: row.createdAt, key: generated.key };
    });
  }

  async revokeKey(clientId: string, keyId: string) {
    const done = await this.prisma.apiKey.updateMany({ where: { id: keyId, clientId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (done.count !== 1) {
      const exists = await this.prisma.apiKey.findFirst({ where: { id: keyId, clientId } });
      if (!exists) throw notFound('API key');
    }
    return { ok: true };
  }

  private async mustExist(id: string) {
    const c = await this.prisma.apiClient.findUnique({ where: { id }, select: { id: true } });
    if (!c) throw notFound('API client');
  }

  private readonly select = {
    id: true, name: true, active: true, createdAt: true, updatedAt: true,
    customer: { select: { id: true, name: true } },
    keys: { select: { id: true, label: true, prefix: true, createdAt: true, lastUsedAt: true, revokedAt: true }, orderBy: { createdAt: 'desc' as const } },
  } satisfies Prisma.ApiClientSelect;
}

@Injectable()
export class PlatformOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly settings: SettingsService,
    private readonly cities: CitiesService,
    private readonly fares: FaresService,
    private readonly hubs: HubsService,
    private readonly slots: SlotsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** Whether both ends are in one city's zones. Refused with 403 while the API channel is closed. */
  async serviceability(q: ServiceabilityQuery) {
    const serviceType = await this.openChannel(q.serviceType);
    const served = await this.resolve(q);
    if (!served.ok) return { serviceable: false, city: null, cityCode: null, transitDays: null, reason: served.message };
    return { serviceable: true, city: served.city.name, cityCode: served.city.code, transitDays: transitDays(served.city, serviceType) };
  }

  /**
   * A stored quote for a trip inside one city's zones, priced as the API channel allows: the client's rate card, the
   * fare rules, or the rate card then the fare rules (PRD FARE-2, FARE-3). Without a vehicle type, the smallest type
   * offered for the service type that can carry the weight and has a price wins. Booking with its quoteId before it
   * expires keeps the price.
   */
  async quote(client: ApiClientPrincipal, sent: QuoteRequestDto) {
    const serviceType = await this.openChannel(sent.serviceType);
    // Quotes are placed by city zones; an intercity booking is priced from the rate card when it is created.
    if (serviceType === ServiceType.INTERCITY_FTL) throw new DomainError('SAME_CITY_ONLY', 'Quotes are for same-city trips; book intercity orders directly, priced from your rate card');
    const { dto, hub } = await this.fromHub(client, sent);
    const served = await this.resolve(dto);
    if (!served.ok) throw new DomainError('NOT_SERVICEABLE', served.message, 422);
    if (hub && !(await this.hubs.serves(hub.id, { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng }))) {
      throw new DomainError('HUB_DOES_NOT_SERVE', `The hub "${hub.code}" does not deliver to this drop: choose a hub that serves it (GET platform/hubs/lookup)`);
    }
    const city = served.city;
    const { quote, vehicle, priced } = await this.fares.quote(
      {
        channel: OrderChannel.API, customerId: client.customerId, serviceType, cityId: city.id, pickupCity: city.name, dropCity: city.name,
        pickup: { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng }, drop: { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng },
        weightKg: dto.weightKg, helpers: dto.helpers ?? 0, distanceKm: dto.distanceKm ?? null, at: dto.pickupAt ? new Date(dto.pickupAt) : new Date(),
      },
      dto.vehicleType,
      client.clientId,
    );
    // Without a vehicle type the quote picks one; it must be one the hub can load, or the order would be refused.
    if (hub) HubsService.mustLoad(hub, vehicle.code);
    return { ...quoteView(quote, vehicle, priced), city: city.name, cityCode: city.code, transitDays: transitDays(city, serviceType) };
  }

  /**
   * A quote that names a hub takes its pickup from it, exactly as the order will (OrdersService.withHub), so the quote's
   * terms match the order's. Returns a new request; the one sent is not changed.
   */
  private async fromHub(client: ApiClientPrincipal, dto: QuoteRequestDto) {
    if (dto.hubCode == null) return { dto, hub: null };
    hubOrPickup([dto.pickupPincode, dto.pickupLat, dto.pickupLng]);
    const hub = await this.hubs.forOrder(client.customerId, dto.hubCode, dto.vehicleType);
    return { dto: { ...dto, pickupPincode: hub.pincode, pickupLat: hub.lat, pickupLng: hub.lng }, hub };
  }

  /** Status history, oldest first: the order's creation, each trip status change, and its cancellation. */
  async events(client: ApiClientPrincipal, externalRef: string): Promise<{ items: PlatformEvent[] }> {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    const found = await this.prisma.tripEvent.findMany({
      where: { type: 'STATE_CHANGE', trip: { orderId: row.id } },
      select: { createdAt: true, toStatus: true, trip: { select: { tripNo: true, returnToSender: true } } },
      orderBy: { createdAt: 'asc' },
      take: EVENT_LIMIT + 1,
    });
    const cut = found.length > EVENT_LIMIT;
    const tripEvents = found.slice(0, EVENT_LIMIT);
    const items: PlatformEvent[] = [
      { at: row.createdAt, kind: 'ORDER_CREATED', milestone: 'created', tripNo: null, tripStatus: null },
      ...tripEvents.map((e): PlatformEvent => ({ at: e.createdAt, kind: 'TRIP_STATUS', milestone: milestoneFor(e.toStatus, e.trip.returnToSender), tripNo: e.trip.tripNo, tripStatus: e.toStatus })),
    ];
    // An order is cancelled only while no trip runs, so its last update is the cancellation.
    if (row.status === 'CANCELLED') items.push({ at: row.updatedAt, kind: 'ORDER_CANCELLED', milestone: 'cancelled', tripNo: null, tripStatus: null });
    // A history longer than the limit keeps its oldest events and says it was cut (X-List-Cut).
    return cut ? markCut({ items }, EVENT_LIMIT) : { items };
  }

  /** Proof of delivery for the order's latest trip that has one. Remarks and staff notes stay internal. */
  async pod(client: ApiClientPrincipal, externalRef: string) {
    const pod = await this.findPod(client, externalRef);
    // The receiver's signature is proof too, and may be the only one: without it a signed delivery reached the
    // platform as a proof with no code and no file.
    const fileIds = proofFileIds(pod);
    const files = fileIds.length
      ? await this.prisma.storedFile.findMany({ where: { id: { in: fileIds } }, select: { id: true, mime: true, size: true } })
      : [];
    return {
      tripNo: pod.trip.tripNo,
      status: pod.verifiedAt ? 'VERIFIED' : pod.rejectedNote ? 'REJECTED' : 'SUBMITTED',
      receiverName: pod.receiverName, otpVerified: pod.otpVerified, shortageNote: pod.shortageNote,
      submittedAt: pod.submittedAt, verifiedAt: pod.verifiedAt,
      files: files.map((f) => ({ ...f, path: `/platform/orders/${encodeURIComponent(externalRef)}/pod/files/${f.id}` })),
    };
  }

  /** A POD photo or scan, only if it belongs to this order's proof of delivery. */
  async podFile(client: ApiClientPrincipal, externalRef: string, fileId: string) {
    const pod = await this.findPod(client, externalRef);
    if (!proofFileIds(pod).includes(fileId)) throw notFound('File');
    const file = await this.prisma.storedFile.findUnique({ where: { id: fileId } });
    if (!file) throw notFound('File');
    return { id: file.id, mime: file.mime, absolutePath: path.resolve(this.config.storageDir, file.path) };
  }

  private async findPod(client: ApiClientPrincipal, externalRef: string) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    const pod = await this.prisma.pod.findFirst({
      where: { trip: { orderId: row.id } },
      include: { trip: { select: { tripNo: true } } },
      orderBy: { submittedAt: 'desc' },
    });
    if (!pod) throw new DomainError('POD_NOT_AVAILABLE', 'No proof of delivery has been submitted for this order yet', 404);
    return pod;
  }

  /** The service type asked about, once the API channel and that service type are open. */
  private async openChannel(serviceType: ServiceType) {
    const refusal = orderIntakeRefusal(await this.settings.get(), OrderChannel.API, serviceType);
    if (refusal) throw new DomainError(refusal.code, refusal.message, refusal.code === 'CHANNEL_CLOSED' ? 403 : 422);
    return serviceType;
  }

  private resolve(q: ServiceabilityQuery) {
    return this.cities.resolveTrip(
      { pincode: q.pickupPincode, lat: q.pickupLat, lng: q.pickupLng },
      { pincode: q.dropPincode, lat: q.dropLat, lng: q.dropLng },
    );
  }

  /**
   * Idempotent by (client, externalRef): the same request again returns the original order;
   * a different request with a reference already used is refused, so a platform bug cannot silently drop an order.
   */
  async create(client: ApiClientPrincipal, dto: PlatformOrderDto): Promise<{ order: PlatformOrderView; replayed: boolean }> {
    // Required from a platform, as on quotes: a default could book another service than the one quoted. (Checked here:
    // the shared order fields mark it optional for the console, and a subclass cannot undo that.)
    if (!dto.serviceType) throw new DomainError('BAD_REQUEST', `serviceType is required: one of ${Object.values(ServiceType).join(', ')}`, 400);
    const { externalRef, ...fields } = dto;
    const hash = requestHash(fields);

    const existing = await this.findRow(client.clientId, externalRef);
    if (existing) return this.replay(existing, hash);

    try {
      await this.orders.create(
        { ...fields, customerId: client.customerId },
        { channel: OrderChannel.API, createdById: client.clientId, apiClientId: client.clientId, externalRef, externalRequestHash: hash },
      );
    } catch (err) {
      // Two identical requests raced: the loser finds the winner's order.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const raced = await this.findRow(client.clientId, externalRef);
        if (raced) return this.replay(raced, hash);
      }
      throw err;
    }
    const created = await this.findRow(client.clientId, externalRef);
    if (!created) throw new DomainError('INTERNAL', 'Order was not saved', 500);
    return { order: this.view(created), replayed: false };
  }

  /** Moves the order to another slot of its hub before the cut-off (PRD SLT-4); the old place is freed. */
  async moveSlot(client: ApiClientPrincipal, externalRef: string, dto: MoveSlotDto) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    // Only the channel: an order already taken keeps its service even if new orders of it are switched off.
    if (!(await this.settings.get()).channels.apiEnabled) throw new DomainError('CHANNEL_CLOSED', 'Platform API orders are switched off for this install.', 403);
    await this.slots.move(row.id, dto, { kind: 'platform', customerId: client.customerId, apiClientId: client.clientId });
    return this.get(client, externalRef);
  }

  async get(client: ApiClientPrincipal, externalRef: string) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    return this.view(row);
  }

  async list(client: ApiClientPrincipal, q: PlatformOrderQuery) {
    const where: Prisma.OrderWhereInput = { apiClientId: client.clientId, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({ where, select: PLATFORM_ORDER_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.order.count({ where }),
    ]);
    return { items: rows.map((r) => this.view(r)), total };
  }

  async cancel(client: ApiClientPrincipal, externalRef: string) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    // Cancelling twice is fine: a retry after a lost response must not fail.
    if (row.status === 'CANCELLED') return this.view(row);
    try {
      await this.orders.cancel(row.id, client.clientId);
    } catch (err) {
      // Two cancels raced: the loser finds the order already cancelled.
      const now = await this.findRow(client.clientId, externalRef);
      if (now?.status !== 'CANCELLED') throw err;
    }
    return this.get(client, externalRef);
  }

  private replay(row: PlatformOrderRow, hash: string) {
    if (row.externalRequestHash !== hash) {
      throw conflict('IDEMPOTENCY_CONFLICT', `An order with externalRef "${row.externalRef}" already exists with different details. Use a new reference for a new order.`);
    }
    return { order: this.view(row), replayed: true };
  }

  private findRow(clientId: string, externalRef: string) {
    return this.prisma.order.findUnique({ where: { apiClientId_externalRef: { apiClientId: clientId, externalRef } }, select: PLATFORM_ORDER_SELECT });
  }

  private view(row: PlatformOrderRow) {
    return toPlatformOrder(row, this.config.publicBaseUrl);
  }
}

// ---------- controllers ----------

/** Admin management of the platforms allowed to book through the API. */
@Controller('api-clients')
@Roles(Role.ADMIN)
export class ApiClientsController {
  constructor(private readonly clients: ApiClientsService) {}

  @Post()
  create(@Body() dto: CreateApiClientDto, @CurrentUser() user: AuthUser) {
    return this.clients.create(dto, user);
  }

  @Get()
  list() {
    return this.clients.list();
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateApiClientDto) {
    return this.clients.update(id, dto);
  }

  @Post(':id/keys')
  @RateLimit({ name: 'api-key-create', limit: 20, windowSec: 3600, by: 'user' })
  createKey(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateKeyDto, @CurrentUser() user: AuthUser) {
    return this.clients.createKey(id, dto, user);
  }

  @Post(':id/keys/:keyId/revoke')
  revokeKey(@Param('id', ParseUUIDPipe) id: string, @Param('keyId', ParseUUIDPipe) keyId: string) {
    return this.clients.revokeKey(id, keyId);
  }
}

/** The API a booking platform calls with its key (PRD CHN-3). Every query is scoped to the calling client. */
@Controller('platform')
@PlatformClient()
export class PlatformOrdersController {
  constructor(private readonly platform: PlatformOrdersService) {}

  @Post('orders')
  async create(@Body() dto: PlatformOrderDto, @CurrentClient() client: ApiClientPrincipal, @Res({ passthrough: true }) res: Response) {
    const result = await this.platform.create(client, dto);
    if (result.replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return result.order;
  }

  @Get('orders')
  list(@Query() q: PlatformOrderQuery, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.list(client, q);
  }

  @Get('orders/:ref')
  get(@Param() p: ExternalRefParam, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.get(client, p.ref);
  }

  @Post('orders/:ref/slot')
  @HttpCode(200)
  moveSlot(@Param() p: ExternalRefParam, @Body() dto: MoveSlotDto, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.moveSlot(client, p.ref, dto);
  }

  @Post('orders/:ref/cancel')
  cancel(@Param() p: ExternalRefParam, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.cancel(client, p.ref);
  }

  @Get('serviceability')
  serviceability(@Query() q: ServiceabilityQuery) {
    return this.platform.serviceability(q);
  }

  @Post('quotes')
  @HttpCode(200)
  quote(@Body() dto: QuoteRequestDto, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.quote(client, dto);
  }

  @Get('orders/:ref/events')
  events(@Param() p: ExternalRefParam, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.events(client, p.ref);
  }

  @Get('orders/:ref/pod')
  pod(@Param() p: ExternalRefParam, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.pod(client, p.ref);
  }

  @Get('orders/:ref/pod/files/:fileId')
  async podFile(@Param() p: PodFileParam, @CurrentClient() client: ApiClientPrincipal, @Res() res: Response) {
    const file = await this.platform.podFile(client, p.ref, p.fileId);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${file.id}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(file.absolutePath);
  }
}
