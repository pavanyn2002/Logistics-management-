import { Body, Controller, Get, HttpCode, Inject, Injectable, Logger, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Role, Trip, TripStatus } from '@prisma/client';
import { IsString, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { DomainError, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { RateLimit } from '../common/rate-limit';
import { AppConfig, CONFIG } from '../config';
import {
  NOTE_OPEN, cleanNote, deliveryWindow, minuteOfDay, minutesUntil, nextVisitIndex, rebookProblem, receiverNoteProblem, visitsBefore, windowMoved, windowText,
} from '../domain/receiver';
import { localDate, paidSlotFee } from '../domain/slots';
import { Notifier } from './notify';
import { RoutePlanningService } from './route-planning';
import { SettingsService } from './settings';
import { CURRENT_SLOT, SLOT_ID, SLOT_ID_MESSAGE, SlotsService, bookedSlotView } from './slots';
import { TripsService } from './trips';

const TICK_MS = 60_000;
/** Trips told the window on the day: the route is out or about to be, and the goods have not reached the drop. */
const BEFORE_DROP: TripStatus[] = ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT'];
/** Trips whose receiver may be told "you are next": the goods are on the van. */
const ON_THE_WAY: TripStatus[] = ['LOADED', 'IN_TRANSIT'];
/** A reverse pickup's trip until the driver reaches the customer: its window and "you are next" (task L43). */
const BEFORE_PICKUP: TripStatus[] = ['ASSIGNED'];
/** The messages of a delivery and of a reverse pickup (L43). */
const TEXTS = {
  window: { drop: 'DELIVERY_WINDOW', pickup: 'PICKUP_WINDOW' },
  changed: { drop: 'DELIVERY_WINDOW_CHANGED', pickup: 'PICKUP_WINDOW_CHANGED' },
  next: { drop: 'DELIVERY_NEXT', pickup: 'PICKUP_NEXT' },
} as const;
const textFor = (kind: keyof typeof TEXTS, toHub: boolean) => TEXTS[kind][toHub ? 'pickup' : 'drop'];
/**
 * Whether a route is on its way, for a reverse pickup whose trip stays ASSIGNED until the driver reaches it: a stop
 * already reached, or the driver's position fresh (review of L43). Its start time alone is not enough.
 */
const onItsWay = (route: { status: string; etaFrom: string | null }) => route.status === 'IN_PROGRESS' || route.etaFrom === 'LIVE';
/** Trips a receiver's notices are about, per tick. */
const BATCH = 200;

class NoteDto {
  @IsString() @MaxLength(400) text: string;
}

class SlotChoiceDto {
  @Matches(SLOT_ID, { message: SLOT_ID_MESSAGE }) slotId: string;
}

type LinkTrip = Trip & {
  order: {
    id: string; orderNo: string; hubId: string | null; toHub: boolean; transferToHubId: string | null; attempts: number; receiverNote: string | null; receiverNoteAt: Date | null;
    slotBookings: { templateId: string; date: string; startsAt: Date; endsAt: Date }[];
  };
};

/**
 * The receiver's day (PRD RTS-8, RTS-9, SLT-4; task L36): the delivery window messaged on the day, "you are next" from
 * the route's progress, instructions for the driver, and from the tracking link a slot change before the route leaves
 * or another slot after a missed delivery. Staff may book a missed delivery again too.
 */
@Injectable()
export class ReceiverService {
  private readonly logger = new Logger('Receiver');
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifier: Notifier,
    private readonly trips: TripsService,
    private readonly slots: SlotsService,
    private readonly planning: RoutePlanningService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Interval(TICK_MS)
  async scheduledTick() {
    if (process.env.NODE_ENV === 'test' || this.ticking) return;
    this.ticking = true;
    try {
      await this.tick();
    } catch (err) {
      this.logger.error(`Receiver notices failed: ${(err as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Sends the day's window messages and "you are next" messages that are due, each once per trip, and a corrected window
   * when a re-plan moved the one told (task L41).
   */
  async tick(now = new Date()): Promise<{ window: number; changed: number; next: number }> {
    const { receiver } = await this.settings.get();
    // Every message carries the tracking link; without a public address there is nothing to send.
    if (!receiver.notices || !this.config.publicBaseUrl) return { window: 0, changed: 0, next: 0 };
    const window = minuteOfDay(now) >= receiver.noticeFromMinute ? await this.windowNotices(now, receiver.windowMinutes) : 0;
    const changed = await this.windowChanges(now, receiver.windowMinutes, receiver.windowMoveMinutes);
    return { window, changed, next: await this.nextNotices(now) };
  }

  /**
   * The window a trip's customer is told now: its slot, or around the planned arrival at the visit (the drop, or a
   * reverse pickup's pickup; task L43).
   */
  private async windowOf(t: { routeId: string | null; orderId: string; order: { toHub: boolean; slotBookings: { startsAt: Date; endsAt: Date }[] } }, windowMinutes: number) {
    const stop = await this.prisma.routeStop.findFirst({ where: { routeId: t.routeId!, orderId: t.orderId, kind: t.order.toHub ? 'PICKUP' : 'DROP' }, select: { plannedAt: true } });
    const slot = t.order.slotBookings[0];
    return deliveryWindow(slot ? { from: slot.startsAt, to: slot.endsAt } : null, stop?.plannedAt ?? null, windowMinutes);
  }

  private trackUrl(token: string) {
    return `${this.config.publicBaseUrl}/track/${token}`;
  }

  /**
   * Whom a notice goes to: deliveries from a hub, and reverse pickups to one (task L43), on today's assigned routes with
   * the customer's number; a delivery in `dropStatuses`, a reverse pickup in `pickupStatuses`. Not transfers.
   */
  private noticeWhere(now: Date, dropStatuses: TripStatus[], pickupStatuses: TripStatus[]) {
    return {
      route: { date: localDate(now), status: 'ASSIGNED' as const },
      order: { consigneePhone: { not: null }, transferToHubId: null, hubId: { not: null } },
      OR: [{ status: { in: dropStatuses }, order: { toHub: false } }, { status: { in: pickupStatuses }, order: { toHub: true } }],
    };
  }

  private async windowNotices(now: Date, windowMinutes: number): Promise<number> {
    const due = await this.prisma.trip.findMany({
      where: { ...this.noticeWhere(now, BEFORE_DROP, BEFORE_PICKUP), windowNoticeAt: null },
      select: {
        id: true, routeId: true, orderId: true, trackingToken: true, windowRecheckAt: true,
        order: { select: { orderNo: true, consigneePhone: true, toHub: true, customer: { select: { name: true } }, slotBookings: CURRENT_SLOT } },
      },
      take: BATCH,
    });
    let sent = 0;
    for (const t of due) {
      // Claimed with the window told, so two ticks never message one receiver twice and a re-plan since the window was
      // worked out fails the claim (the next tick works it out again; review of L41). Kept, so a later move is told.
      const w = await this.windowOf(t, windowMinutes);
      const claimed = await this.prisma.trip.updateMany({
        where: { id: t.id, windowNoticeAt: null, windowRecheckAt: t.windowRecheckAt },
        data: { windowNoticeAt: now, windowRecheckAt: null, windowFrom: w?.from ?? null, windowTo: w?.to ?? null },
      });
      if (claimed.count !== 1 || !w) continue;
      const ok = await this.notifier.send(textFor('window', t.order.toHub), t.order.consigneePhone!, {
        orderNo: t.order.orderNo, store: t.order.customer.name, window: windowText(w), trackUrl: this.trackUrl(t.trackingToken),
      }, { type: 'TRIP', id: t.id });
      if (ok) sent++;
    }
    return sent;
  }

  /**
   * A corrected window for each receiver told one whose route a re-plan may have moved (task L41): sent when either end
   * now moved `receiver.windowMoveMinutes` or more from the one told, or a slot is now planned to be missed. A receiver whose window was
   * not known when the day's message went is sent it now, as the day's message (review of L41). Claimed against the
   * re-plan's mark and the window told, so two ticks never send twice and a re-plan during the check is checked again.
   */
  private async windowChanges(now: Date, windowMinutes: number, moveMinutes: number): Promise<number> {
    const due = await this.prisma.trip.findMany({
      where: { ...this.noticeWhere(now, BEFORE_DROP, BEFORE_PICKUP), windowNoticeAt: { not: null }, windowRecheckAt: { not: null } },
      select: {
        id: true, routeId: true, orderId: true, trackingToken: true, windowFrom: true, windowTo: true, windowRecheckAt: true,
        order: { select: { orderNo: true, consigneePhone: true, toHub: true, customer: { select: { name: true } }, slotBookings: CURRENT_SLOT } },
      },
      take: BATCH,
    });
    let sent = 0;
    for (const t of due) {
      const w = await this.windowOf(t, windowMinutes);
      const told = t.windowFrom && t.windowTo ? { from: t.windowFrom, to: t.windowTo } : null;
      const tell = w && (!told || windowMoved(told, w, moveMinutes)) ? w : null;
      const claimed = await this.prisma.trip.updateMany({
        where: { id: t.id, windowRecheckAt: t.windowRecheckAt, windowFrom: t.windowFrom, windowTo: t.windowTo },
        data: { windowRecheckAt: null, ...(tell ? { windowFrom: tell.from, windowTo: tell.to } : {}) },
      });
      if (claimed.count !== 1 || !tell) continue;
      const ok = await this.notifier.send(textFor(told ? 'changed' : 'window', t.order.toHub), t.order.consigneePhone!, {
        orderNo: t.order.orderNo, store: t.order.customer.name, window: windowText(tell), trackUrl: this.trackUrl(t.trackingToken),
      }, { type: 'TRIP', id: t.id });
      if (ok) sent++;
    }
    return sent;
  }

  /**
   * "You are next": the customer at each route's next visit (a drop, or a reverse pickup's address; task L43), once the
   * route is on the road and its arrival can be estimated.
   */
  private async nextNotices(now: Date): Promise<number> {
    const waiting = await this.prisma.trip.findMany({
      where: { ...this.noticeWhere(now, ON_THE_WAY, BEFORE_PICKUP), nextNoticeAt: null },
      select: { id: true, routeId: true, orderId: true, trackingToken: true, order: { select: { orderNo: true, consigneePhone: true, toHub: true } } },
      take: BATCH,
    });
    let sent = 0;
    for (const routeId of new Set(waiting.map((t) => t.routeId!))) {
      const route = await this.planning.progress(routeId, now);
      if (!route) continue;
      const next = route.detail[nextVisitIndex(route.detail)];
      const trip = next && waiting.find((t) => t.routeId === routeId && t.orderId === next.orderId);
      if (!trip || !next.etaAt || (trip.order.toHub && !onItsWay(route))) continue;
      const claimed = await this.prisma.trip.updateMany({ where: { id: trip.id, nextNoticeAt: null }, data: { nextNoticeAt: now } });
      if (claimed.count !== 1) continue;
      const ok = await this.notifier.send(textFor('next', trip.order.toHub), trip.order.consigneePhone!, {
        orderNo: trip.order.orderNo, minutes: String(minutesUntil(next.etaAt, now)), trackUrl: this.trackUrl(trip.trackingToken),
      }, { type: 'TRIP', id: trip.id });
      if (ok) sent++;
    }
    return sent;
  }

  /**
   * After a delivery is held, the receiver is asked to choose another slot by the link, when the order may be booked
   * again. Never throws: the failed delivery stands either way.
   */
  async missedDelivery(tripId: string): Promise<void> {
    try {
      const { receiver } = await this.settings.get();
      if (!this.config.publicBaseUrl) return;
      const trip = await this.prisma.trip.findUnique({
        where: { id: tripId },
        select: { id: true, status: true, trackingToken: true, order: { select: { orderNo: true, consigneePhone: true, hubId: true, toHub: true, transferToHubId: true, attempts: true } } },
      });
      if (!trip?.order.consigneePhone || rebookProblem(trip, trip.order, receiver.maxAttempts)) return;
      await this.notifier.send('DELIVERY_MISSED', trip.order.consigneePhone, { orderNo: trip.order.orderNo, trackUrl: this.trackUrl(trip.trackingToken) }, { type: 'TRIP', id: trip.id });
    } catch (err) {
      this.logger.warn(`The missed-delivery message for trip ${tripId} was not sent: ${(err as Error).message}`);
    }
  }

  // ---- the tracking link ----

  private async linkTrip(token: string): Promise<LinkTrip> {
    const trip = await this.prisma.trip.findUnique({
      where: { trackingToken: token },
      include: { order: { select: { id: true, orderNo: true, hubId: true, toHub: true, transferToHubId: true, attempts: true, receiverNote: true, receiverNoteAt: true, slotBookings: CURRENT_SLOT } } },
    });
    if (!trip || (trip.trackingExpiresAt && trip.trackingExpiresAt < new Date())) throw notFound('Tracking link');
    return trip;
  }

  /**
   * Whether the receiver may move the delivery to another slot: before the route leaves and the slot's cut-off (an order
   * with no slot, before the route's start), and not once an advance was paid on the trip (review of L36), which only
   * staff can unwind.
   */
  private async canChangeSlot(trip: LinkTrip, db: Pick<PrismaService, 'advance' | 'route'> = this.prisma): Promise<boolean> {
    if (trip.status !== 'ASSIGNED' || !trip.routeId || !trip.order.hubId || trip.order.toHub || trip.order.transferToHubId) return false;
    if (await db.advance.count({ where: { tripId: trip.id } })) return false;
    const slot = trip.order.slotBookings[0];
    if (slot) return !(await this.slots.pastCutoff(slot));
    const route = await db.route.findUniqueOrThrow({ where: { id: trip.routeId }, select: { startsAt: true } });
    return route.startsAt > new Date();
  }

  /** What the receiver's link shows of the delivery: the window, how near it is, the note, and what they may change. */
  async delivery(token: string, now = new Date()) {
    const trip = await this.linkTrip(token);
    const { receiver } = await this.settings.get();
    const slot = trip.order.slotBookings[0];
    // The customer's visit: the drop, or a reverse pickup's pickup at their address (task L43).
    const kind = trip.order.toHub ? 'PICKUP' : 'DROP';
    const stop = trip.routeId ? await this.prisma.routeStop.findFirst({ where: { routeId: trip.routeId, orderId: trip.orderId, kind }, select: { plannedAt: true } }) : null;
    const window = trip.order.transferToHubId ? null : deliveryWindow(slot ? { from: slot.startsAt, to: slot.endsAt } : null, stop?.plannedAt ?? null, receiver.windowMinutes);
    let ahead: { dropsBefore: number; etaAt: Date | null } | null = null;
    if (trip.routeId && (trip.order.toHub ? BEFORE_PICKUP : ON_THE_WAY).includes(trip.status)) {
      const route = await this.planning.progress(trip.routeId, now);
      const index = route ? route.detail.findIndex((s) => s.orderId === trip.orderId && s.kind === kind) : -1;
      // A reverse pickup counts the stops before it once the route is on its way, not before it leaves.
      if (route && index >= 0 && (!trip.order.toHub || onItsWay(route))) ahead = { dropsBefore: visitsBefore(route.detail, index), etaAt: route.detail[index].etaAt };
    }
    return {
      orderNo: trip.order.orderNo, status: trip.status, reversePickup: trip.order.toHub,
      attempt: trip.order.attempts, maxAttempts: receiver.maxAttempts,
      window: window ? { from: window.from, to: window.to, text: windowText(window) } : null,
      slot: slot ? bookedSlotView(slot) : null,
      dropsBefore: ahead?.dropsBefore ?? null, etaAt: ahead?.etaAt ?? null,
      note: trip.order.receiverNote ? { text: trip.order.receiverNote, at: trip.order.receiverNoteAt } : null,
      canNote: (NOTE_OPEN as readonly string[]).includes(trip.status),
      canChangeSlot: await this.canChangeSlot(trip),
      canRebook: rebookProblem(trip, trip.order, receiver.maxAttempts) === null,
    };
  }

  /** The receiver's instructions for the driver (where to leave it, a landmark); the latest replaces the last. */
  async leaveNote(token: string, dto: NoteDto) {
    const trip = await this.linkTrip(token);
    if (!(NOTE_OPEN as readonly string[]).includes(trip.status)) throw new DomainError('NOTE_CLOSED', 'The delivery is over: a note can no longer reach the driver', 409);
    const problem = receiverNoteProblem(dto.text);
    if (problem) throw new DomainError('BAD_NOTE', problem, 400);
    await this.prisma.order.update({ where: { id: trip.orderId }, data: { receiverNote: cleanNote(dto.text), receiverNoteAt: new Date() } });
    return this.delivery(token);
  }

  /** The slots the receiver may choose from, when they may change it or book a missed delivery again. */
  async slotsFor(token: string) {
    const view = await this.delivery(token);
    const trip = await this.linkTrip(token);
    if (!(view.canChangeSlot || view.canRebook) || !trip.order.hubId) return { items: [] };
    const current = view.slot?.slotId;
    const order = await this.prisma.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { fareLines: true } });
    // The order keeps its price when it moves: slots with a higher delivery fee are not offered (PRD SLT-5).
    return { items: (await this.slots.openAt(trip.order.hubId, paidSlotFee(order.fareLines))).filter((s) => s.slotId !== current) };
  }

  /**
   * The receiver chooses another slot: before the route leaves, the order comes off it (its trip is cancelled) and moves
   * to the slot; after a missed delivery, the delivery is booked in it.
   */
  async chooseSlot(token: string, dto: SlotChoiceDto) {
    const trip = await this.linkTrip(token);
    if (trip.status === 'HELD') {
      await this.rebook(trip.id, dto.slotId, 'receiver', null);
      return this.delivery(token);
    }
    if (!(await this.canChangeSlot(trip))) {
      throw new DomainError('SLOT_LOCKED', 'The delivery can no longer move: it is past the slot\'s cut-off or on its way. Call the sender to change it.', 409);
    }
    await this.prisma.$transaction(async (tx) => {
      // The guarded step refuses if the driver started meanwhile; the order is then off the route and open again.
      await this.trips.step(tx, trip, 'CANCELLED', null, { note: 'The receiver moved the delivery to another slot' });
      // Re-checked once the route is locked: an advance paid meanwhile keeps the trip (review of L36).
      if (await tx.advance.count({ where: { tripId: trip.id } })) {
        throw new DomainError('SLOT_LOCKED', 'The delivery can no longer move from here. Call the sender to change it.', 409);
      }
      // The receiver keeps the link for a day, to see the new slot.
      await tx.trip.update({ where: { id: trip.id }, data: { trackingExpiresAt: new Date(Date.now() + 24 * 3_600_000) } });
      await this.slots.rebookIn(tx, trip.orderId, dto.slotId, 'receiver');
    });
    return this.delivery(token);
  }

  /**
   * Books a held delivery in another slot (PRD RTS-9): this attempt ends as REBOOKED and the order waits, open, for a
   * route in the new slot. Refused once the order has had its attempts, or when an advance was paid on the trip.
   */
  async rebook(tripId: string, slotId: string, by: 'receiver' | 'staff', actorId: string | null) {
    const { receiver } = await this.settings.get();
    await this.prisma.$transaction(async (tx) => {
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId } });
      const order = await tx.order.findUniqueOrThrow({ where: { id: trip.orderId }, select: { hubId: true, toHub: true, transferToHubId: true, attempts: true } });
      const problem = rebookProblem(trip, order, receiver.maxAttempts);
      if (problem) throw new DomainError(problem.code, problem.message, 409);
      if (await tx.advance.count({ where: { tripId } })) {
        throw new DomainError('ADVANCE_ON_TRIP', 'An advance was paid on this trip: send the goods back, or settle the trip by hand first', 409);
      }
      // The fare taken in cash stays with this trip; the next one would ask for it again (review of L36).
      if (await tx.cashCollection.count({ where: { tripId } })) {
        throw new DomainError('FARE_TAKEN_ON_TRIP', 'The fare was paid in cash on this trip: send the goods back, or arrange the next delivery by hand', 409);
      }
      const note = by === 'receiver' ? 'The receiver chose another slot for the missed delivery' : 'Staff booked the missed delivery in another slot';
      await this.trips.step(tx, trip, 'REBOOKED', actorId, { note });
      await this.slots.rebookIn(tx, trip.orderId, slotId, by);
    });
    return this.prisma.trip.findUniqueOrThrow({ where: { id: tripId }, select: { id: true, tripNo: true, status: true, orderId: true } });
  }

  /** The slots staff may book a held delivery in. */
  async staffSlots(tripId: string) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { order: { select: { hubId: true } } } });
    if (!trip) throw notFound('Trip');
    return { items: trip.order.hubId ? await this.slots.openAt(trip.order.hubId) : [] };
  }
}

@Controller()
export class ReceiverController {
  constructor(private readonly receiver: ReceiverService) {}

  @Public()
  @Get('public/track/:token/delivery')
  @RateLimit({ name: 'public-delivery', limit: 20, windowSec: 60, by: 'param', field: 'token' }, { name: 'public-delivery-ip', limit: 300, windowSec: 60 })
  delivery(@Param('token') token: string) {
    return this.receiver.delivery(token);
  }

  @Public()
  @Post('public/track/:token/instructions')
  @HttpCode(200)
  @RateLimit({ name: 'public-note', limit: 10, windowSec: 600, by: 'param', field: 'token' }, { name: 'public-note-ip', limit: 100, windowSec: 600 })
  leaveNote(@Param('token') token: string, @Body() dto: NoteDto) {
    return this.receiver.leaveNote(token, dto);
  }

  @Public()
  @Get('public/track/:token/slots')
  @RateLimit({ name: 'public-slots', limit: 20, windowSec: 60, by: 'param', field: 'token' }, { name: 'public-slots-ip', limit: 300, windowSec: 60 })
  slots(@Param('token') token: string) {
    return this.receiver.slotsFor(token);
  }

  @Public()
  @Post('public/track/:token/slot')
  @HttpCode(200)
  @RateLimit({ name: 'public-slot', limit: 5, windowSec: 600, by: 'param', field: 'token' }, { name: 'public-slot-ip', limit: 60, windowSec: 600 })
  chooseSlot(@Param('token') token: string, @Body() dto: SlotChoiceDto) {
    return this.receiver.chooseSlot(token, dto);
  }

  @Get('trips/:id/rebook-slots')
  @Roles(Role.ADMIN, Role.OPS)
  staffSlots(@Param('id', ParseUUIDPipe) id: string) {
    return this.receiver.staffSlots(id);
  }

  @Post('trips/:id/rebook')
  @HttpCode(200)
  @Roles(Role.ADMIN, Role.OPS)
  rebook(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SlotChoiceDto, @CurrentUser() user: AuthUser) {
    return this.receiver.rebook(id, dto.slotId, 'staff', user.id);
  }
}
