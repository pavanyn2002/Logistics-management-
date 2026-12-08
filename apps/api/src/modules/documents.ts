import { BadRequestException, Body, Controller, Get, Inject, Param, ParseUUIDPipe, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DocStatus, DocType, Prisma, Role } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { AnyUser, AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { DomainError, conflict, forbidden, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { LOGO_KEY } from './branding';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';

/** Detect the real file type from its first bytes; the browser-supplied type is not trusted. */
export function sniffType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  return null;
}

class UploadQuery {
  @IsOptional() @IsUUID() tripId?: string;
}

/** Expiring documents listed at once. */
const EXPIRING_LIMIT = 500;
const MAX_UPLOAD = 8 * 1024 * 1024;

/** Checks and stores an upload; the type comes from the file's own bytes. */
async function storeUpload(prisma: PrismaService, config: AppConfig, file: Express.Multer.File | undefined, userId: string, tripId?: string) {
  if (!file?.buffer?.length) throw new BadRequestException({ code: 'NO_FILE', message: 'Attach a file in the "file" field' });
  if (file.size > config.maxUploadBytes) throw new DomainError('FILE_TOO_LARGE', 'File is too large', 413);
  const type = sniffType(file.buffer);
  if (!type) throw new DomainError('BAD_FILE_TYPE', 'Only JPEG, PNG, WebP images and PDF files are accepted', 415);
  const now = new Date();
  const relDir = path.join(String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'));
  const id = randomUUID();
  const rel = path.join(relDir, `${id}.${type.ext}`);
  await mkdir(path.join(config.storageDir, relDir), { recursive: true });
  await writeFile(path.join(config.storageDir, rel), file.buffer, { mode: 0o600 });
  return prisma.storedFile.create({
    data: { id, originalName: path.basename(file.originalname).slice(0, 200), mime: type.mime, size: file.size, path: rel, uploadedById: userId, tripId },
    select: { id: true, originalName: true, mime: true, size: true, createdAt: true },
  });
}

/** Streams a stored file with headers that stop the browser guessing its type or caching it. */
export function sendStoredFile(res: Response, file: { id: string; mime: string; path: string }, storageDir: string) {
  res.setHeader('Content-Type', file.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${file.id}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(path.resolve(storageDir, file.path));
}

@Controller('files')
export class FilesController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Post()
  @AnyUser()
  @RateLimit({ name: 'upload', limit: 60, windowSec: 600, by: 'user' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  async upload(@UploadedFile() file: Express.Multer.File | undefined, @Query() q: UploadQuery, @CurrentUser() user: AuthUser) {
    if (q.tripId) await this.assertTripAccess(q.tripId, user);
    return storeUpload(this.prisma, this.config, file, user.id, q.tripId);
  }

  @Get(':id')
  @AnyUser()
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const file = await this.prisma.storedFile.findUnique({ where: { id } });
    if (!file) throw notFound('File');
    if (!isStaff(user) && file.uploadedById !== user.id) {
      if (!file.tripId) throw forbidden();
      await this.assertTripAccess(file.tripId, user);
    }
    sendStoredFile(res, file, this.config.storageDir);
  }

  private async assertTripAccess(tripId: string, user: AuthUser) {
    if (isStaff(user)) return;
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { driverId: true, supplierId: true } });
    if (!trip || (trip.driverId !== user.partyId && trip.supplierId !== user.partyId)) throw forbidden();
  }
}

/**
 * Uploads by customers in the booking app: photos and PDFs for a help ticket or claim (PRD CTL-6, SAF-6). They are
 * attached to nothing until the customer names them on a ticket; customers open them through that ticket.
 */
@Controller('booking/files')
export class BookingFilesController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Post()
  @Roles(Role.CUSTOMER)
  @RateLimit({ name: 'booking-upload', limit: 30, windowSec: 86_400, by: 'user' })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD, files: 1 } }))
  upload(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthUser) {
    return storeUpload(this.prisma, this.config, file, user.id);
  }
}

class CreateDocumentDto {
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsUUID() vehicleId?: string;
  @IsEnum(DocType) type: DocType;
  @IsOptional() @IsString() @MaxLength(60) number?: string;
  @IsOptional() @IsDateString() issuedOn?: string;
  @IsOptional() @IsDateString() expiresOn?: string;
  @IsOptional() @IsObject() meta?: Record<string, unknown>;
  @IsOptional() @IsUUID() fileId?: string;
}
class VerifyDocumentDto {
  @IsBoolean() approve: boolean;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
class ExpiringQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365) days: number = 30;
}

@Controller('documents')
export class DocumentsController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY, Role.COMPLIANCE)
  async create(@Body() dto: CreateDocumentDto) {
    if (!!dto.partyId === !!dto.vehicleId) throw new DomainError('BAD_SUBJECT', 'Give exactly one of partyId or vehicleId', 400);
    if (dto.type === 'AADHAAR' && dto.number && !/^[0-9]{4}$/.test(dto.number)) {
      throw new DomainError('AADHAAR_FULL_NUMBER', 'Store only the last 4 digits of an Aadhaar number', 400);
    }
    if (dto.issuedOn && dto.expiresOn && new Date(dto.expiresOn) < new Date(dto.issuedOn)) {
      throw new DomainError('BAD_DATES', 'Expiry date is before issue date', 400);
    }
    // A vehicle type's photo is served publicly: a document's scan must never be one.
    if (dto.fileId && (await this.prisma.vehicleType.count({ where: { photoFileId: dto.fileId } })) > 0) {
      throw conflict('FILE_IN_USE', 'That file is a vehicle catalogue photo; upload the document scan on its own');
    }
    if (dto.fileId && (await this.prisma.setting.count({ where: { key: LOGO_KEY, value: { path: ['fileId'], equals: dto.fileId } } })) > 0) {
      throw conflict('FILE_IN_USE', 'That file is the booking app logo; upload the document scan on its own');
    }
    return this.prisma.document.create({
      data: {
        partyId: dto.partyId, vehicleId: dto.vehicleId, type: dto.type, number: dto.number?.toUpperCase(),
        issuedOn: dto.issuedOn ? new Date(dto.issuedOn) : null, expiresOn: dto.expiresOn ? new Date(dto.expiresOn) : null,
        meta: (dto.meta ?? undefined) as Prisma.InputJsonValue | undefined, fileId: dto.fileId,
      },
    });
  }

  @Post(':id/verify')
  @Roles(Role.ADMIN, Role.SUPPLY, Role.COMPLIANCE)
  async verify(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VerifyDocumentDto, @CurrentUser() user: AuthUser) {
    if (!dto.approve && !dto.reason) throw new DomainError('REASON_REQUIRED', 'Give a reason when rejecting a document', 400);
    return this.prisma.document.update({
      where: { id },
      data: {
        status: dto.approve ? DocStatus.VERIFIED : DocStatus.REJECTED,
        verifiedById: user.id, verifiedAt: new Date(), rejectedReason: dto.approve ? null : dto.reason,
      },
    });
  }

  @Get('expiring')
  async expiring(@Query() q: ExpiringQuery) {
    const until = new Date(Date.now() + q.days * 86_400_000);
    // Soonest first; an answer cut at the limit says so (X-List-Cut).
    const rows = await this.prisma.document.findMany({
      where: { expiresOn: { lte: until }, status: { not: 'REJECTED' } },
      include: { party: { select: { id: true, name: true, phone: true } }, vehicle: { select: { id: true, regNo: true } } },
      orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
      take: EXPIRING_LIMIT + 1,
    });
    return capList(rows, EXPIRING_LIMIT);
  }
}
