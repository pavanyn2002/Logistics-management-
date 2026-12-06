import { Body, Controller, Delete, Get, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { OrderStatus, Prisma, Role, SlotBookingStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { ApiClientPrincipal, AuthUser, CurrentClient, CurrentUser, PlatformClient, Roles } from '../common/auth';
import { OmitOrSet } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { localMinuteOfDay } from '../domain/fares';
import { WEEKDAYS } from '../domain/hubs';
import {
  MAX_CUTOFF_MINUTES, MAX_SLOT_CAPACITY, MAX_SLOT_FEE_PAISE, Slot, paidSlotFee, SlotTemplateRule, localDate, parseSlotId, slotIdOf, slotOn, slotState, slotsBetween, strandedReason, timeOf,
  validateSlotTemplate,
} from '../domain/slots';
import { PlaceRef } from '../domain/zones';
import { PlaceQuery } from './cities';
import { HUB_CODE, HUB_CODE_MESSAGE, HubsService, publicHub } from './hubs';
import { SettingsService } from './settings';
import { recordOrderEvent } from './webhooks';

type Tx = Prisma.TransactionClient;

// ---------- DTOs ----------

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;
/** A date alone would be read as midnight UTC (05:30 in India): an instant needs its time. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DATE_TIME_MESSAGE = 'an ISO 8601 date and time, such as 2026-12-10T00:00:00+05:30';
/** Advisory lock namespaces (the two-key form, so slot locks never collide with other locks). */
const LOCK_SLOT = 7101;
const LOCK_ORDER_SLOT = 7102;
export const SLOT_ID = /^[0-9a-fA-F-]{36}@\d{4}-\d{2}-\d{2}$/;
export const SLOT_ID_MESSAGE = 'slotId is a slot as listed by the slots endpoint: <template id>@<YYYY-MM-DD>';

class CreateSlotTemplateDto {
  @IsIn(WEEKDAYS) weekday: string;
  @Matches(TIME, { message: 'from is a time as HH:MM' }) from: string;
  @Matches(TIME, { message: 'to is a time as HH:MM (24:00 for midnight)' }) to: string;
  @IsInt() @Min(1) @Max(MAX_SLOT_CAPACITY) capacity: number;
  @IsInt() @Min(0) @Max(MAX_CUTOFF_MINUTES) cutoffMinutes: number;
  /** The delivery fee a place in the slot adds to the order's fare (PRD SLT-5); 0 or left out is free. */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_SLOT_FEE_PAISE) feePaise?: number;
  /** From when it applies; now when left out. */
  @IsOptional() @IsDateString() @Matches(DATE_TIME, { message: `validFrom is ${DATE_TIME_MESSAGE}` }) validFrom?: string;
  @IsOptional() @IsDateString() @Matches(DATE_TIME, { message: `validTo is ${DATE_TIME_MESSAGE}` }) validTo?: string;
}

/**
 * The window and weekday never change: end the template and add another. Capacity and cut-off apply to every slot not
 * yet past; a new fee applies to orders booked from then on (a booked order keeps the fee it was priced with).
 */
class UpdateSlotTemplateDto {
  @OmitOrSet() @IsInt() @Min(1) @Max(MAX_SLOT_CAPACITY) capacity?: number;
  @OmitOrSet() @IsInt() @Min(0) @Max(MAX_CUTOFF_MINUTES) cutoffMinutes?: number;
  @OmitOrSet() @IsInt() @Min(0) @Max(MAX_SLOT_FEE_PAISE) feePaise?: number;
  /** Ends the template from this instant; null takes the end away. */
  @IsOptional() @IsDateString() @Matches(DATE_TIME, { message: `validTo is ${DATE_TIME_MESSAGE}` }) validTo?: string | null;
}

class SlotDaysQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(60) days?: number;
}

class PlatformSlotsQuery extends PlaceQuery {
  /** The hub to deliver from; left out, the best hub for the address that has a slot free (PRD HUB-3). */
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) hubCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(60) days?: number;
}

