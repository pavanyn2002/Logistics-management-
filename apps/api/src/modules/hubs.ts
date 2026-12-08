import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Hub, HubKind, Prisma, Role } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsLatitude, IsLongitude, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { ApiClientPrincipal, CurrentClient, PlatformClient, Roles } from '../common/auth';
import { OmitOrSet, OptionalOnUpdate, PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { markCut } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { HubArea, RankedHub, hubServes, normaliseHolidays, rankHubs, validateOpeningHours } from '../domain/hubs';
import { PINCODE } from '../domain/service-area';
import { Geometry, PlaceRef, ZoneRef, cityAt, normalisePincodes } from '../domain/zones';
import { CitiesService, PlaceQuery, ServedCity } from './cities';
import { SettingsService } from './settings';

/** An owner's hubs listed at once for its storefront. */
const OWNER_HUB_LIMIT = 500;

/** The merchant's code for a hub, as orders and storefronts send it. */
export const HUB_CODE = /^[A-Za-z0-9._-]{1,40}$/;
export const HUB_CODE_MESSAGE = 'hubCode must be 1–40 letters, digits, dots, underscores or hyphens';

// ---------- DTOs ----------

class HubFields {
  @OptionalOnUpdate() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @OmitOrSet() @IsEnum(HubKind) kind?: HubKind;
  @OptionalOnUpdate() @IsString() @MinLength(5) @MaxLength(300) addressLine?: string;
  @OptionalOnUpdate() @Matches(PINCODE, { message: 'pincode must be a six-digit PIN code' }) pincode?: string;
  @OptionalOnUpdate() @IsLatitude() lat?: number;
  @OptionalOnUpdate() @IsLongitude() lng?: number;
  @IsOptional() @IsString() @MaxLength(120) contactName?: string | null;
  @IsOptional() @IsString() @MaxLength(20) contactPhone?: string | null;
  /** { mon: [{ from: "09:00", to: "21:00" }], ... }; a day left out is closed. */
  @OptionalOnUpdate() @IsObject() openingHours?: Record<string, unknown>;
  @OmitOrSet() @IsArray() @ArrayMaxSize(730) @IsString({ each: true }) holidays?: string[];
  /** Vehicle type codes that can load here; empty means any. */
  @OmitOrSet() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) vehicleTypes?: string[];
  /** Serviceable zones of the hub's city it delivers to. With no zones and no PIN codes it serves its whole city. */
  @OmitOrSet() @IsArray() @ArrayMaxSize(200) @IsUUID('4', { each: true }) zoneIds?: string[];
  @OmitOrSet() @IsArray() @ArrayMaxSize(2000) @IsString({ each: true }) pincodes?: string[];
  @OmitOrSet() @IsInt() @Min(0) @Max(10000) priority?: number;
  @OmitOrSet() @IsBoolean() active?: boolean;
}

class CreateHubDto extends HubFields {
  static readonly creating = true;
  @IsUUID() ownerId: string;
  @Matches(HUB_CODE, { message: 'code must be 1–40 letters, digits, dots, underscores or hyphens' }) code: string;
  declare name: string;
  declare addressLine: string;
  declare pincode: string;
  declare lat: number;
  declare lng: number;
  declare openingHours: Record<string, unknown>;
}

/** Owner and code are fixed: orders and storefronts refer to the hub by them. */
class UpdateHubDto extends HubFields {}

class HubQuery extends PageQuery {
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsUUID() cityId?: string;
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() active?: boolean;
}

class StaffLookupQuery extends PlaceQuery {
  @IsUUID() ownerId: string;
}

// ---------- views ----------

const HUB_INCLUDE = {
  owner: { select: { id: true, name: true } },
  city: { select: { id: true, code: true, name: true } },
  zones: { select: { id: true, name: true, active: true }, orderBy: { name: 'asc' as const } },
} satisfies Prisma.HubInclude;

type HubRow = Prisma.HubGetPayload<{ include: typeof HUB_INCLUDE }>;

/** What a storefront or the lookup is shown: no owner, contact or internal ids beyond the hub's own. */
export function publicHub(h: Pick<Hub, 'code' | 'name' | 'kind' | 'addressLine' | 'pincode' | 'lat' | 'lng' | 'openingHours' | 'holidays' | 'vehicleTypes' | 'priority' | 'active'> & { city: { code: string; name: string } }) {
  return {
    code: h.code, name: h.name, kind: h.kind, addressLine: h.addressLine, pincode: h.pincode, lat: h.lat, lng: h.lng,
    city: { code: h.city.code, name: h.city.name }, openingHours: h.openingHours, holidays: h.holidays, vehicleTypes: h.vehicleTypes,
    priority: h.priority, active: h.active,
  };
}

