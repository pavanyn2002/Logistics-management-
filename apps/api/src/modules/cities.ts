import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, Role, ZoneKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsLatitude, IsLongitude, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { Roles } from '../common/auth';
import { DomainError, conflict, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { haversineKm } from '../domain/eway';
import { PINCODE } from '../domain/service-area';
import { CityZones, Geometry, PlaceRef, SameCity, cityServes, normalisePincodes, resolveSameCity, validateGeometry, zoneContains } from '../domain/zones';

const CITY_CODE = /^[a-z][a-z0-9-]{1,39}$/;
const STATE = /^[0-9]{2}$/;
/** A zone whose middle is further than this from its city's centre was most likely drawn with latitude and longitude swapped. */
const MAX_ZONE_DISTANCE_KM = 150;
/** Zones change rarely; replicas see an edit within this time, and the editing replica at once. */
const CACHE_MS = 10_000;

// ---------- DTOs ----------

class CityFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @Matches(STATE, { message: 'stateCode must be the two-digit GST state code' }) stateCode?: string;
  @IsOptional() @IsString() @MaxLength(60) timezone?: string;
  @IsOptional() @IsLatitude() centreLat?: number;
  @IsOptional() @IsLongitude() centreLng?: number;
  @IsOptional() @IsInt() @Min(1) @Max(30) scheduledTransitDays?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}

class CreateCityDto extends CityFields {
  @Matches(CITY_CODE, { message: 'code must be 2–40 lowercase letters, digits or hyphens, starting with a letter (e.g. bengaluru)' }) code: string;
  @IsString() @MinLength(2) @MaxLength(80) declare name: string;
  @Matches(STATE, { message: 'stateCode must be the two-digit GST state code' }) declare stateCode: string;
}

class UpdateCityDto extends CityFields {}

class ZoneFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsEnum(ZoneKind) kind?: ZoneKind;
  /** GeoJSON Polygon or MultiPolygon, [longitude, latitude]. Send null to remove the shape. */
  @IsOptional() @IsObject() geometry?: Record<string, unknown> | null;
  @IsOptional() @IsArray() @ArrayMaxSize(2000) @IsString({ each: true }) pincodes?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
}

class CreateZoneDto extends ZoneFields {
  @IsString() @MinLength(2) @MaxLength(80) declare name: string;
}

class UpdateZoneDto extends ZoneFields {}

export class PlaceQuery {
  @IsOptional() @Matches(PINCODE, { message: 'pincode must be a six-digit PIN code' }) pincode?: string;
  @IsOptional() @Type(() => Number) @IsLatitude() lat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() lng?: number;
}

// ---------- service ----------

/**
 * A zone needs a shape, PIN codes, or both. An excluded zone needs its PIN codes: requests that carry only PIN codes
 * (most platforms, until geocoding) cannot be matched against a shape, and an exclusion must not let them through.
 */
function checkZone(kind: ZoneKind, geometry: unknown, pincodes: readonly string[]) {
  if (!geometry && pincodes.length === 0) throw new DomainError('ZONE_EMPTY', 'A zone needs a shape, PIN codes, or both');
  if (kind === ZoneKind.EXCLUDED && pincodes.length === 0) {
    throw new DomainError('EXCLUDED_ZONE_NEEDS_PINCODES', 'An excluded zone needs its PIN codes too, so requests that send only PIN codes are kept out');
  }
}

/** A city as same-city service needs it: its zones and what quotes and orders take from it. */
export interface ServedCity extends CityZones {
  stateCode: string;
  scheduledTransitDays: number;
}

const CITY_SELECT = {
  id: true, code: true, name: true, stateCode: true, timezone: true, centreLat: true, centreLng: true,
  scheduledTransitDays: true, active: true, createdAt: true, updatedAt: true,
} satisfies Prisma.CitySelect;

@Injectable()
export class CitiesService {
  private cache: { at: number; cities: ServedCity[] } | null = null;
  /** Bumped by every edit, so a load that started before it is not cached. */
  private generation = 0;
  constructor(private readonly prisma: PrismaService) {}