class HoldDto {
  @Matches(SLOT_ID, { message: SLOT_ID_MESSAGE }) slotId: string;
}

export class MoveSlotDto {
  @Matches(SLOT_ID, { message: SLOT_ID_MESSAGE }) slotId: string;
  /** A hold on the new slot, when the storefront held it during the change. */
  @IsOptional() @IsUUID() slotHoldId?: string;
}

// ---------- views ----------

/** A booked slot as orders show it. */
export function bookedSlotView(b: { templateId: string; date: string; startsAt: Date; endsAt: Date }) {
  const endsNextDay = localDate(b.endsAt) !== b.date;
  return {
    slotId: slotIdOf(b.templateId, b.date), date: b.date, from: timeOf(localMinuteOfDay(b.startsAt)),
    to: endsNextDay ? '24:00' : timeOf(localMinuteOfDay(b.endsAt)), startsAt: b.startsAt, endsAt: b.endsAt,
  };
}

/**
 * What a storefront is shown of an open slot: no counts of places (no "only 2 left"; docs/DARK_PATTERNS.md), and the
 * slot's delivery fee, so the shopper sees it before choosing (PRD SLT-5).
 */
const openSlotView = (s: Slot) => ({ slotId: s.slotId, date: s.date, from: s.from, to: s.to, startsAt: s.startsAt, endsAt: s.endsAt, cutoffAt: s.cutoffAt, feePaise: s.feePaise });

/** The CONFIRMED booking, as included with an order. */
export const CURRENT_SLOT = {
  where: { status: SlotBookingStatus.CONFIRMED },
  select: { templateId: true, date: true, startsAt: true, endsAt: true },
  take: 1,
} satisfies Prisma.Order$slotBookingsArgs;

/**
 * What any move of an order to another slot must respect: a transfer between hubs has no slot (HUB-5), and the order
 * keeps the price it was booked at (SLT-5), so a storefront or a receiver may not move it into a slot with a higher fee
 * than it paid (a free slot's order into a paid one included). Staff may: the operator decides whether to charge.
 */
function slotMoveCheck(order: { transferToHubId: string | null; fareLines: Prisma.JsonValue }, slot: Slot, heldToFee: boolean): void {
  if (order.transferToHubId) throw new DomainError('TRANSFER_NO_SLOT', 'A transfer between hubs has no delivery slot', 400);
  if (heldToFee && slot.feePaise > paidSlotFee(order.fareLines)) {
    throw new DomainError('SLOT_COSTS_MORE', 'That slot has a higher delivery fee than the order paid: choose another, or ask the sender', 409);
  }
}

/** Who changes a booking: a storefront is held to the cut-offs; staff are not (PRD SLT-4). */
export type SlotActor = { kind: 'platform'; customerId: string; apiClientId: string } | { kind: 'staff' };

/** The most bookings one stranded-orders check reads; it says when it stopped (`truncated`). */
const MAX_STRANDED_READ = 2000;

/** Orders whose slot may still change: not yet picked up. */
const MOVABLE: OrderStatus[] = [OrderStatus.OPEN, OrderStatus.ASSIGNED];

// ---------- service ----------

@Injectable()
export class SlotsService {
  constructor(private readonly prisma: PrismaService, private readonly hubs: HubsService, private readonly settings: SettingsService) {}

  // --- templates (SLT-1) ---