/** A hub with the zones and the city its service is decided by. */
export interface LoadedHub extends HubArea { row: Hub & { city: { code: string; name: string } }; city: ServedCity }

// ---------- service ----------

@Injectable()
export class HubsService {
  constructor(private readonly prisma: PrismaService, private readonly cities: CitiesService) {}

  async create(dto: CreateHubDto) {
    await this.mustBeOwner(dto.ownerId);
    const city = await this.cityOf({ lat: dto.lat, lng: dto.lng, pincode: dto.pincode });
    const data = await this.checked(dto, city.id);
    try {
      return await this.prisma.hub.create({
        data: {
          ...data.fields, ownerId: dto.ownerId, code: dto.code, cityId: city.id,
          zones: { connect: (data.zoneIds ?? []).map((id) => ({ id })) },
        } as Prisma.HubUncheckedCreateInput,
        include: HUB_INCLUDE,
      });
    } catch (err) {
      throw this.duplicate(err);
    }
  }

  async update(id: string, dto: UpdateHubDto) {
    const hub = await this.prisma.hub.findUnique({ where: { id }, include: { zones: { select: { id: true } } } });
    if (!hub) throw notFound('Hub');
    // Reopening a hub of an erased customer, or giving it a contact again, would bring back what the erasure cleared.
    const reopens = dto.active === true && !hub.active;
    if (reopens || (dto.contactName != null && dto.contactName.trim() !== '') || (dto.contactPhone != null && dto.contactPhone !== '')) {
      await this.mustBeOwner(hub.ownerId);
    }
    // Only a changed point is a move: an edit that sends the stored point back (the console sends the whole form) keeps
    // the city, so a hub whose zone or city was switched off can still be changed and closed.
    const point = { lat: dto.lat ?? hub.lat, lng: dto.lng ?? hub.lng, pincode: dto.pincode ?? hub.pincode };
    const moved = point.lat !== hub.lat || point.lng !== hub.lng || point.pincode !== hub.pincode;
    const cityId = moved ? (await this.cityOf(point)).id : hub.cityId;
    // Zones belong to a city: a hub that moves city keeps its zones only if the request names zones of the new city.
    const zoneIds = dto.zoneIds ?? (cityId === hub.cityId ? undefined : hub.zones.map((z) => z.id));
    const data = await this.checked({ ...dto, zoneIds }, cityId);
    return this.prisma.hub.update({
      where: { id },
      data: {
        ...data.fields, cityId,
        ...(data.zoneIds ? { zones: { set: data.zoneIds.map((z) => ({ id: z })) } } : {}),
      } as Prisma.HubUncheckedUpdateInput,
      include: HUB_INCLUDE,
    });
  }

  async get(id: string): Promise<HubRow> {
    const hub = await this.prisma.hub.findUnique({ where: { id }, include: HUB_INCLUDE });
    if (!hub) throw notFound('Hub');
    return hub;
  }

  async list(q: HubQuery) {
    const where: Prisma.HubWhereInput = {
      ...(q.ownerId ? { ownerId: q.ownerId } : {}),
      ...(q.cityId ? { cityId: q.cityId } : {}),
      ...(q.active !== undefined ? { active: q.active } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.hub.findMany({ where, include: HUB_INCLUDE, orderBy: [{ active: 'desc' }, { code: 'asc' }], ...paging(q) }),
      this.prisma.hub.count({ where }),
    ]);
    return { items, total };
  }

  /** A storefront's own hubs, for mapping its locations. */
  async listForOwner(ownerId: string) {
    const rows = await this.prisma.hub.findMany({ where: { ownerId }, include: { city: { select: { code: true, name: true } } }, orderBy: { code: 'asc' }, take: OWNER_HUB_LIMIT + 1 });
    const answer = { items: rows.slice(0, OWNER_HUB_LIMIT).map(publicHub) };
    return rows.length > OWNER_HUB_LIMIT ? markCut(answer, OWNER_HUB_LIMIT) : answer;
  }