  /** Active cities with their active zones, ordered by code (the tie-break where zones of two cities overlap). */
  async served(): Promise<ServedCity[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.cities;
    const generation = this.generation;
    const rows = await this.prisma.city.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true, stateCode: true, scheduledTransitDays: true, zones: { where: { active: true }, select: { id: true, kind: true, geometry: true, pincodes: true } } },
      orderBy: { code: 'asc' },
    });
    const cities = rows.map((c) => ({
      ...c,
      zones: c.zones.map((z) => ({ ...z, geometry: (z.geometry as Geometry | null) ?? null })),
    }));
    if (generation === this.generation) this.cache = { at: Date.now(), cities };
    return cities;
  }

  /** Whether a same-city trip between two places is served, and in which city. */
  async resolveTrip(pickup: PlaceRef, drop: PlaceRef): Promise<SameCity<ServedCity>> {
    return resolveSameCity(await this.served(), pickup, drop);
  }

  /** Which cities and zones a place falls in: for staff checking a customer's address against the zones. */
  async lookup(place: PlaceQuery) {
    if (!place.pincode && (place.lat == null || place.lng == null)) {
      throw new DomainError('PLACE_REQUIRED', 'Send a PIN code, or both lat and lng', 400);
    }
    const cities = await this.served();
    return {
      items: cities
        .map((c) => ({
          city: { id: c.id, code: c.code, name: c.name },
          served: cityServes(c, place),
          zones: c.zones.filter((z) => zoneContains(z, place)).map((z) => ({ id: z.id, kind: z.kind })),
        }))
        .filter((c) => c.zones.length > 0),
    };
  }

  listCities() {
    return this.prisma.city.findMany({ select: { ...CITY_SELECT, _count: { select: { zones: true } } }, orderBy: { code: 'asc' } });
  }

  async createCity(dto: CreateCityDto) {
    this.checkCentre(dto);
    this.checkTimezone(dto.timezone);
    try {
      const city = await this.prisma.city.create({ data: { ...dto, name: dto.name.trim() }, select: CITY_SELECT });
      this.invalidate();
      return city;
    } catch (err) {
      throw this.duplicate(err, 'A city with this code or name already exists');
    }
  }

  async updateCity(id: string, dto: UpdateCityDto) {
    const city = await this.prisma.city.findUnique({ where: { id } });
    if (!city) throw notFound('City');
    this.checkCentre({ centreLat: dto.centreLat ?? city.centreLat ?? undefined, centreLng: dto.centreLng ?? city.centreLng ?? undefined });
    this.checkTimezone(dto.timezone);
    if (dto.name && dto.name.trim().toLowerCase() !== city.name.toLowerCase()) {
      const name = { equals: city.name, mode: 'insensitive' as const };
      const rates = await this.prisma.laneRate.count({ where: { OR: [{ originCity: name }, { destCity: name }] } });
      if (rates > 0) {
        throw conflict('CITY_IN_USE', `${rates} lane rate(s) use the name "${city.name}". Same-city orders are priced on the city's name: move those rates first.`);
      }
    }
    try {
      const updated = await this.prisma.city.update({ where: { id }, data: { ...dto, name: dto.name?.trim() }, select: CITY_SELECT });
      this.invalidate();
      return updated;
    } catch (err) {
      throw this.duplicate(err, 'A city with this name already exists');
    }
  }

  async listZones(cityId: string) {
    await this.mustFindCity(cityId);
    return this.prisma.zone.findMany({ where: { cityId }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
  }

  async createZone(cityId: string, dto: CreateZoneDto) {
    const city = await this.mustFindCity(cityId);
    const data = this.zoneData(city, dto);
    checkZone(dto.kind ?? ZoneKind.SERVICEABLE, data.geometry ?? null, data.pincodes ?? []);
    try {
      const zone = await this.prisma.zone.create({ data: { ...data, cityId, name: dto.name.trim(), geometry: data.geometry ?? Prisma.DbNull } });
      this.invalidate();
      return zone;
    } catch (err) {
      throw this.duplicate(err, `${city.name} already has a zone with this name`);
    }
  }

  async updateZone(id: string, dto: UpdateZoneDto) {
    const zone = await this.prisma.zone.findUnique({ where: { id }, include: { city: true } });
    if (!zone) throw notFound('Zone');
    const data = this.zoneData(zone.city, dto);
    const geometry = dto.geometry === null ? null : (data.geometry ?? zone.geometry);
    checkZone(dto.kind ?? zone.kind, geometry, data.pincodes ?? zone.pincodes);
    try {
      const updated = await this.prisma.zone.update({
        where: { id },
        data: {
          ...data,
          name: dto.name?.trim(),
          geometry: dto.geometry === null ? Prisma.DbNull : (data.geometry ?? undefined),
        },
      });
      this.invalidate();
      return updated;
    } catch (err) {
      throw this.duplicate(err, `${zone.city.name} already has a zone with this name`);
    }
  }

  /** Checked shape and PIN codes, ready to store; undefined where the request left them out. */
  private zoneData(city: { name: string; centreLat: number | null; centreLng: number | null }, dto: ZoneFields) {
    let geometry: Prisma.InputJsonValue | undefined;
    if (dto.geometry) {
      const checked = validateGeometry(dto.geometry);
      if (!checked.ok) throw new DomainError('BAD_ZONE_SHAPE', checked.message);
      if (city.centreLat != null && city.centreLng != null) {
        const { minLat, maxLat, minLng, maxLng } = checked.bbox;
        const km = haversineKm(city.centreLat, city.centreLng, (minLat + maxLat) / 2, (minLng + maxLng) / 2);
        if (km > MAX_ZONE_DISTANCE_KM) {
          throw new DomainError('ZONE_FAR_FROM_CITY', `The shape is ${Math.round(km)} km from ${city.name}'s centre. Check each point is [longitude, latitude].`);
        }
      }
      geometry = dto.geometry as Prisma.InputJsonValue;
    }
    let pincodes: string[] | undefined;
    if (dto.pincodes) {
      const checked = normalisePincodes(dto.pincodes);
      if (!checked.ok) throw new DomainError('BAD_PINCODES', checked.message);
      pincodes = checked.pincodes;
    }
    return { kind: dto.kind, active: dto.active, geometry, pincodes };
  }

  private invalidate() {
    this.generation += 1;
    this.cache = null;
  }

  private async mustFindCity(id: string) {
    const city = await this.prisma.city.findUnique({ where: { id } });
    if (!city) throw notFound('City');
    return city;
  }

  private checkCentre(c: { centreLat?: number; centreLng?: number }) {
    if ((c.centreLat == null) !== (c.centreLng == null)) throw new DomainError('BAD_CENTRE', 'Send both centreLat and centreLng, or neither', 400);
  }

  private checkTimezone(timezone?: string) {
    if (!timezone) return;
    try {
      new Intl.DateTimeFormat('en-IN', { timeZone: timezone });
    } catch {
      throw new DomainError('BAD_TIMEZONE', `"${timezone}" is not a time zone (use an IANA name such as Asia/Kolkata)`, 400);
    }
  }

  private duplicate(err: unknown, message: string) {
    return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' ? conflict('DUPLICATE', message) : err;
  }
}

// ---------- routes ----------

/** Cities and zones (PRD SVC-2). Staff read them; only an admin changes them. */
@Controller()
export class CitiesController {
  constructor(private readonly cities: CitiesService) {}

  @Get('cities')
  list() {
    return this.cities.listCities();
  }

  @Post('cities')
  @Roles(Role.ADMIN)
  create(@Body() dto: CreateCityDto) {
    return this.cities.createCity(dto);
  }

  @Patch('cities/:id')
  @Roles(Role.ADMIN)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCityDto) {
    return this.cities.updateCity(id, dto);
  }

  @Get('cities/:id/zones')
  zones(@Param('id', ParseUUIDPipe) id: string) {
    return this.cities.listZones(id);
  }

  @Post('cities/:id/zones')
  @Roles(Role.ADMIN)
  createZone(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateZoneDto) {
    return this.cities.createZone(id, dto);
  }

  @Patch('zones/:id')
  @Roles(Role.ADMIN)
  updateZone(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateZoneDto) {
    return this.cities.updateZone(id, dto);
  }

  @Get('zones/lookup')
  lookup(@Query() q: PlaceQuery) {
    return this.cities.lookup(q);
  }
}