  async createTemplate(hubId: string, dto: CreateSlotTemplateDto, user: AuthUser) {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true } });
    if (!hub) throw notFound('Hub');
    const checked = validateSlotTemplate(dto);
    if (!checked.ok) throw new DomainError('BAD_SLOT', checked.message);
    const validFrom = dto.validFrom ? new Date(dto.validFrom) : new Date();
    const validTo = dto.validTo ? new Date(dto.validTo) : null;
    if (validTo && validTo <= validFrom) throw new DomainError('BAD_DATES', 'validTo must be after validFrom', 400);
    const { ok: _ok, ...fields } = checked;
    return this.prisma.slotTemplate.create({ data: { ...fields, hubId, validFrom, validTo, createdById: user.id } }).then(templateView);
  }

  async updateTemplate(id: string, dto: UpdateSlotTemplateDto) {
    const template = await this.prisma.slotTemplate.findUnique({ where: { id } });
    if (!template) throw notFound('Slot template');
    const validTo = dto.validTo === undefined ? undefined : dto.validTo === null ? null : new Date(dto.validTo);
    if (validTo && validTo <= template.validFrom) throw new DomainError('BAD_DATES', 'validTo must be after validFrom', 400);
    return this.prisma.slotTemplate
      .update({ where: { id }, data: { capacity: dto.capacity, cutoffMin: dto.cutoffMinutes, feePaise: dto.feePaise, validTo } })
      .then(templateView);
  }

  async listTemplates(hubId: string) {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true } });
    if (!hub) throw notFound('Hub');
    const rows = await this.prisma.slotTemplate.findMany({ where: { hubId }, orderBy: [{ weekday: 'asc' }, { startMin: 'asc' }, { validFrom: 'asc' }] });
    const order = (w: string) => (WEEKDAYS as readonly string[]).indexOf(w);
    return { items: rows.map(templateView).sort((a, b) => order(a.weekday) - order(b.weekday) || a.from.localeCompare(b.from)) };
  }

  // --- slots (SLT-2) ---

  /** Every slot of a hub over the coming days, with places taken, for staff. */
  async hubSlots(hubId: string, days?: number) {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true, holidays: true, active: true } });
    if (!hub) throw notFound('Hub');
    const now = new Date();
    const slots = await this.slotsOf([hubId], hub.holidays, await this.days(days), now);
    const taken = await this.takenCounts(slots, now);
    return {
      hubActive: hub.active,
      items: slots.map((s) => {
        const used = taken.get(s.slotId) ?? 0;
        return { ...openSlotView(s), weekday: s.weekday, capacity: s.capacity, taken: used, state: hub.active ? slotState(s, used, now) : 'CLOSED' };
      }),
    };
  }

  /**
   * Booked orders whose slot no longer runs (task L39): the hub was closed, a holiday added, or the slot ended after they
   * were booked. They keep their place, so staff move them or tell the customer; orders already picked up are left out.
   */
  async stranded(hubId: string, now = new Date(), max = MAX_STRANDED_READ) {
    const hub = await this.prisma.hub.findUnique({ where: { id: hubId }, select: { id: true, holidays: true, active: true } });
    if (!hub) throw notFound('Hub');
    // Only bookings that can be stranded are read, so the cap is not used up by the hub's ordinary bookings (review of
    // L39): every booking of a closed hub, else those on a holiday or in a template with an end.
    const candidates: Prisma.SlotBookingWhereInput = hub.active ? { OR: [{ date: { in: hub.holidays } }, { template: { validTo: { not: null } } }] } : {};
    const rows = await this.prisma.slotBooking.findMany({
      where: { status: 'CONFIRMED', endsAt: { gt: now }, template: { hubId }, order: { status: { in: MOVABLE } }, AND: [candidates] },
      select: {
        date: true, startsAt: true, template: true,
        order: { select: { id: true, orderNo: true, externalRef: true, status: true } },
      },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: max + 1,
    });
    const items = rows.slice(0, max).flatMap((b) => {
      const reason = b.order ? strandedReason(b.template, b.date, hub.holidays, hub.active) : null;
      if (!reason || !b.order) return [];
      return [{ orderId: b.order.id, orderNo: b.order.orderNo, externalRef: b.order.externalRef, status: b.order.status, date: b.date, from: timeOf(b.template.startMin), to: timeOf(b.template.endMin), reason }];
    });
    return { items, truncated: rows.length > max };
  }

  /**
   * The open slots a storefront may offer at checkout: of the hub it names, or of the best hub for the address that has
   * a slot free (PRD SLT-2, HUB-3). Full slots and slots past their cut-off are left out.
   */
  async available(ownerId: string, q: { hubCode?: string; place: PlaceRef; days?: number }) {
    const hasPlace = !!q.place.pincode || (q.place.lat != null && q.place.lng != null);
    const days = await this.days(q.days);
    const now = new Date();
    if (q.hubCode) {
      const hub = await this.hubs.forOrder(ownerId, q.hubCode, undefined);
      if (hasPlace && !(await this.hubs.serves(hub.id, q.place))) {
        throw new DomainError('HUB_DOES_NOT_SERVE', `The hub "${hub.code}" does not deliver to this address: choose a hub that serves it (GET platform/hubs/lookup)`);
      }
      return { hub: publicHub(hub), slots: await this.openSlots(hub.id, hub.holidays, days, now) };
    }
    if (!hasPlace) throw new DomainError('PLACE_REQUIRED', 'Send hubCode, or the address: a PIN code, or both lat and lng', 400);
    for (const { hub } of await this.hubs.servingHubs(ownerId, q.place)) {
      const slots = await this.openSlots(hub.id, hub.row.holidays, days, now);
      if (slots.length > 0) return { hub: publicHub(hub.row), slots };
    }
    return { hub: null, slots: [] };
  }

  // --- holds (SLT-3) ---

  /** Holds a place in an open slot for a checkout; it lapses on its own after `slots.holdMinutes`. */
  async hold(client: ApiClientPrincipal, slotId: string, opts: { viaPicker?: boolean } = {}) {
    const { slot } = await this.resolve(slotId, { ownerId: client.customerId });
    const { slots: config } = await this.settings.get();
    return this.prisma.$transaction(async (tx) => {
      const { now, capacity } = await this.takePlace(tx, slot, true);
      // The picker's key is public, so anyone can hold with it from many addresses: its holds may take at most half of a
      // slot's places, and the rest stays for orders the store's server places.
      if (opts.viaPicker) {
        const pickerHolds = await tx.slotBooking.count({
          where: { templateId: slot.templateId, date: slot.date, viaPicker: true, status: SlotBookingStatus.HELD, holdExpiresAt: { gt: now } },
        });
        if (pickerHolds >= pickerHoldCap(capacity)) throw new DomainError('SLOT_FULL', 'Every place in that slot is held at checkout just now: choose another', 409);
      }
      // A hold never outlives the cut-off: past it, the slot is no longer booked by storefronts.
      const expires = Math.min(now.getTime() + config.holdMinutes * 60_000, slot.cutoffAt.getTime());
      const hold = await tx.slotBooking.create({
        data: {
          templateId: slot.templateId, date: slot.date, startsAt: slot.startsAt, endsAt: slot.endsAt, status: SlotBookingStatus.HELD,
          customerId: client.customerId, apiClientId: client.clientId, holdExpiresAt: new Date(expires), viaPicker: opts.viaPicker === true,
        },
      });
      return { holdId: hold.id, slotId: slot.slotId, expiresAt: hold.holdExpiresAt };
    });
  }

  /** Lets a hold go before it lapses. Letting go one already gone answers the same: there is nothing to undo. */
  async release(client: ApiClientPrincipal, holdId: string) {
    const hold = await this.prisma.slotBooking.findUnique({ where: { id: holdId } });
    if (!hold || hold.apiClientId !== client.clientId || hold.status === SlotBookingStatus.CONFIRMED) throw notFound('Hold');
    const done = await this.prisma.slotBooking.updateMany({ where: { id: holdId, status: SlotBookingStatus.HELD }, data: { status: SlotBookingStatus.RELEASED } });
    // An order may have taken it in between: then it is the order's place, not a hold to let go.
    if (done.count === 0 && (await this.prisma.slotBooking.findUnique({ where: { id: holdId } }))?.status === SlotBookingStatus.CONFIRMED) throw notFound('Hold');
    return { holdId, released: true };
  }

  // --- orders (SLT-3, SLT-4) ---

  /** The slot an order names, checked against the hub it ships from. */
  async forOrder(slotId: string, hubId: string | null) {
    if (!hubId) throw new DomainError('SLOT_NEEDS_HUB', 'A delivery slot belongs to a hub: send hubCode with slotId', 400);
    return (await this.resolve(slotId, { hubId })).slot;
  }

  /**
   * Takes the order's place in its slot, in the order's own transaction: confirms the checkout's hold, or takes a free
   * place under the slot's lock. Either way two orders never share the last place.
   */
  async confirm(tx: Tx, input: { slot: Slot; orderId: string; customerId: string; apiClientId: string | null; holdId?: string | null; enforceCutoff: boolean }) {
    const { slot } = input;
    if (input.holdId) {
      // Under the slot's lock and by the database clock, as the count is: a hold that lapsed and was counted free by
      // another checkout cannot be taken as well.
      const now = await this.lockSlot(tx, slot.slotId);
      const claimed = await tx.slotBooking.updateMany({
        where: {
          id: input.holdId, status: SlotBookingStatus.HELD, holdExpiresAt: { gt: now }, templateId: slot.templateId, date: slot.date,
          customerId: input.customerId, apiClientId: input.apiClientId,
        },
        data: { status: SlotBookingStatus.CONFIRMED, orderId: input.orderId, holdExpiresAt: null },
      });
      if (claimed.count !== 1) {
        throw new DomainError('HOLD_EXPIRED', 'That hold has lapsed, was let go or is for another slot: hold the slot again, or book without a hold if it has room', 409);
      }
      return;
    }
    await this.takePlace(tx, slot, input.enforceCutoff);
    await tx.slotBooking.create({
      data: {
        templateId: slot.templateId, date: slot.date, startsAt: slot.startsAt, endsAt: slot.endsAt, status: SlotBookingStatus.CONFIRMED,
        customerId: input.customerId, apiClientId: input.apiClientId, orderId: input.orderId,
      },
    });
  }

  /**
   * Moves an order to another slot of its hub, freeing its old place (PRD SLT-4). A storefront may do so only before
   * both slots' cut-offs; staff may do so later. The new slot must still have room.
   */
  async move(orderId: string, dto: MoveSlotDto, actor: SlotActor) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, hubId: true, customerId: true, apiClientId: true, reportingAt: true, transferToHubId: true, fareLines: true, slotBookings: CURRENT_SLOT },
    });
    if (!order) throw notFound('Order');
    if (!order.hubId) throw new DomainError('SLOT_NEEDS_HUB', 'Only an order shipped from a hub has a delivery slot');
    if (!MOVABLE.includes(order.status)) throw new DomainError('SLOT_LOCKED', `The slot of an order that is ${order.status.toLowerCase().replace('_', ' ')} can no longer change`, 409);
    const { slot } = await this.resolve(dto.slotId, { hubId: order.hubId });
    const current = order.slotBookings[0];
    const storefront = actor.kind === 'platform';
    slotMoveCheck(order, slot, storefront);
    const now = new Date();
    if (storefront && current && new Date(current.startsAt.getTime() - (await this.cutoffOf(current.templateId)) * 60_000) <= now) {
      throw new DomainError('SLOT_CUTOFF_PASSED', 'The order\'s slot is past its cut-off: ask the operator to change it', 409);
    }
    if (order.reportingAt >= slot.endsAt) throw new DomainError('SLOT_BEFORE_PICKUP', 'That slot ends before the goods are picked up');
    if (current && slotIdOf(current.templateId, current.date) === slot.slotId) {
      // Nothing to move; a hold sent for it is given back rather than left blocking a place.
      if (storefront && dto.slotHoldId) {
        await this.prisma.slotBooking.updateMany({ where: { id: dto.slotHoldId, status: SlotBookingStatus.HELD, apiClientId: actor.apiClientId }, data: { status: SlotBookingStatus.RELEASED } });
      }
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await this.lockOrderSlot(tx, orderId);
      // Re-checked under the lock: the trip may have started meanwhile.
      const now = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
      if (!MOVABLE.includes(now.status)) throw new DomainError('SLOT_LOCKED', `The slot of an order that is ${now.status.toLowerCase().replace('_', ' ')} can no longer change`, 409);
      const apiClientId = storefront ? actor.apiClientId : order.apiClientId;
      await this.placeIn(tx, slot, { orderId, customerId: order.customerId, apiClientId, holdId: storefront ? dto.slotHoldId : null, enforceCutoff: storefront });
    });
  }

  /**
   * Books an order in another slot of its hub inside the caller's transaction (L36): the receiver choosing one by the
   * tracking link (held to the cut-offs, as a storefront is), or staff. The caller has made the order open first:
   * taken off its route, or its missed delivery ended.
   */
  async rebookIn(tx: Tx, orderId: string, slotId: string, by: 'receiver' | 'staff') {
    await this.lockOrderSlot(tx, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { hubId: true, customerId: true, apiClientId: true, transferToHubId: true, fareLines: true, slotBookings: CURRENT_SLOT } });
    if (!order.hubId) throw new DomainError('SLOT_NEEDS_HUB', 'Only an order shipped from a hub has a delivery slot');
    const { slot } = await this.resolve(slotId, { hubId: order.hubId });
    slotMoveCheck(order, slot, by === 'receiver');
    const current = order.slotBookings[0];
    if (current && slotIdOf(current.templateId, current.date) === slot.slotId) throw new DomainError('SAME_SLOT', 'The order is already in that slot: choose another', 409);
    await this.placeIn(tx, slot, { orderId, customerId: order.customerId, apiClientId: order.apiClientId, holdId: null, enforceCutoff: by === 'receiver' });
    return slot;
  }

  /** The open slots of a hub, as a receiver may choose from them (L36), up to a delivery fee when one is given (SLT-5). */
  async openAt(hubId: string, maxFeePaise?: number) {
    const hub = await this.prisma.hub.findUniqueOrThrow({ where: { id: hubId }, select: { holidays: true, active: true } });
    if (!hub.active) return [];
    const slots = await this.openSlots(hubId, hub.holidays, await this.days(), new Date());
    return maxFeePaise === undefined ? slots : slots.filter((s) => s.feePaise <= maxFeePaise);
  }

  /** Whether the order's current slot is past its cut-off (a receiver may then no longer move it). */
  async pastCutoff(slot: { templateId: string; startsAt: Date } | undefined, now = new Date()): Promise<boolean> {
    if (!slot) return false;
    return new Date(slot.startsAt.getTime() - (await this.cutoffOf(slot.templateId)) * 60_000) <= now;
  }

  // --- helpers ---

  /** One change of an order's slot at a time (taken before the slot's own lock). */
  private async lockOrderSlot(tx: Tx, orderId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_ORDER_SLOT}::int, hashtext(${orderId}))`;
  }

  /** Frees the order's place and takes one in the slot given, under the order's slot lock; records the change. */
  private async placeIn(tx: Tx, slot: Slot, input: { orderId: string; customerId: string; apiClientId: string | null; holdId?: string | null; enforceCutoff: boolean }) {
    const { orderId } = input;
    // A move racing this one waited on the lock, so exactly one confirmed place is left.
    await tx.slotBooking.updateMany({ where: { orderId, status: SlotBookingStatus.CONFIRMED }, data: { status: SlotBookingStatus.RELEASED } });
    await this.confirm(tx, { slot, ...input });
    await tx.order.update({ where: { id: orderId }, data: { expectedDeliveryAt: slot.endsAt } });
    await recordOrderEvent(tx, orderId, 'order.slot_changed', { slot: { slotId: slot.slotId, date: slot.date, from: slot.from, to: slot.to, startsAt: slot.startsAt, endsAt: slot.endsAt } });
  }

  /** The slot a slot id names, of an open hub of the owner (or of the hub given), as it stands now. */
  private async resolve(slotId: string, scope: { ownerId?: string; hubId?: string }) {
    const parsed = parseSlotId(slotId);
    const template = parsed ? await this.prisma.slotTemplate.findUnique({ where: { id: parsed.templateId }, include: { hub: true } }) : null;
    const inScope = template && (scope.ownerId ? template.hub.ownerId === scope.ownerId : true);
    if (!parsed || !template || !inScope) throw new DomainError('SLOT_NOT_FOUND', 'No such slot: list the slots again');
    if (scope.hubId && template.hubId !== scope.hubId) throw new DomainError('SLOT_NOT_AT_HUB', 'That slot is at another hub than the one the order ships from');
    if (!template.hub.active) throw new DomainError('HUB_CLOSED', `The hub "${template.hub.code}" is closed`);
    const slot = slotOn(template, parsed.date, template.hub.holidays);
    // Only the slots that are listed: none beyond the horizon, whatever date a slot id is given.
    const { slots: config } = await this.settings.get();
    const last = localDate(new Date(Date.now() + (config.horizonDays - 1) * 86_400_000));
    if (!slot || slot.date > last) throw new DomainError('SLOT_NOT_FOUND', 'No such slot: list the slots again');
    return { slot, template };
  }

  /**
   * Counts the slot's places under its lock and refuses when none is free or, when asked, when its cut-off has passed.
   * The caller then writes its booking in the same transaction, before the lock is let go.
   */
  private async takePlace(tx: Tx, slot: Slot, enforceCutoff: boolean): Promise<{ now: Date; capacity: number }> {
    const now = await this.lockSlot(tx, slot.slotId);
    // Capacity as it is now: staff may have changed it since the slot was listed.
    const template = await tx.slotTemplate.findUniqueOrThrow({ where: { id: slot.templateId }, select: { capacity: true } });
    const taken = await tx.slotBooking.count({ where: { templateId: slot.templateId, date: slot.date, ...TAKEN(now) } });
    // Staff are not held to the cut-off, but a slot that has ended takes no one.
    const state = slotState({ cutoffAt: enforceCutoff ? slot.cutoffAt : slot.endsAt, capacity: template.capacity }, taken, now);
    if (state === 'CLOSED') throw new DomainError('SLOT_CLOSED', enforceCutoff ? 'That slot is past its cut-off' : 'That slot has ended', 409);
    if (state === 'FULL') throw new DomainError('SLOT_FULL', 'That slot is full: choose another', 409);
    return { now, capacity: template.capacity };
  }

  /** Takes the slot's lock and answers the database's time, the one clock every API process shares. */
  private async lockSlot(tx: Tx, slotId: string): Promise<Date> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_SLOT}::int, hashtext(${slotId}))`;
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    return now;
  }

  private async cutoffOf(templateId: string) {
    return (await this.prisma.slotTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { cutoffMin: true } })).cutoffMin;
  }

  private async days(asked?: number) {
    const { slots } = await this.settings.get();
    return Math.min(asked ?? slots.horizonDays, slots.horizonDays);
  }

  private async slotsOf(hubIds: string[], holidays: readonly string[], days: number, now: Date) {
    const templates: SlotTemplateRule[] = await this.prisma.slotTemplate.findMany({
      where: { hubId: { in: hubIds }, OR: [{ validTo: null }, { validTo: { gt: now } }] },
    });
    return slotsBetween(templates, localDate(now), days, holidays);
  }

  private async openSlots(hubId: string, holidays: readonly string[], days: number, now: Date) {
    const slots = await this.slotsOf([hubId], holidays, days, now);
    const taken = await this.takenCounts(slots, now);
    return slots.filter((s) => slotState(s, taken.get(s.slotId) ?? 0, now) === 'OPEN').map(openSlotView);
  }

  private async takenCounts(slots: readonly Slot[], now: Date): Promise<Map<string, number>> {
    if (slots.length === 0) return new Map();
    const rows = await this.prisma.slotBooking.groupBy({
      by: ['templateId', 'date'],
      where: { templateId: { in: [...new Set(slots.map((s) => s.templateId))] }, date: { in: [...new Set(slots.map((s) => s.date))] }, ...TAKEN(now) },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [slotIdOf(r.templateId, r.date), r._count._all]));
  }
}