  /** The owner's open hubs that deliver to a place, in the order it should be served from (PRD HUB-3). */
  async lookup(ownerId: string, place: PlaceRef) {
    if (!place.pincode && (place.lat == null || place.lng == null)) {
      throw new DomainError('PLACE_REQUIRED', 'Send a PIN code, or both lat and lng', 400);
    }
    const ranked = await this.servingHubs(ownerId, place);
    return { items: ranked.map((r) => ({ hub: publicHub(r.hub.row), distanceKm: r.distanceKm })) };
  }

  /** The owner's open hubs that deliver to a place, best first. */
  async servingHubs(ownerId: string, place: PlaceRef): Promise<RankedHub<LoadedHub>[]> {
    const hubs = await this.loadOpen({ ownerId });
    return rankHubs(hubs.filter((h) => hubServes(h, h.city, place)), place);
  }

  /**
   * The hub an order names, by the customer's own code (PRD HUB-4). Another customer's hub answers as not found, so a
   * storefront learns nothing about other merchants' codes.
   */
  async forOrder(customerId: string, code: string, vehicleType: string | undefined) {
    const hub = await this.prisma.hub.findUnique({ where: { ownerId_code: { ownerId: customerId, code } }, include: { city: true } });
    if (!hub) throw new DomainError('HUB_NOT_FOUND', `No hub with the code "${code}" for this customer`);
    if (!hub.active) throw new DomainError('HUB_CLOSED', `The hub "${code}" is closed`);
    if (vehicleType !== undefined) HubsService.mustLoad(hub, vehicleType);
    return hub;
  }

  /** Refuses a vehicle type the hub cannot load; a hub with no list takes any. */
  static mustLoad(hub: Pick<Hub, 'code' | 'vehicleTypes'>, vehicleType: string): void {
    if (hub.vehicleTypes.length > 0 && !hub.vehicleTypes.includes(vehicleType)) {
      throw new DomainError('VEHICLE_CANNOT_LOAD', `A ${vehicleType} cannot load at the hub "${hub.code}" (it takes ${hub.vehicleTypes.join(', ')})`);
    }
  }

  /** Whether the hub delivers to a place: same-city orders from a hub must drop inside its area. */
  async serves(hubId: string, place: PlaceRef): Promise<boolean> {
    const [hub] = await this.loadOpen({ id: hubId });
    return !!hub && hubServes(hub, hub.city, place);
  }

  // ---------- helpers ----------

  /** Open hubs with their switched-on zones and their city as served now. */
  private async loadOpen(where: Prisma.HubWhereInput): Promise<LoadedHub[]> {
    const [rows, cities] = await Promise.all([
      this.prisma.hub.findMany({
        where: { ...where, active: true },
        include: { city: { select: { code: true, name: true } }, zones: { select: { id: true, kind: true, geometry: true, pincodes: true, active: true } } },
      }),
      this.cities.served(),
    ]);
    const byId = new Map(cities.map((c) => [c.id, c]));
    return rows.flatMap((row) => {
      const city = byId.get(row.cityId);
      if (!city) return []; // A city switched off serves nothing, and neither do its hubs.
      const zones: ZoneRef[] = row.zones
        .filter((z) => z.active)
        .map((z) => ({ id: z.id, kind: z.kind, geometry: (z.geometry as Geometry | null) ?? null, pincodes: z.pincodes }));
      const { zones: configured, ...hub } = row;
      return [{
        id: row.id, code: row.code, cityId: row.cityId, priority: row.priority, lat: row.lat, lng: row.lng, pincodes: row.pincodes, zones,
        wholeCity: configured.length === 0 && row.pincodes.length === 0, row: hub, city,
      }];
    });
  }

  private async mustBeOwner(ownerId: string) {
    const owner = await this.prisma.party.findUnique({ where: { id: ownerId }, select: { roles: true, erasedAt: true } });
    if (!owner || !owner.roles.includes('CUSTOMER') || owner.erasedAt) {
      throw new DomainError('BAD_OWNER', 'A hub belongs to a customer (the client\'s own store is set up as a customer too)');
    }
  }

  /** The city whose zones hold the hub's point. */
  private async cityOf(place: PlaceRef) {
    const city = cityAt(await this.cities.served(), place);
    if (!city) throw new DomainError('HUB_NOT_IN_SERVICE_AREA', 'The hub is outside every city\'s service zones: check its point, or add the zone first');
    return city;
  }

