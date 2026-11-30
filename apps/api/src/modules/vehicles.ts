import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Prisma, RecordStatus, Role } from '@prisma/client';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { PageQuery, normaliseRegNo, paging } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';

class VehicleFields {
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsInt() @Min(500) @Max(100000) gvwKg?: number;
  @IsOptional() @IsInt() @Min(100) @Max(80000) payloadKg?: number;
  @IsOptional() @IsString() @MaxLength(20) fuel?: string;
  @IsOptional() @IsBoolean() hasGps?: boolean;
  @IsOptional() @IsBoolean() gpsAis140?: boolean;
  @IsOptional() @IsBoolean() fastagActive?: boolean;
  @IsOptional() @IsString() @MaxLength(80) currentCity?: string;
}
class CreateVehicleDto extends VehicleFields {
  @Matches(/^[A-Za-z]{2}[ -]?[0-9]{1,2}[ -]?[A-Za-z]{0,3}[ -]?[0-9]{4}$|^[0-9]{2}[ -]?BH[ -]?[0-9]{4}[ -]?[A-Za-z]{1,2}$/, { message: 'regNo is not a valid registration number' })
  regNo: string;
  @IsUUID() ownerId: string;
  @IsString() @MaxLength(40) declare vehicleType: string;
  @IsInt() @Min(500) @Max(100000) declare gvwKg: number;
}
class UpdateVehicleDto extends VehicleFields {}
class VehicleStatusDto {
  @IsEnum(RecordStatus) status: RecordStatus;
}
class VehicleQuery extends PageQuery {
  @IsOptional() @IsEnum(RecordStatus) status?: RecordStatus;
  @IsOptional() @IsString() @MaxLength(40) vehicleType?: string;
  @IsOptional() @IsUUID() ownerId?: string;
  @IsOptional() @IsString() @MaxLength(40) q?: string;
}

@Controller()
export class VehiclesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('vehicle-types')
  @AnyUser()
  types() {
    return this.prisma.vehicleType.findMany({ orderBy: { payloadKg: 'asc' } });
  }

  @Post('vehicles')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  async create(@Body() dto: CreateVehicleDto) {
    const [type, owner] = await Promise.all([
      this.prisma.vehicleType.findUnique({ where: { code: dto.vehicleType } }),
      this.prisma.party.findUnique({ where: { id: dto.ownerId } }),
    ]);
    if (!type) throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${dto.vehicleType}"`);
    if (!owner || !owner.roles.some((r) => r === 'OWNER' || r === 'AGENCY')) throw new DomainError('BAD_OWNER', 'Owner must be an owner or agency');
    const payloadKg = dto.payloadKg ?? type.payloadKg;
    if (payloadKg >= dto.gvwKg) throw new DomainError('BAD_WEIGHTS', 'Payload must be less than gross vehicle weight');
    return this.prisma.vehicle.create({
      data: {
        regNo: normaliseRegNo(dto.regNo), ownerId: dto.ownerId, vehicleType: dto.vehicleType, gvwKg: dto.gvwKg, payloadKg,
        fuel: dto.fuel, hasGps: dto.hasGps ?? false, gpsAis140: dto.gpsAis140 ?? false, fastagActive: dto.fastagActive ?? false, currentCity: dto.currentCity,
      },
    });
  }

  @Get('vehicles')
  async list(@Query() q: VehicleQuery) {
    const where: Prisma.VehicleWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.vehicleType ? { vehicleType: q.vehicleType } : {}),
      ...(q.ownerId ? { ownerId: q.ownerId } : {}),
      ...(q.q ? { regNo: { contains: normaliseRegNo(q.q) } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.vehicle.findMany({ where, include: { owner: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' }, ...paging(q) }),
      this.prisma.vehicle.count({ where }),
    ]);
    return { items, total };
  }

  @Get('vehicles/:id')
  @AnyUser()
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const v = await this.prisma.vehicle.findUnique({
      where: { id },
      include: { owner: { select: { id: true, name: true, phone: true } }, documents: { orderBy: { createdAt: 'desc' } } },
    });
    if (!v) throw notFound('Vehicle');
    if (!isStaff(user) && v.ownerId !== user.partyId) throw forbidden();
    return v;
  }

  @Patch('vehicles/:id')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateVehicleDto) {
    const existing = await this.prisma.vehicle.findUnique({ where: { id } });
    if (!existing) throw notFound('Vehicle');
    if (dto.vehicleType && !(await this.prisma.vehicleType.findUnique({ where: { code: dto.vehicleType } }))) {
      throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${dto.vehicleType}"`);
    }
    if ((dto.payloadKg ?? existing.payloadKg) >= (dto.gvwKg ?? existing.gvwKg)) {
      throw new DomainError('BAD_WEIGHTS', 'Payload must be less than gross vehicle weight');
    }
    return this.prisma.vehicle.update({ where: { id }, data: dto });
  }

  @Post('vehicles/:id/status')
  @Roles(Role.ADMIN, Role.SUPPLY, Role.COMPLIANCE)
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VehicleStatusDto) {
    return this.prisma.vehicle.update({ where: { id }, data: { status: dto.status } });
  }
}