/** How many places of a slot the checkout picker may hold at once: half, rounded up, so a slot of one can still be held. */
export const pickerHoldCap = (capacity: number) => Math.ceil(capacity / 2);

/** A place is taken by an unexpired hold, or by a confirmed booking whose order was not cancelled. */
const TAKEN = (now: Date): Prisma.SlotBookingWhereInput => ({
  OR: [
    { status: SlotBookingStatus.HELD, holdExpiresAt: { gt: now } },
    { status: SlotBookingStatus.CONFIRMED, order: { is: { status: { not: OrderStatus.CANCELLED } } } },
  ],
});

function templateView(t: { id: string; hubId: string; weekday: string; startMin: number; endMin: number; capacity: number; cutoffMin: number; feePaise: number; validFrom: Date; validTo: Date | null; createdAt: Date; updatedAt: Date }) {
  return {
    id: t.id, hubId: t.hubId, weekday: t.weekday, from: timeOf(t.startMin), to: timeOf(t.endMin), capacity: t.capacity, cutoffMinutes: t.cutoffMin, feePaise: t.feePaise,
    validFrom: t.validFrom, validTo: t.validTo, current: !t.validTo || t.validTo > new Date(), createdAt: t.createdAt, updatedAt: t.updatedAt,
  };
}

// ---------- controllers ----------