  /** Checked fields ready to store; undefined where the request left them out. */
  private async checked(dto: HubFields, cityId: string) {
    const fields: Record<string, unknown> = {
      name: dto.name?.trim(), kind: dto.kind, addressLine: dto.addressLine?.trim(), pincode: dto.pincode, lat: dto.lat, lng: dto.lng,
      priority: dto.priority, active: dto.active,
      contactName: dto.contactName === null ? null : dto.contactName?.trim() || undefined,
    };
    if (dto.contactPhone !== undefined) {
      if (dto.contactPhone === null || dto.contactPhone === '') fields.contactPhone = null;
      else {
        const n = normalisePhone(dto.contactPhone);
        if (!n) throw new DomainError('BAD_PHONE', 'The contact phone is not a valid mobile number', 400);
        fields.contactPhone = n;
      }
    }
    if (dto.openingHours !== undefined) {
      const hours = validateOpeningHours(dto.openingHours);
      if (!hours.ok) throw new DomainError('BAD_OPENING_HOURS', hours.message);
      fields.openingHours = hours.hours as unknown as Prisma.InputJsonValue;
    }
    if (dto.holidays) {
      const holidays = normaliseHolidays(dto.holidays);
      if (!holidays.ok) throw new DomainError('BAD_HOLIDAYS', holidays.message);
      fields.holidays = holidays.holidays;
    }
    if (dto.pincodes) {
      const pins = normalisePincodes(dto.pincodes);
      if (!pins.ok) throw new DomainError('BAD_PINCODES', pins.message);
      fields.pincodes = pins.pincodes;
    }
    if (dto.vehicleTypes) {
      const codes = [...new Set(dto.vehicleTypes)];
      const known = await this.prisma.vehicleType.count({ where: { code: { in: codes } } });
      if (known !== codes.length) throw new DomainError('BAD_VEHICLE_TYPE', 'One or more vehicle types are not in the catalogue');
      fields.vehicleTypes = codes;
    }
    let zoneIds: string[] | undefined;
    if (dto.zoneIds) {
      zoneIds = [...new Set(dto.zoneIds)];
      const ok = await this.prisma.zone.count({ where: { id: { in: zoneIds }, cityId, kind: 'SERVICEABLE' } });
      if (ok !== zoneIds.length) throw new DomainError('ZONE_NOT_IN_CITY', 'A hub delivers to serviceable zones of the city it stands in');
    }
    return { fields, zoneIds };
  }

  private duplicate(err: unknown) {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
      ? conflict('DUPLICATE', 'This customer already has a hub with this code')
      : err;
  }
}

// ---------- routes ----------

/** Hubs (PRD HUB-1 to HUB-3). Staff read them; admins and operations change them. */
@Controller('hubs')
export class HubsController {
  constructor(private readonly hubs: HubsService) {}

  @Get()
  list(@Query() q: HubQuery) {
    return this.hubs.list(q);
  }

  /** Declared before :id so "lookup" is never read as an id. */
  @Get('lookup')
  lookup(@Query() q: StaffLookupQuery) {
    const { ownerId, ...place } = q;
    return this.hubs.lookup(ownerId, place);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.hubs.get(id);
  }

  @Post()
  @Roles(Role.ADMIN, Role.OPS)
  create(@Body() dto: CreateHubDto) {
    return this.hubs.create(dto);
  }

  @Patch(':id')
  @Roles(Role.ADMIN, Role.OPS)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHubDto) {
    return this.hubs.update(id, dto);
  }
}

/** A storefront's own hubs and which of them serve an address (PRD HUB-3, STF-1). Scoped to the calling client's customer. */
@Controller('platform/hubs')
@PlatformClient()
export class PlatformHubsController {
  constructor(private readonly hubs: HubsService, private readonly settings: SettingsService) {}

  @Get()
  list(@CurrentClient() client: ApiClientPrincipal) {
    return this.hubs.listForOwner(client.customerId);
  }

  /** Like serviceability, refused while the API channel is off: an order placed on the answer would be refused. */
  @Get('lookup')
  async lookup(@Query() q: PlaceQuery, @CurrentClient() client: ApiClientPrincipal) {
    if (!(await this.settings.get()).channels.apiEnabled) throw new DomainError('CHANNEL_CLOSED', 'Platform API orders are switched off for this install.', 403);
    return this.hubs.lookup(client.customerId, q);
  }
}

