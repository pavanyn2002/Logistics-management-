import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { MessageChannel, MessageStatus, Role } from '@prisma/client';
import { IsBoolean, IsEnum, IsIn, IsObject, IsOptional, IsString, Length, Matches } from 'class-validator';
import type { Request } from 'express';
import { Public, Roles } from '../common/auth';
import { encryptField } from '../common/crypto';
import { PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, conflict, notFound } from '../common/errors';
import { maskCredentials, maskPhone } from '../common/mask';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import { MESSAGE_KINDS } from '../messaging/templates';
import { MESSAGING_PROVIDERS, Notifier } from './notify';

class ConfigureProviderDto {
  @IsOptional() @IsString() @Length(2, 100) name?: string;
  @IsBoolean() enabled: boolean;
  @IsObject() config: Record<string, unknown>;
  /** The secret the provider signs delivery reports with; left out, the stored one is kept. */
  @IsOptional() @IsString() @Length(16, 200) webhookSecret?: string;
}

class MessageQuery extends PageQuery {
  @IsOptional() @IsEnum(MessageStatus) status?: MessageStatus;
  @IsOptional() @IsEnum(MessageChannel) channel?: MessageChannel;
  @IsOptional() @IsIn(MESSAGE_KINDS) kind?: string;
  @IsOptional() @IsString() @Length(10, 16) phone?: string;
  @IsOptional() @Matches(/^[A-Z_]{2,30}$/) relatedType?: string;
  @IsOptional() @IsString() @Length(1, 64) relatedId?: string;
}

/** Messaging provider accounts and the message log (PRD CTL-3; task L15). */
@Injectable()
export class MessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: Notifier,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async providers() {
    const accounts = await this.prisma.messagingAccount.findMany();
    return MESSAGING_PROVIDERS.filter((a) => !(a.testOnly && this.config.env === 'production')).map((a) => {
      const acc = accounts.find((x) => x.code === a.code);
      return {
        code: a.code, adapterName: a.name, channels: a.channels, configured: !!acc,
        ...(acc ? { name: acc.name, enabled: acc.enabled, config: maskCredentials(this.notifier.configOf(acc)), hasWebhookSecret: !!acc.webhookSecretEnc, updatedAt: acc.updatedAt } : {}),
      };
    });
  }

  /** Sets up a provider. Switching one on switches the others off: an install sends through one provider. */
  async configure(code: string, dto: ConfigureProviderDto) {
    const adapter = this.notifier.adapter(code);
    const checked = adapter.checkConfig(dto.config);
    if (typeof checked === 'string') throw new DomainError('BAD_PROVIDER_CONFIG', checked, 400);
    const configEnc = encryptField(JSON.stringify(checked), this.config.dataKey);
    const webhookSecretEnc = dto.webhookSecret ? encryptField(dto.webhookSecret, this.config.dataKey) : undefined;
    const name = dto.name ?? adapter.name;
    await this.prisma.$transaction(async (tx) => {
      if (dto.enabled) await tx.messagingAccount.updateMany({ where: { code: { not: code }, enabled: true }, data: { enabled: false } });
      await tx.messagingAccount.upsert({
        where: { code },
        create: { code, name, enabled: dto.enabled, configEnc, webhookSecretEnc: webhookSecretEnc ?? null },
        update: { name, enabled: dto.enabled, configEnc, ...(webhookSecretEnc ? { webhookSecretEnc } : {}) },
      });
    });
    return (await this.providers()).find((p) => p.code === code);
  }

  async list(q: MessageQuery) {
    const phone = q.phone ? normalisePhone(q.phone) : undefined;
    if (q.phone && !phone) throw new DomainError('BAD_PHONE', 'Enter a 10-digit mobile number', 400);
    const where = { status: q.status, channel: q.channel, kind: q.kind, toPhone: phone, relatedType: q.relatedType, relatedId: q.relatedId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.message.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.message.count({ where }),
    ]);
    return { items: items.map((m) => this.view(m)), total, page: q.page, pageSize: q.pageSize };
  }

  /** Staff see who, what kind and what happened, never the parameters (they can hold one-time codes). */
  private view(m: Awaited<ReturnType<PrismaService['message']['findUniqueOrThrow']>>) {
    return {
      id: m.id, kind: m.kind, channel: m.channel, language: m.language, to: maskPhone(m.toPhone), userId: m.userId, status: m.status, attempts: m.attempts,
      nextAttemptAt: m.nextAttemptAt, lastError: m.lastError, providerCode: m.providerCode, fallbackOfId: m.fallbackOfId,
      relatedType: m.relatedType, relatedId: m.relatedId, createdAt: m.createdAt, sentAt: m.sentAt, deliveredAt: m.deliveredAt,
    };
  }

  /** Sends a failed message again now (after fixing the provider's settings, say). One-time codes are not resent. */
  async retry(id: string) {
    const m = await this.prisma.message.findUnique({ where: { id } });
    if (!m) throw notFound('Message');
    if (m.channel === 'PUSH') throw conflict('PUSH_NOT_RETRIED', 'Push notifications are not sent again');
    if (m.expiresAt) throw conflict('CODE_NOT_RESENT', 'A one-time code is not sent again; the person asks for a new one');
    if (!normalisePhone(m.toPhone ?? '')) throw conflict('BAD_NUMBER', 'This is not a mobile number');
    const fallback = await this.prisma.message.findUnique({ where: { fallbackOfId: id }, select: { id: true } });
    if (fallback) throw conflict('FELL_BACK', `This message was already sent again by SMS (message ${fallback.id}); retry that one if it failed`);
    const { count } = await this.prisma.message.updateMany({ where: { id, status: 'FAILED' }, data: { status: 'QUEUED', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    if (!count) throw conflict('NOT_FAILED', 'Only a failed message can be sent again');
    await this.notifier.deliver(id);
    return this.view(await this.prisma.message.findUniqueOrThrow({ where: { id } }));
  }
}

@Controller()
export class MessagingController {
  constructor(private readonly messaging: MessagingService, private readonly notifier: Notifier) {}

  @Get('messaging/providers')
  @Roles(Role.ADMIN, Role.OPS)
  providers() {
    return this.messaging.providers();
  }

  @Put('messaging/providers/:code')
  @Roles(Role.ADMIN)
  configure(@Param('code') code: string, @Body() dto: ConfigureProviderDto) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw notFound('Messaging provider');
    return this.messaging.configure(code, dto);
  }

  @Get('messages')
  @Roles(Role.ADMIN, Role.OPS)
  list(@Query() q: MessageQuery) {
    return this.messaging.list(q);
  }

  @Post('messages/:id/retry')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  @RateLimit({ name: 'message-retry', limit: 60, windowSec: 60, by: 'user' })
  retry(@Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.retry(id);
  }

  /** Delivery reports from the provider, signed with the account's callback secret. */
  @Post('messaging/:code/webhook')
  @HttpCode(200)
  @Public()
  @RateLimit({ name: 'messaging-webhook', limit: 600, windowSec: 60 })
  webhook(@Param('code') code: string, @Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown) {
    if (!/^[a-z0-9-]{2,30}$/.test(code)) throw new DomainError('BAD_SIGNATURE', 'The callback signature does not match', 401);
    return this.notifier.receipts(code, req.rawBody, req.headers, body);
  }
}