/** Slot templates and slots of a hub, for staff (PRD SLT-1, SLT-2, SLT-4). Staff-only by default. */
@Controller()
export class SlotsController {
  constructor(private readonly slots: SlotsService) {}

  @Get('hubs/:id/slot-templates')
  templates(@Param('id', ParseUUIDPipe) id: string) {
    return this.slots.listTemplates(id);
  }

  @Post('hubs/:id/slot-templates')
  @Roles(Role.ADMIN, Role.OPS)
  createTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateSlotTemplateDto, @CurrentUser() user: AuthUser) {
    return this.slots.createTemplate(id, dto, user);
  }

  @Patch('slot-templates/:id')
  @Roles(Role.ADMIN, Role.OPS)
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSlotTemplateDto) {
    return this.slots.updateTemplate(id, dto);
  }

  /** Booked orders left in slots that no longer run, to move (task L39). Staff only, as every route without a role. */
  @Get('hubs/:id/stranded-bookings')
  stranded(@Param('id', ParseUUIDPipe) id: string) {
    return this.slots.stranded(id);
  }

  @Get('hubs/:id/slots')
  hubSlots(@Param('id', ParseUUIDPipe) id: string, @Query() q: SlotDaysQuery) {
    return this.slots.hubSlots(id, q.days);
  }

  /** Staff may move an order's slot after the cut-off too; the new slot must still have room. */
  @Post('orders/:id/slot')
  @Roles(Role.ADMIN, Role.OPS)
  async move(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveSlotDto) {
    if (dto.slotHoldId != null) throw new DomainError('BAD_REQUEST', 'Holds are for storefront checkouts; staff move an order without one', 400);
    await this.slots.move(id, dto, { kind: 'staff' });
    return { moved: true };
  }
}

