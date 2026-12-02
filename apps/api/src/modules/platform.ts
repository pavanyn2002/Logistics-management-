import { Body, Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { OrderChannel, OrderStatus, Prisma, Role } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { generateApiKey } from '../common/api-keys';
import { ApiClientPrincipal, AuthUser, CurrentClient, CurrentUser, PlatformClient, Roles } from '../common/auth';
import { PageQuery, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { requestHash } from '../domain/channels';
import { OrderFieldsDto, OrdersService } from './orders';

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

// ---------- what a platform is shown ----------

const PLATFORM_ORDER_SELECT = {
  id: true, orderNo: true, externalRef: true, status: true, serviceType: true, pricePaise: true,
  pickupName: true, pickupAddress: true, pickupCity: true, pickupState: true, pickupLat: true, pickupLng: true,
  dropName: true, dropAddress: true, dropCity: true, dropState: true, dropLat: true, dropLng: true,
  material: true, weightKg: true, packages: true, vehicleType: true, reportingAt: true, expectedDeliveryAt: true,
  externalRequestHash: true, createdAt: true, updatedAt: true,
  trips: {
    select: { tripNo: true, status: true, trackingToken: true, trackingExpiresAt: true, lrNumber: true },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

type PlatformOrderRow = Prisma.OrderGetPayload<{ select: typeof PLATFORM_ORDER_SELECT }>;

export interface PlatformOrderView {
  id: string;
  orderNo: string;
  externalRef: string | null;
  status: OrderStatus;
  serviceType: string;
  pricePaise: number;
  pickup: { name: string; address: string; city: string; state: string; lat: number | null; lng: number | null };
  drop: { name: string; address: string; city: string; state: string; lat: number | null; lng: number | null };
  material: string;
  weightKg: number;
  packages: number | null;
  vehicleType: string;
  reportingAt: Date;
  expectedDeliveryAt: Date | null;
  trip: { tripNo: string; status: string; lrNumber: string | null; trackingUrl: string | null } | null;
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
    pickup: { name: o.pickupName, address: o.pickupAddress, city: o.pickupCity, state: o.pickupState, lat: o.pickupLat, lng: o.pickupLng },
    drop: { name: o.dropName, address: o.dropAddress, city: o.dropCity, state: o.dropState, lat: o.dropLat, lng: o.dropLng },
    material: o.material, weightKg: o.weightKg, packages: o.packages, vehicleType: o.vehicleType,
    reportingAt: o.reportingAt, expectedDeliveryAt: o.expectedDeliveryAt,
    trip: t ? { tripNo: t.tripNo, status: t.status, lrNumber: t.lrNumber, trackingUrl: trackingLive && publicBaseUrl ? `${publicBaseUrl}/track/${t.trackingToken}` : null } : null,
    createdAt: o.createdAt, updatedAt: o.updatedAt,
  };
}

// ---------- services ----------

@Injectable()
export class ApiClientsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateApiClientDto, user: AuthUser) {
    const customer = await this.prisma.party.findUnique({ where: { id: dto.customerId } });
    if (!customer || !customer.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Customer not found');
    if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', `Customer is ${customer.status}`);
    return this.prisma.apiClient.create({ data: { name: dto.name.trim(), customerId: dto.customerId, createdById: user.id }, select: this.select });
  }

  list() {
    return this.prisma.apiClient.findMany({ select: this.select, orderBy: { createdAt: 'desc' }, take: 200 });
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
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Idempotent by (client, externalRef): the same request again returns the original order;
   * a different request with a reference already used is refused, so a platform bug cannot silently drop an order.
   */
  async create(client: ApiClientPrincipal, dto: PlatformOrderDto): Promise<{ order: PlatformOrderView; replayed: boolean }> {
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

  async get(client: ApiClientPrincipal, externalRef: string) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    return this.view(row);
  }

  async list(client: ApiClientPrincipal, q: PlatformOrderQuery) {
    const where: Prisma.OrderWhereInput = { apiClientId: client.clientId, ...(q.status ? { status: q.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.order.findMany({ where, select: PLATFORM_ORDER_SELECT, orderBy: { createdAt: 'desc' }, ...paging(q) }),
      this.prisma.order.count({ where }),
    ]);
    return { items: rows.map((r) => this.view(r)), total };
  }

  async cancel(client: ApiClientPrincipal, externalRef: string) {
    const row = await this.findRow(client.clientId, externalRef);
    if (!row) throw notFound('Order');
    await this.orders.cancel(row.id);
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

  @Post('orders/:ref/cancel')
  cancel(@Param() p: ExternalRefParam, @CurrentClient() client: ApiClientPrincipal) {
    return this.platform.cancel(client, p.ref);
  }
}
