import { Body, Controller, Get, Inject, Put, Res } from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsUUID, ValidateIf } from 'class-validator';
import * as path from 'node:path';
import type { Response } from 'express';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { DomainError, conflict, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { SettingsService } from './settings';

/** The logo lives in its own row, outside the settings groups, so only the checked endpoint below can set it. */
export const LOGO_KEY = 'brandingLogo';

class LogoDto {
  /** An image an admin uploaded on its own (POST /files); null removes the logo. */
  @ValidateIf((_o, v) => v !== null) @IsUUID() fileId: string | null;
}

/**
 * Per-install branding for the customer booking app (PRD BKG-7, task L10): the name, colour and logo customers see,
 * with the customer-care contact. The terms and privacy notice are the consent texts (`BOOKING_TERMS`).
 */
@Controller()
export class BrandingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async logoFileId(): Promise<string | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: LOGO_KEY } });
    const value = row?.value as { fileId?: unknown } | null | undefined;
    return typeof value?.fileId === 'string' ? value.fileId : null;
  }

  /** What the booking app shows before anyone signs in. Nothing here is personal. */
  @Public()
  @Get('public/branding')
  @RateLimit({ name: 'public-branding', limit: 120, windowSec: 60 })
  async branding() {
    const [s, logo] = await Promise.all([this.settings.get(), this.logoFileId()]);
    return {
      name: s.branding.appName.trim() || s.company.name,
      primaryColor: s.branding.primaryColor,
      logoPath: logo ? '/public/branding/logo' : null,
      carePhone: s.company.carePhone,
      careEmail: s.company.careEmail,
      bookingEnabled: s.channels.bookingEnabled,
    };
  }

  @Public()
  @Get('public/branding/logo')
  @RateLimit({ name: 'public-branding-logo', limit: 600, windowSec: 600 })
  async logo(@Res() res: Response) {
    const id = await this.logoFileId();
    const file = id ? await this.prisma.storedFile.findUnique({ where: { id } }) : null;
    if (!file) throw notFound('Logo');
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=300');
    // A logo whose file has gone from the storage answers 404 rather than an unhandled error.
    res.sendFile(path.resolve(this.config.storageDir, file.path), (err) => {
      if (!err || res.headersSent) return;
      res.removeHeader('Cache-Control');
      res.removeHeader('Content-Type');
      res.status(404).json({ code: 'NOT_FOUND', message: 'Logo not found' });
    });
  }

  /**
   * Sets the logo. Served publicly, so only an image an admin uploaded on its own: never a file of a trip, a
   * document, a proof of delivery or a ticket (those refuse the logo in turn).
   */
  @Put('branding/logo')
  @Roles(Role.ADMIN)
  async setLogo(@Body() dto: LogoDto, @CurrentUser() user: AuthUser) {
    if (dto.fileId) {
      const file = await this.prisma.storedFile.findUnique({ where: { id: dto.fileId } });
      if (!file) throw new DomainError('BAD_FILE', 'Upload the logo first (POST /files)');
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.mime)) throw new DomainError('BAD_FILE_TYPE', 'The logo must be a PNG, JPEG or WebP image', 415);
      const [uploader, documents, pods, ticketFiles] = await Promise.all([
        this.prisma.user.findUnique({ where: { id: file.uploadedById }, select: { role: true } }),
        this.prisma.document.count({ where: { fileId: file.id } }),
        this.prisma.pod.count({ where: { fileIds: { has: file.id } } }),
        this.prisma.ticketMessage.count({ where: { fileIds: { has: file.id } } }),
      ]);
      if (file.tripId || documents > 0 || pods > 0 || ticketFiles > 0 || uploader?.role !== Role.ADMIN) {
        throw conflict('FILE_IN_USE', 'Upload the logo on its own, as an admin: that file belongs to a trip, a document or a help ticket, or someone else uploaded it');
      }
    }
    await this.prisma.setting.upsert({ where: { key: LOGO_KEY }, create: { key: LOGO_KEY, value: { fileId: dto.fileId }, updatedById: user.id }, update: { value: { fileId: dto.fileId }, updatedById: user.id } });
    return this.branding();
  }
}