/** Slots a storefront offers at checkout, and holds on them (PRD SLT-2, SLT-3). Scoped to the calling client's customer. */
@Controller('platform/slots')
@PlatformClient()
export class PlatformSlotsController {
  constructor(private readonly slots: SlotsService, private readonly settings: SettingsService) {}

  @Get()
  async available(@Query() q: PlatformSlotsQuery, @CurrentClient() client: ApiClientPrincipal) {
    await this.channelOpen();
    return this.slots.available(client.customerId, { hubCode: q.hubCode, place: { pincode: q.pincode, lat: q.lat, lng: q.lng }, days: q.days });
  }

  @Post('holds')
  async hold(@Body() dto: HoldDto, @CurrentClient() client: ApiClientPrincipal) {
    await this.channelOpen();
    return this.slots.hold(client, dto.slotId);
  }

  @Delete('holds/:id')
  release(@Param('id', ParseUUIDPipe) id: string, @CurrentClient() client: ApiClientPrincipal) {
    return this.slots.release(client, id);
  }

  /** Like serviceability: an order placed on the answer would be refused while the channel is off. */
  private async channelOpen() {
    if (!(await this.settings.get()).channels.apiEnabled) throw new DomainError('CHANNEL_CLOSED', 'Platform API orders are switched off for this install.', 403);
  }
}
