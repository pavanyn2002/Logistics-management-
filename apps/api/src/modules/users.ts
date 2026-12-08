import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles, STAFF_ROLES } from '../common/auth';
import { hashPassword } from '../common/crypto';
import { DomainError } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { accessSummary, touchesApproverAccess } from '../domain/approvals';
import { ApprovalsService, answer } from './approvals';
import { SettingsService } from './settings';
import { USER_SELECT, createUser, editableUser, updateUser } from './user-access';

/** Logins listed at once. */
const USER_LIST_LIMIT = 500;

class CreateUserDto {
  @IsEmail() @MaxLength(200) email: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsIn(STAFF_ROLES) role: Role;
  @IsString() @MinLength(12) @MaxLength(200) password: string;
}
class UpdateUserDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @IsIn(STAFF_ROLES) role?: Role;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsString() @MinLength(12) @MaxLength(200) password?: string;
}

/**
 * Staff accounts. Making an approver, changing a role into or out of an approver role, or deactivating, reactivating
 * or resetting the password of an approver waits for another approver while approvals are on (task L45): else one
 * admin could make or take over a second approver account and approve their own change.
 */
@Controller('users')
@Roles(Role.ADMIN)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly approvals: ApprovalsService,
  ) {}

  @Get()
  async list() {
    // Oldest first; an answer cut at the limit says so (X-List-Cut).
    return capList(await this.prisma.user.findMany({ select: USER_SELECT, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: USER_LIST_LIMIT + 1 }), USER_LIST_LIMIT);
  }

  @Post()
  async create(@Body() dto: CreateUserDto, @CurrentUser() me: AuthUser) {
    const user = { email: dto.email.trim().toLowerCase(), name: dto.name, role: dto.role };
    const hash = await hashPassword(dto.password);
    const { approvals } = await this.settings.get();
    if (!touchesApproverAccess(approvals.approverRoles, null, dto)) return this.prisma.$transaction((tx) => createUser(tx, user, hash));
    const summary = accessSummary(user.name, null, user);
    return answer(await this.approvals.submit({ kind: 'USER_ACCESS', targetId: null, summary, payload: { op: 'create', ...user }, secretEnc: hash }, me));
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() me: AuthUser) {
    const target = await editableUser(this.prisma, id);
    if (id === me.id && (dto.active === false || (dto.role && dto.role !== Role.ADMIN))) {
      throw new DomainError('SELF_LOCKOUT', 'You cannot deactivate or demote your own account');
    }
    const edit = { name: dto.name, role: dto.role, active: dto.active };
    const hash = dto.password ? await hashPassword(dto.password) : null;
    const { approvals } = await this.settings.get();
    if (!touchesApproverAccess(approvals.approverRoles, target, dto)) return this.prisma.$transaction((tx) => updateUser(tx, id, edit, hash));
    const payload = JSON.parse(JSON.stringify({ op: 'update', ...edit })) as Prisma.InputJsonObject;
    const summary = accessSummary(target.name, target, dto);
    return answer(await this.approvals.submit({ kind: 'USER_ACCESS', targetId: id, summary, payload, secretEnc: hash }, me));
  }
}
