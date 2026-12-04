import { Body, Controller, Get, Injectable, Param, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsObject } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { AppSettings, DEFAULT_SETTINGS, STRING_LIST_SETTINGS, settingGroupProblem, settingValueProblem } from '../domain/settings';

@Injectable()
export class SettingsService {
  private cache: { at: number; value: AppSettings } | null = null;
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<AppSettings> {
    if (this.cache && Date.now() - this.cache.at < 15_000) return this.cache.value;
    const rows = await this.prisma.setting.findMany();
    const merged = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, Record<string, unknown>>;
    for (const row of rows) {
      if (row.key in merged && row.value && typeof row.value === 'object') {
        merged[row.key] = { ...merged[row.key], ...(row.value as Record<string, unknown>) };
      }
    }
    const value = merged as unknown as AppSettings;
    this.cache = { at: Date.now(), value };
    return value;
  }

  async set(key: string, value: Record<string, unknown>, userId: string): Promise<AppSettings> {
    if (!(key in DEFAULT_SETTINGS)) throw new DomainError('UNKNOWN_SETTING', `Unknown settings group "${key}"`);
    const defaults = DEFAULT_SETTINGS[key as keyof AppSettings] as Record<string, unknown>;
    for (const [k, v] of Object.entries(value)) {
      if (!(k in defaults)) throw new DomainError('UNKNOWN_SETTING', `Unknown setting "${key}.${k}"`);
      const expected = defaults[k];
      const okType = Array.isArray(expected)
        ? Array.isArray(v) && (STRING_LIST_SETTINGS.has(`${key}.${k}`) ? v.every((x) => typeof x === 'string') : v.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0))
        : typeof v === typeof expected && (typeof v !== 'number' || (Number.isInteger(v) && v >= 0));
      // Every number setting is a whole count: paise, basis points, days, minutes, metres.
      if (!okType) throw new DomainError('BAD_SETTING', `Setting "${key}.${k}" has the wrong type, a fraction or a negative value`);
      const problem = settingValueProblem(key, k, v);
      if (problem) throw new DomainError('BAD_SETTING', `Setting "${key}.${k}" ${problem}`);
    }
    // Merge with what is already stored, so saving one field never resets the others in its group.
    const existing = await this.prisma.setting.findUnique({ where: { key } });
    const stored = existing?.value && typeof existing.value === 'object' ? (existing.value as Record<string, unknown>) : {};
    const merged = { ...stored, ...value } as object;
    const groupProblem = settingGroupProblem(key, { ...defaults, ...merged });
    if (groupProblem) throw new DomainError('BAD_SETTING', `Settings "${key}": ${groupProblem}`);
    await this.prisma.setting.upsert({
      where: { key },
      create: { key, value: merged, updatedById: userId },
      update: { value: merged, updatedById: userId },
    });
    this.cache = null;
    return this.get();
  }

  clearCache() {
    this.cache = null;
  }
}

class SettingDto {
  @IsObject() value: Record<string, unknown>;
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Put(':key')
  @Roles(Role.ADMIN)
  set(@Param('key') key: string, @Body() dto: SettingDto, @CurrentUser() user: AuthUser) {
    return this.settings.set(key, dto.value, user.id);
  }
}
