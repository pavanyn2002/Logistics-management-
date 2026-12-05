import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { Prisma, Role, ServiceType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import * as path from 'node:path';
import type { Response } from 'express';
import { AnyUser, Public, Roles } from '../common/auth';
import { OptionalOnUpdate } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';

const TYPE_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

class VehicleTypeFields {
  @OptionalOnUpdate() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @OptionalOnUpdate() @IsInt() @Min(1) @Max(80000) payloadKg?: number;
  /** null clears a size that was set (IsOptional lets null through). */
  @IsOptional() @IsInt() @Min(100) @Max(25000) bodyLengthMm?: number | null;
  @IsOptional() @IsInt() @Min(100) @Max(5000) bodyWidthMm?: number | null;
  @IsOptional() @IsInt() @Min(100) @Max(5000) bodyHeightMm?: number | null;
  /** Gross vehicle weight, laden, for city entry rules by weight (PRD CTY-1); null clears it. */
  @IsOptional() @IsInt() @Min(100) @Max(60000) gvwKg?: number | null;
  @OptionalOnUpdate() @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsEnum(ServiceType, { each: true }) serviceTypes?: ServiceType[];
  @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?: number;
}

class CreateVehicleTypeDto extends VehicleTypeFields {
  static readonly creating = true;
  @Matches(TYPE_CODE, { message: 'code must be 2–40 capital letters, digits or underscores, starting with a letter (e.g. EV_THREE_WHEELER)' }) code: string;
  declare name: string;
  declare payloadKg: number;
  declare serviceTypes: ServiceType[];
}

class UpdateVehicleTypeDto extends VehicleTypeFields {
  @IsOptional() @IsBoolean() active?: boolean;
  /** An uploaded image (POST /files); null removes the photo. */
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsUUID() photoFileId?: string | null;
}

class VehicleTypeQuery {
  @IsOptional() @IsEnum(ServiceType) serviceType?: ServiceType;
  /** "true" for the types that take new orders only. */
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() active?: boolean;
}

/** The vehicle catalogue (PRD SVC-3). Every signed-in user reads it; only an admin changes it. */
@Controller('vehicle-types')
export class VehicleTypesController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @AnyUser()
  list(@Query() q: VehicleTypeQuery) {
    return this.prisma.vehicleType.findMany({
      where: { ...(q.serviceType ? { serviceTypes: { has: q.serviceType } } : {}), ...(q.active ? { active: true } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { payloadKg: 'asc' }, { code: 'asc' }],
    });
  }

  @Post()
  @Roles(Role.ADMIN)
  async create(@Body() dto: CreateVehicleTypeDto) {
    try {
      // Without an order, after the seeded catalogue (as the migration places types an operator added).
      return await this.prisma.vehicleType.create({ data: { ...dto, name: dto.name.trim(), sortOrder: dto.sortOrder ?? 1000 } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict('DUPLICATE', `Vehicle type ${dto.code} already exists`);
      throw err;
    }
  }

  @Patch(':code')
  @Roles(Role.ADMIN)
  async update(@Param('code') code: string, @Body() dto: UpdateVehicleTypeDto) {
    if (!(await this.prisma.vehicleType.findUnique({ where: { code } }))) throw notFound('Vehicle type');
    if (dto.photoFileId) {
      const file = await this.prisma.storedFile.findUnique({ where: { id: dto.photoFileId } });
      if (!file) throw new DomainError('BAD_FILE', 'Upload the photo first (POST /files)');
      if (!file.mime.startsWith('image/')) throw new DomainError('BAD_FILE_TYPE', 'A vehicle photo must be an image', 415);
      // The photo is served publicly: only an image an admin uploaded for it, never a file that belongs to a trip,
      // a document or a proof of delivery (documents refuse a catalogue photo in turn).
      const [uploader, documents, pods, ticketFiles] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: file.uploadedById }, select: { role: true } }),
        this.prisma.document.count({ where: { fileId: file.id } }),
        this.prisma.pod.count({ where: { fileIds: { has: file.id } } }),
        this.prisma.ticketMessage.count({ where: { fileIds: { has: file.id } } }),
      ]);
      if (file.tripId || documents > 0 || pods > 0 || ticketFiles > 0 || uploader?.role !== Role.ADMIN) {
        throw conflict('FILE_IN_USE', 'Upload the photo on its own, as an admin: that file belongs to a trip, a document or a help ticket, or someone else uploaded it');
      }
    }
    return this.prisma.vehicleType.update({ where: { code }, data: { ...dto, name: dto.name?.trim() } });
  }

  /** Public, for the customer booking app: catalogue photos carry nothing personal. */
  @Get(':code/photo')
  @Public()
  // Generous: a booking page shows a dozen photos, browsers cache them for an hour, and mobile networks share addresses.
  @RateLimit({ name: 'vehicle-photo-ip', limit: 1200, windowSec: 600 })
  async photo(@Param('code') code: string, @Res() res: Response) {
    const type = TYPE_CODE.test(code) ? await this.prisma.vehicleType.findUnique({ where: { code }, select: { photoFileId: true } }) : null;
    const file = type?.photoFileId ? await this.prisma.storedFile.findUnique({ where: { id: type.photoFileId } }) : null;
    if (!file) throw notFound('Photo');
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.resolve(this.config.storageDir, file.path));
  }
}
