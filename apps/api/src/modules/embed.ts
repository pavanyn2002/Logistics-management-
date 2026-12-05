import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { ApiClientPrincipal, Public, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { EMBED_KEY, MAX_EMBED_ORIGINS, newEmbedKey, normaliseOrigin, originAllowed } from '../domain/embed';
import { SLOT_PICKER_JS } from '../embed/slot-picker';
import { PlaceQuery } from './cities';
import { HUB_CODE, HUB_CODE_MESSAGE } from './hubs';
import { SettingsService } from './settings';
import { SLOT_ID, SLOT_ID_MESSAGE, SlotsService } from './slots';

const KEY_MESSAGE = 'key is the picker key from the store page (pk_…)';

class EmbedKeyQuery {
  @Matches(EMBED_KEY, { message: KEY_MESSAGE }) key: string;
}

class EmbedSlotsQuery extends PlaceQuery {
  @Matches(EMBED_KEY, { message: KEY_MESSAGE }) key: string;
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) hubCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(14) days?: number;
}

class EmbedHoldDto {
  @Matches(EMBED_KEY, { message: KEY_MESSAGE }) key: string;
  @Matches(SLOT_ID, { message: SLOT_ID_MESSAGE }) slotId: string;
}

class EmbedSettingsDto {
  @IsArray() @ArrayMaxSize(MAX_EMBED_ORIGINS) @IsString({ each: true }) @MaxLength(200, { each: true }) origins: string[];
}

/**
 * The checkout slot picker's calls (PRD STF-3; task L34). The publishable key names the store; the browser's Origin must
 * be one the merchant listed. It can list slots and hold or let go a place, nothing else: the order is placed by the
 * store's server with its secret key, naming the hold, as before.
 */
@Injectable()
export class EmbedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slots: SlotsService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /** The store a key belongs to, if this page may use it. */
  async client(key: string, origin: string | undefined): Promise<ApiClientPrincipal> {
    if (!(await this.settings.get()).channels.apiEnabled) throw new DomainError('CHANNEL_CLOSED', 'Store orders are switched off for this install.', 403);
    const c = await this.prisma.apiClient.findUnique({ where: { embedKey: key }, select: { id: true, customerId: true, active: true, embedOrigins: true } });
    if (!c || !c.active) throw notFound('Picker key');
    if (!originAllowed(origin, c.embedOrigins)) throw new DomainError('ORIGIN_NOT_ALLOWED', 'This site is not allowed to use this picker key: add its address in the API client settings', 403);
    return { clientId: c.id, customerId: c.customerId, keyId: 'embed' };
  }

  async available(q: EmbedSlotsQuery, origin: string | undefined) {
    const client = await this.client(q.key, origin);
    const found = await this.slots.available(client.customerId, { hubCode: q.hubCode, place: { pincode: q.pincode, lat: q.lat, lng: q.lng }, days: q.days });
    // A shopper sees the hub's code and name only: not its address, hours or capacity.
    return { hub: found.hub ? { code: found.hub.code, name: found.hub.name } : null, slots: found.slots };
  }

  async hold(dto: EmbedHoldDto, origin: string | undefined) {
    return this.slots.hold(await this.client(dto.key, origin), dto.slotId, { viaPicker: true });
  }

  async release(id: string, key: string, origin: string | undefined) {
    return this.slots.release(await this.client(key, origin), id);
  }

  // ---- staff ----

  async settingsOf(clientId: string) {
    const c = await this.prisma.apiClient.findUnique({ where: { id: clientId }, select: EMBED_SELECT });
    if (!c) throw notFound('API client');
    return c;
  }

  async update(clientId: string, dto: EmbedSettingsDto) {
    await this.settingsOf(clientId);
    const origins: string[] = [];
    for (const raw of dto.origins) {
      const r = normaliseOrigin(raw, this.config.env === 'production');
      if ('error' in r) throw new DomainError('BAD_ORIGIN', r.error, 400);
      if (!origins.includes(r.origin)) origins.push(r.origin);
    }
    return this.prisma.apiClient.update({ where: { id: clientId }, data: { embedOrigins: origins }, select: EMBED_SELECT });
  }

  /** Issues the key, or replaces it: pages still using the old one stop showing slots at once. */
  async rotateKey(clientId: string) {
    await this.settingsOf(clientId);
    return this.prisma.apiClient.update({ where: { id: clientId }, data: { embedKey: newEmbedKey() }, select: EMBED_SELECT });
  }
}

const EMBED_SELECT = { id: true, embedKey: true, embedOrigins: true } as const;

/** What the store's pages call. Public: the key and the page's Origin decide. */
@Controller('embed')
@Public()
export class EmbedController {
  constructor(private readonly embed: EmbedService) {}

  @Get('slot-picker.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  // Loaded by <script> from the store's own site.
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  script() {
    return SLOT_PICKER_JS;
  }

  @Get('slots')
  @RateLimit({ name: 'embed-slots', limit: 120, windowSec: 60 })
  slots(@Query() q: EmbedSlotsQuery, @Headers('origin') origin?: string) {
    return this.embed.available(q, origin);
  }

  /** Each hold takes a place for a while, so a page cannot take many. */
  @Post('holds')
  @RateLimit({ name: 'embed-hold', limit: 20, windowSec: 600 })
  hold(@Body() dto: EmbedHoldDto, @Headers('origin') origin?: string) {
    return this.embed.hold(dto, origin);
  }

  @Delete('holds/:id')
  @RateLimit({ name: 'embed-release', limit: 60, windowSec: 600 })
  release(@Param('id', ParseUUIDPipe) id: string, @Query() q: EmbedKeyQuery, @Headers('origin') origin?: string) {
    return this.embed.release(id, q.key, origin);
  }
}

/** Admins issue the picker key and list the sites allowed to use it. */
@Controller('api-clients/:id/embed')
@Roles(Role.ADMIN)
export class EmbedSettingsController {
  constructor(private readonly embed: EmbedService) {}

  @Get()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.embed.settingsOf(id);
  }

  @Patch()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EmbedSettingsDto) {
    return this.embed.update(id, dto);
  }

  @Post('key')
  @HttpCode(200)
  @RateLimit({ name: 'embed-key', limit: 20, windowSec: 3600, by: 'user' })
  rotate(@Param('id', ParseUUIDPipe) id: string) {
    return this.embed.rotateKey(id);
  }
}
