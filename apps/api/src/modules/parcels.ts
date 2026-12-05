import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Role, TripStatus } from '@prisma/client';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { lockOrder } from '../common/order-lock';
import { PrismaService } from '../common/prisma.service';
import { MAX_PARCELS, ScanStage, missingAt, normaliseCode, parcelCode, parcelProgress, seqsToAdd } from '../domain/parcels';
import { TripsService } from './trips';

class ScanDto {
  /** The label's code as the scanner read it or the driver typed it. */
  @IsString() @MinLength(3) @MaxLength(80) code: string;
  @IsIn(['LOAD', 'DROP']) stage: ScanStage;
}

/** Where a trip must be for each scan: at the pickup to load, at the drop (or unloaded) to drop. */
const SCAN_AT: Record<ScanStage, TripStatus[]> = { LOAD: ['AT_PICKUP'], DROP: ['AT_DROP', 'UNLOADED'] };

const PARCEL_SELECT = { id: true, seq: true, code: true, loadedAt: true, droppedAt: true } as const;

/**
 * Parcels and their labels (PRD RTS-3): staff make one label per package and print them; the driver scans each parcel
 * onto the vehicle at the pickup and off it at the drop. A parcel of another order is refused; loading or proving a
 * delivery with parcels not scanned needs a note and raises an alert (TripsService).
 */
@Injectable()
export class ParcelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: TripsService,
  ) {}

  /** An order's labels with what a label prints: no phone numbers or prices. */
  async labels(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, orderNo: true, packages: true, dropName: true, dropAddress: true, dropCity: true, dropPincode: true, pickupCity: true, parcels: { select: PARCEL_SELECT, orderBy: { seq: 'asc' } } },
    });
    if (!order) throw notFound('Order');
    const { parcels, ...rest } = order;
    return { order: rest, items: parcels };
  }

  /** One label per package, made once: asking again adds labels only for packages added since. */
  async makeLabels(orderId: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { orderNo: true, packages: true, status: true, parcels: { select: { seq: true } } } });
      if (!order) throw notFound('Order');
      if (order.status === 'CANCELLED') throw new DomainError('ORDER_CANCELLED', 'The order is cancelled', 409);
      // An order without a package count is one parcel.
      const packages = order.packages ?? 1;
      if (packages > MAX_PARCELS) throw new DomainError('TOO_MANY_PARCELS', `Labels are made for at most ${MAX_PARCELS} packages an order; label pallets or cartons instead`, 422);
      const seqs = seqsToAdd(packages, order.parcels.map((p) => p.seq));
      if (seqs.length) await tx.parcel.createMany({ data: seqs.map((seq) => ({ orderId, seq, code: parcelCode(order.orderNo, seq) })), skipDuplicates: true });
    });
    return this.labels(orderId);
  }

  /** A trip's parcels, for its driver and staff. */
  async ofTrip(tripId: string, user: AuthUser) {
    const trip = await this.trips.load(tripId, user);
    return this.progressOf(trip.orderId);
  }

  /**
   * Scans a parcel at loading or the drop. Scanning one twice changes nothing; a parcel of another order, or a code
   * no label has, is refused and named so the driver can put it back.
   */
  async scan(tripId: string, dto: ScanDto, user: AuthUser) {
    const trip = await this.trips.load(tripId, user);
    if (!SCAN_AT[dto.stage].includes(trip.status)) {
      throw new DomainError('NOT_HERE', dto.stage === 'LOAD' ? 'Parcels are scanned on at the pickup' : 'Parcels are scanned off at the drop', 409);
    }
    const code = normaliseCode(dto.code);
    const parcel = await this.prisma.parcel.findUnique({ where: { code }, select: { ...PARCEL_SELECT, orderId: true, order: { select: { orderNo: true, routeId: true } } } });
    if (!parcel) throw new DomainError('WRONG_PARCEL', `No parcel has the label ${code}`, 422);
    if (parcel.orderId !== trip.orderId) {
      // Named only when it is the same driver's: another stop of the same route.
      const sameRoute = trip.routeId && parcel.order.routeId === trip.routeId;
      throw new DomainError('WRONG_PARCEL', sameRoute ? `That parcel is for ${parcel.order.orderNo}, another stop on this route` : 'That parcel is not for this order', 422, sameRoute ? { orderNo: parcel.order.orderNo } : undefined);
    }
    const now = new Date();
    // A guarded write: two scans of one parcel at once record it once.
    const changed = dto.stage === 'LOAD'
      ? await this.prisma.parcel.updateMany({ where: { id: parcel.id, loadedAt: null }, data: { loadedAt: now, loadedById: user.id } })
      : await this.prisma.parcel.updateMany({ where: { id: parcel.id, droppedAt: null }, data: { droppedAt: now, droppedById: user.id } });
    return { code, seq: parcel.seq, stage: dto.stage, already: changed.count === 0, ...(await this.progressOf(trip.orderId, dto.stage)) };
  }

  private async progressOf(orderId: string, stage?: ScanStage) {
    const items = await this.prisma.parcel.findMany({ where: { orderId }, select: PARCEL_SELECT, orderBy: { seq: 'asc' } });
    return {
      items,
      progress: parcelProgress(items),
      ...(stage ? { missing: missingAt(items, stage).map((p) => p.code) } : {}),
    };
  }
}

@Controller()
export class ParcelsController {
  constructor(private readonly parcels: ParcelsService) {}

  /** Staff only (no role opens it to drivers or suppliers). */
  @Get('orders/:id/labels')
  labels(@Param('id', ParseUUIDPipe) id: string) {
    return this.parcels.labels(id);
  }

  @Post('orders/:id/labels')
  @Roles(Role.ADMIN, Role.OPS)
  makeLabels(@Param('id', ParseUUIDPipe) id: string) {
    return this.parcels.makeLabels(id);
  }

  /** A driver or supplier sees their own trips' parcels only (TripsService.load scopes them). */
  @Get('trips/:id/parcels')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  ofTrip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.parcels.ofTrip(id, user);
  }

  @Post('trips/:id/scans')
  @Roles(Role.ADMIN, Role.OPS, Role.DRIVER, Role.SUPPLIER)
  scan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ScanDto, @CurrentUser() user: AuthUser) {
    return this.parcels.scan(id, dto, user);
  }
}
