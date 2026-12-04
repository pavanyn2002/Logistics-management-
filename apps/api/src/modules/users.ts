import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles, STAFF_ROLES } from '../common/auth';
import { hashPassword } from '../common/crypto';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { PushService } from './push';

const PARTNER_ROLES: Role[] = [Role.DRIVER, Role.SUPPLIER];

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

const select = { id: true, email: true, phone: true, name: true, role: true, partyId: true, active: true, createdAt: true };

@Controller('users')
@Roles(Role.ADMIN)
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  list() {
    return this.prisma.user.findMany({ select, orderBy: { createdAt: 'asc' }, take: 500 });
  }

  @Post()
  async create(@Body() dto: CreateUserDto) {
    return this.prisma.user.create({
      data: { email: dto.email.trim().toLowerCase(), name: dto.name, role: dto.role, passwordHash: await hashPassword(dto.password) },
      select,
    });
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() me: AuthUser) {
    const target = await this.prisma.user.findUnique({ where: { id }, select: { role: true } });
    if (!target) throw notFound('User');
    // A driver's or supplier's login follows their party: a driver is deactivated by notice (L24), not here.
    if (PARTNER_ROLES.includes(target.role)) {
      throw new DomainError('PARTNER_LOGIN', "Change a driver's or supplier's access through their party: its status, or a deactivation notice for a driver", 422);
    }
    if (id === me.id && (dto.active === false || (dto.role && dto.role !== Role.ADMIN))) {
      throw new DomainError('SELF_LOCKOUT', 'You cannot deactivate or demote your own account');
    }
    const user = await this.prisma.user.update({
      where: { id },
      data: { name: dto.name, role: dto.role, active: dto.active, ...(dto.password ? { passwordHash: await hashPassword(dto.password) } : {}) },
      select,
    });
    if (dto.active === false || dto.password || dto.role) {
      await this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await PushService.forgetDevices(this.prisma, [id]);
    }
    return user;
  }
}
