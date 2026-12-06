import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { IsObject } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { changedSettingFields } from '../domain/settings';
import { ApprovalsService, answer } from './approvals';
import { SettingsService } from './settings';

/** The settings endpoints; kept apart from SettingsService, which ApprovalsService uses (task L45). */

class SettingDto {
  @IsObject() value: Record<string, unknown>;
}

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Get()
  get() {
    return this.settings.get();
  }

  @Put(':key')
  @Roles(Role.ADMIN)
  async set(@Param('key') key: string, @Body() dto: SettingDto, @CurrentUser() user: AuthUser) {
    // The groups the approvals settings name (and those settings themselves) wait for a second admin (task L45). Only
    // the fields that change are kept, so approving later never puts back one someone else changed meanwhile.
    const current = await this.settings.current(key);
    const value = current ? changedSettingFields(current, dto.value) : dto.value;
    if (!Object.keys(value).length) return this.settings.get();
    const out = await this.approvals.submit({ kind: 'SETTING', targetId: key, summary: `Change settings "${key}": ${JSON.stringify(value).slice(0, 400)}`, payload: { value: value as Prisma.InputJsonObject } }, user);
    return 'pending' in out ? answer(out) : this.settings.get();
  }
}
