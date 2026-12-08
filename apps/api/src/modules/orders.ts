import { Body, Controller, Delete, Get, Injectable, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Order, OrderChannel, OrderPaymentMode, OrderStatus, Prisma, PricingSource, RateBasis, Role, ServiceType } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { MAX_PAISE, PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, notFound } from '../common/errors';
import { capList } from '../common/list-cut';
import { PrismaService } from '../common/prisma.service';
import { ApprovalsService, answer } from './approvals';
import { orderIntakeRefusal, taxModeFor } from '../domain/channels';
import type { FareLine } from '../domain/fares';
import { PINCODE } from '../domain/service-area';
import { estimateRoadKm, financialYear, seriesNumber } from '../domain/eway';
import { lanePricePaise } from '../domain/money';
import { codAmountProblem } from '../domain/cod';
import { withSlotFee } from '../domain/slots';
import { CitiesService } from './cities';
import { HUB_CODE, HUB_CODE_MESSAGE, HubsService } from './hubs';
import { CURRENT_SLOT, SLOT_ID, SLOT_ID_MESSAGE, SlotsService, bookedSlotView } from './slots';
import { FaresService, checkHelpers, quoteTerms } from './fares';
import { SettingsService } from './settings';
import { BookingRulesService, StaffCancelDto } from './booking-rules';
import { lockOrder } from '../common/order-lock';
import { closeOpenOrder } from './order-close';
import { recordOrderEvent } from './webhooks';

/** Lane rates listed at once. */
const LANE_RATE_LIMIT = 500;

const STATE = /^[0-9]{2}$/;

class LaneRateDto {
  @IsUUID() customerId: string;
  @IsString() @MinLength(2) @MaxLength(80) originCity: string;
  @IsString() @MinLength(2) @MaxLength(80) destCity: string;
  @IsString() @MaxLength(40) vehicleType: string;
  @IsEnum(RateBasis) basis: RateBasis;
  @IsInt() @Min(1) @Max(MAX_PAISE) ratePaise: number;
  @IsDateString() validFrom: string;
  @IsOptional() @IsDateString() validTo?: string;
}
class LaneRateQuery {
  @IsOptional() @IsUUID() customerId?: string;
}

/** The pickup comes from the hub when the order names one; otherwise the address is required. A null hub code is no hub. */
export const NO_HUB = (o: { hubCode?: string | null }) => o.hubCode == null;

/** The drop comes from the receiving hub on a hub-to-hub transfer (PRD HUB-5); otherwise the address is required. */
export const NO_DROP_HUB = (o: { transferToHubCode?: string | null }) => o.transferToHubCode == null;

/** Refuses a pickup sent with a hub code: the pickup of an order or quote from a hub is the hub, so the two cannot disagree. */
export function hubOrPickup(pickupFields: readonly unknown[]): void {
  if (pickupFields.some((v) => v !== undefined)) {
    throw new DomainError('HUB_OR_PICKUP', 'Send hubCode or a pickup address, not both: the pickup of an order from a hub is the hub', 400);
  }
}

/** Order fields every channel sends. The customer and price come from the channel (staff pick them; a platform is tied to one customer). */
export class OrderFieldsDto {
  /** The customer's own code of the hub the order ships from (PRD HUB-4): the pickup is taken from the hub. */
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) hubCode?: string | null;
  /** The delivery slot, as the slots endpoint lists it; the order must ship from the slot's hub (PRD SLT-3). */
  @IsOptional() @Matches(SLOT_ID, { message: SLOT_ID_MESSAGE }) slotId?: string | null;
  /** The hold made on that slot during checkout; without one the order takes a place if the slot has room. */
  @IsOptional() @IsUUID() slotHoldId?: string | null;
  @ValidateIf(NO_HUB) @IsString() @MinLength(2) @MaxLength(160) pickupName: string;
  @ValidateIf(NO_HUB) @IsString() @MinLength(2) @MaxLength(300) pickupAddress: string;
  @ValidateIf(NO_HUB) @IsString() @MinLength(2) @MaxLength(80) pickupCity: string;
  @ValidateIf(NO_HUB) @Matches(STATE) pickupState: string;
  @IsOptional() @Matches(PINCODE, { message: 'pickupPincode must be a six-digit PIN code' }) pickupPincode?: string;
  @IsOptional() @IsLatitude() pickupLat?: number;
  @IsOptional() @IsLongitude() pickupLng?: number;
  @ValidateIf(NO_DROP_HUB) @IsString() @MinLength(2) @MaxLength(160) dropName: string;
  @ValidateIf(NO_DROP_HUB) @IsString() @MinLength(2) @MaxLength(300) dropAddress: string;
  @ValidateIf(NO_DROP_HUB) @IsString() @MinLength(2) @MaxLength(80) dropCity: string;
  @ValidateIf(NO_DROP_HUB) @Matches(STATE) dropState: string;
  @IsOptional() @Matches(PINCODE, { message: 'dropPincode must be a six-digit PIN code' }) dropPincode?: string;
  @IsOptional() @IsLatitude() dropLat?: number;
  @IsOptional() @IsLongitude() dropLng?: number;
  @IsOptional() @IsString() @Length(10, 15) consigneePhone?: string;
  @IsString() @MinLength(2) @MaxLength(160) material: string;
  @IsInt() @Min(1) @Max(80000) weightKg: number;
  @IsOptional() @IsInt() @Min(1) @Max(100000) packages?: number;
  /** Litres the goods take, for route planning by load space (PRD RTS-4); a 32 ft truck holds about 70,000. */
  @IsOptional() @IsInt() @Min(1) @Max(200_000) volumeL?: number;
  @IsOptional() @IsInt() @Min(0) @Max(2_000_000_000) declaredValueRupees?: number;
  @IsOptional() @IsBoolean() isHazmat?: boolean;
  @IsOptional() @IsBoolean() isOdc?: boolean;
  @IsString() @MaxLength(40) vehicleType: string;
  @IsDateString() reportingAt: string;
  @IsOptional() @IsDateString() expectedDeliveryAt?: string;
  @IsOptional() @IsInt() @Min(1) @Max(6000) distanceKm?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  /** Defaults to intercity full truck load, the only type release 0 sold. */
  @IsOptional() @IsEnum(ServiceType) serviceType?: ServiceType;
  /** Loading or unloading helpers; priced by the fare rule, at most `fares.maxHelpers` (20 is only the field's sanity cap). */
  @IsOptional() @IsInt() @Min(0) @Max(20) helpers?: number;
  /** A quote to book on: the order keeps its price if it is unused, unexpired and for the same trip (PRD FARE-2). */
  @IsOptional() @IsUUID() quoteId?: string;
  /** Cash on delivery: the goods' value the driver takes from the receiver for the sender, in paise (PRD BKG-13). */
  @IsOptional() @IsInt() @Min(0) @Max(MAX_PAISE) codPaise?: number;
  /** The receiver pays the fare at the drop, in cash or by UPI (PRD BKG-14). The order is then a cash order. */
  @IsOptional() @IsBoolean() fareAtDrop?: boolean;
  /**
   * A reverse pickup (PRD RTS-9): with hubCode, the goods are collected at the address sent as the drop (a return, an
   * exchange) and brought to the hub; the slot is when they are collected. Nothing is taken at the door.
   */
  @IsOptional() @IsBoolean() toHub?: boolean;
  /**
   * A hub-to-hub transfer (PRD HUB-5): with hubCode, the goods go from that hub to this other hub of the same customer
   * (stock replenishment). The drop is taken from the receiving hub, and its proof-of-delivery code goes to the hub's
   * contact phone. No slot, and nothing is taken at the door.
   */
  @IsOptional() @Matches(HUB_CODE, { message: HUB_CODE_MESSAGE }) transferToHubCode?: string | null;
}

class CreateOrderDto extends OrderFieldsDto {
  @IsUUID() customerId: string;
  /** Leave empty to price from a quote, the customer's rate card or the fare rules, as the console channel allows. */
  @IsOptional() @IsInt() @Min(1) @Max(MAX_PAISE) pricePaise?: number;
  /** CREDIT (invoiced, the default) or CASH (the driver collects it, PRD PAY-1). ONLINE is for app bookings only. */
  @IsOptional() @IsIn([OrderPaymentMode.CREDIT, OrderPaymentMode.CASH]) paymentMode?: OrderPaymentMode;
}

export type NewOrderInput = OrderFieldsDto & { customerId: string; pricePaise?: number; paymentMode?: OrderPaymentMode };

/** Who is creating the order and through which channel (PRD CHN-2). */
export interface OrderSource {
  channel: OrderChannel;
  /** Staff user id, or the API client id for API orders. */
  createdById: string;
  apiClientId?: string;
  externalRef?: string;
  externalRequestHash?: string;
  /** Runs in the order's own transaction, after it is created (the booking app adds liability and earlier cancellations). */
  onCreate?: (tx: Prisma.TransactionClient, order: Order) => Promise<unknown>;
}
class OrderQuery extends PageQuery {
  @IsOptional() @IsEnum(OrderStatus) status?: OrderStatus;
  @IsOptional() @IsEnum(OrderChannel) channel?: OrderChannel;
  @IsOptional() @IsUUID() customerId?: string;
  @IsOptional() @IsString() @MaxLength(60) q?: string;
}
class QuoteQuery {
  @IsUUID() customerId: string;
  @IsString() originCity: string;
  @IsString() destCity: string;
  @IsString() vehicleType: string;
  @Type(() => Number) @IsInt() @Min(1) weightKg: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) distanceKm?: number;
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly cities: CitiesService,
    private readonly fares: FaresService,
    private readonly hubs: HubsService,
    private readonly slots: SlotsService,
  ) {}

  async quote(q: QuoteQuery) {
    const rate = await this.fares.findRate(q.customerId, q.originCity, q.destCity, q.vehicleType, new Date());
    if (!rate) return { found: false as const };
    return { found: true as const, rate, pricePaise: lanePricePaise(rate.basis, rate.ratePaise, q.weightKg, q.distanceKm ?? null) };
  }

  async create(input: NewOrderInput, source: OrderSource) {
    const { dto, hubId, transferToHubId = null } = await this.withHub(input);
    const serviceType = dto.serviceType ?? ServiceType.INTERCITY_FTL;
    const settings = await this.settings.get();
    const refusal = orderIntakeRefusal(settings, source.channel, serviceType);
    if (refusal) throw new DomainError(refusal.code, refusal.message, refusal.code === 'CHANNEL_CLOSED' ? 403 : 422);

    const [customer, type] = await Promise.all([
      this.prisma.party.findUnique({ where: { id: dto.customerId } }),
      this.prisma.vehicleType.findUnique({ where: { code: dto.vehicleType } }),
    ]);
    if (!customer || !customer.roles.includes('CUSTOMER')) throw new DomainError('BAD_CUSTOMER', 'Customer not found');
    if (customer.status !== 'ACTIVE') throw new DomainError('CUSTOMER_INACTIVE', `Customer is ${customer.status}`);
    if (!type) throw new DomainError('BAD_VEHICLE_TYPE', `Unknown vehicle type "${dto.vehicleType}"`);
    if (!type.active || !type.serviceTypes.includes(serviceType)) {
      throw new DomainError('VEHICLE_NOT_OFFERED', `A ${type.name} is not offered for this service type`);
    }
    if (dto.weightKg > type.payloadKg) {
      throw new DomainError('OVER_CAPACITY', `${dto.weightKg} kg is more than a ${type.name} can carry (${type.payloadKg} kg)`);
    }
    const reportingAt = new Date(dto.reportingAt);
    const slot = await this.slotOf(dto, hubId, reportingAt);
    // An order in a slot is expected by the slot's end unless it says otherwise.
    const expectedDeliveryAt = dto.expectedDeliveryAt ? new Date(dto.expectedDeliveryAt) : (slot?.endsAt ?? null);
    if (expectedDeliveryAt && expectedDeliveryAt <= reportingAt) throw new DomainError('BAD_DATES', 'Expected delivery must be after reporting time', 400);

    let consigneePhone: string | undefined;
    if (dto.consigneePhone) {
      const n = normalisePhone(dto.consigneePhone);
      if (!n) throw new DomainError('BAD_PHONE', 'Consignee phone is not a valid mobile number', 400);
      consigneePhone = n;
    }

    this.fares.checkDistance(dto.distanceKm, { lat: dto.pickupLat, lng: dto.pickupLng }, { lat: dto.dropLat, lng: dto.dropLng });
    const place = await this.sameCity(dto, serviceType);
    // The customer's address: where a hub's order is delivered, or where a reverse pickup is collected.
    const away = dto.toHub ? { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng } : { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng };
    // A transfer goes to another of the customer's hubs, not to an address in the sending hub's area.
    if (hubId && !transferToHubId && place.cityId && !(await this.hubs.serves(hubId, away))) {
      throw new DomainError('HUB_DOES_NOT_SERVE', `The hub "${dto.hubCode}" does not serve this address: choose a hub that serves it (GET hubs/lookup)`);
    }
    const hasCoords = [dto.pickupLat, dto.pickupLng, dto.dropLat, dto.dropLng].every((v) => typeof v === 'number');
    const distanceKm = dto.distanceKm ?? (hasCoords ? estimateRoadKm(settings.routing.roadFactorBp, dto.pickupLat!, dto.pickupLng!, dto.dropLat!, dto.dropLng!) : null);

    const helpers = dto.helpers ?? 0;
    checkHelpers(helpers, settings.fares.maxHelpers);
    const pickup = { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng };
    const drop = { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng };
    const trip = { serviceType, cityId: place.cityId, pickupCity: place.pickupCity, dropCity: place.dropCity, pickup, drop, weightKg: dto.weightKg, helpers, distanceKm: dto.distanceKm ?? null };
    const apiClientId = source.apiClientId ?? null;

    let price: { pricePaise: number; pricing: PricingSource; fareLines: FareLine[] | null; fareRuleId: string | null };
    if (dto.quoteId) {
      if (dto.pricePaise != null) throw new DomainError('BAD_REQUEST', 'Send a quote or a price, not both', 400);
      const quote = await this.fares.checkQuote(dto.quoteId, { customerId: dto.customerId, apiClientId, channel: source.channel }, quoteTerms({ ...trip, vehicleType: dto.vehicleType }), reportingAt);
      price = { pricePaise: quote.totalPaise, pricing: quote.pricing, fareLines: quote.lines as unknown as FareLine[], fareRuleId: quote.fareRuleId };
    } else if (dto.pricePaise != null) {
      price = { pricePaise: dto.pricePaise, pricing: PricingSource.MANUAL, fareLines: null, fareRuleId: null };
    } else {
      const outcome = await this.fares.price({ ...trip, channel: source.channel, customerId: dto.customerId, vehicle: type, at: reportingAt });
      if (!outcome.ok) {
        throw outcome.code === 'DISTANCE_REQUIRED'
          ? new DomainError('DISTANCE_REQUIRED', 'This price is worked out from the distance: enter it, or coordinates for both ends')
          : new DomainError('NO_RATE', 'No rate card price or fare for this customer, trip and vehicle type. Enter a price or add a rate.');
      }
      const p = outcome.priced;
      price = { pricePaise: p.totalPaise, pricing: p.pricing, fareLines: p.lines, fareRuleId: p.fareRuleId };
    }
    // The slot's delivery fee, as a fare line of its own (PRD SLT-5); fixed now, kept if the order later moves.
    if (slot) price = { ...price, ...withSlotFee(price, slot.feePaise) } as typeof price;
    if (price.pricePaise > MAX_PAISE) throw new DomainError('PRICE_TOO_LARGE', 'Computed price is out of range');
    const pricePaise = price.pricePaise;
    const { paymentMode, codPaise } = this.doorTerms(dto, settings.cash.codMaxPaise);

    return this.prisma.$transaction(async (tx) => {
      const fy = financialYear(new Date());
      const orderNo = seriesNumber('ORD', fy, await this.prisma.nextCounter(tx, `ORD/${fy}`));
      const order = await tx.order.create({
        data: {
          orderNo, customerId: dto.customerId,
          pickupName: dto.pickupName, pickupAddress: place.pickupAddress, pickupCity: place.pickupCity, pickupState: dto.pickupState,
          pickupPincode: dto.pickupPincode, pickupLat: dto.pickupLat, pickupLng: dto.pickupLng,
          dropName: dto.dropName, dropAddress: place.dropAddress, dropCity: place.dropCity, dropState: dto.dropState,
          dropPincode: dto.dropPincode, dropLat: dto.dropLat, dropLng: dto.dropLng, consigneePhone,
          material: dto.material, weightKg: dto.weightKg, packages: dto.packages, volumeL: dto.volumeL ?? null, declaredValueRupees: dto.declaredValueRupees ?? 0,
          isHazmat: dto.isHazmat ?? false, isOdc: dto.isOdc ?? false, vehicleType: dto.vehicleType,
          reportingAt, expectedDeliveryAt, distanceKm, pricePaise, notes: dto.notes,
          pricing: price.pricing, fareLines: (price.fareLines ?? undefined) as Prisma.InputJsonValue | undefined, fareRuleId: price.fareRuleId,
          quoteId: dto.quoteId, helpers, taxMode: taxModeFor(settings, serviceType, !!customer.gstin), ownGoods: customer.ownStore, paymentMode, codPaise, fareAtDrop: dto.fareAtDrop === true, toHub: dto.toHub === true, transferToHubId,
          channel: source.channel, serviceType, cityId: place.cityId, hubId, apiClientId: source.apiClientId, externalRef: source.externalRef,
          externalRequestHash: source.externalRequestHash, createdById: source.createdById,
        },
      });
      if (dto.quoteId) await this.fares.claimQuote(tx, dto.quoteId, order.id);
      if (slot) await this.slots.confirm(tx, { slot, orderId: order.id, customerId: dto.customerId, apiClientId, holdId: dto.slotHoldId, enforceCutoff: true });
      if (source.onCreate) await source.onCreate(tx, order);
      await recordOrderEvent(tx, order.id, 'order.created', {}, true);
      return order;
    });
  }

  /**
   * What is taken at the drop (PRD BKG-13, BKG-14): the goods' value for the sender, up to `cash.codMaxPaise`, and the
   * fare when the receiver pays it, which makes the order a cash order (a credit or online order is paid otherwise).
   */
  private doorTerms(dto: NewOrderInput, codMaxPaise: number): { paymentMode: OrderPaymentMode; codPaise: number } {
    const codPaise = dto.codPaise ?? 0;
    if (dto.toHub && (codPaise > 0 || dto.fareAtDrop)) {
      throw new DomainError('REVERSE_PICKUP_NO_DOOR_PAYMENT', 'Nothing is taken at the door of a reverse pickup: leave out codPaise and fareAtDrop', 400);
    }
    if (dto.transferToHubCode != null && (codPaise > 0 || dto.fareAtDrop)) {
      throw new DomainError('TRANSFER_NO_DOOR_PAYMENT', 'Nothing is taken at the receiving hub of a transfer: leave out codPaise and fareAtDrop', 400);
    }
    const problem = codAmountProblem(codPaise, codMaxPaise);
    if (problem) throw new DomainError('COD_TOO_LARGE', problem);
    if (!dto.fareAtDrop) return { paymentMode: dto.paymentMode ?? OrderPaymentMode.CREDIT, codPaise };
    if (dto.paymentMode && dto.paymentMode !== OrderPaymentMode.CASH) {
      throw new DomainError('FARE_AT_DROP_IS_CASH', 'When the receiver pays the fare at the drop, the order is paid in cash (or UPI) to the driver: leave paymentMode out or send CASH', 400);
    }
    return { paymentMode: OrderPaymentMode.CASH, codPaise };
  }

  /** The delivery slot an order names: at the hub it ships from, and not ending before the pickup (PRD SLT-3). */
  private async slotOf(dto: NewOrderInput, hubId: string | null, reportingAt: Date) {
    if (dto.slotId == null) {
      if (dto.slotHoldId != null) throw new DomainError('BAD_REQUEST', 'Send slotId with slotHoldId: the hold is for that slot', 400);
      return null;
    }
    const slot = await this.slots.forOrder(dto.slotId, hubId);
    if (reportingAt >= slot.endsAt) throw new DomainError('SLOT_BEFORE_PICKUP', 'That slot ends before the goods are picked up: choose a later slot or an earlier reporting time');
    return slot;
  }

  /**
   * An order that names a hub ships from it: its pickup is the hub's, never also an address sent with it, so the two
   * cannot disagree. Returns a new input; the one given is not changed.
   */
  private async withHub(dto: NewOrderInput): Promise<{ dto: NewOrderInput; hubId: string | null; transferToHubId?: string }> {
    if (dto.hubCode == null) {
      if (dto.toHub) throw new DomainError('REVERSE_PICKUP_NEEDS_HUB', 'A reverse pickup is brought to a hub: send hubCode', 400);
      if (dto.transferToHubCode != null) throw new DomainError('TRANSFER_NEEDS_HUB', 'A transfer goes from one of your hubs: send hubCode with transferToHubCode', 400);
      return { dto, hubId: null };
    }
    hubOrPickup([dto.pickupName, dto.pickupAddress, dto.pickupCity, dto.pickupState, dto.pickupPincode, dto.pickupLat, dto.pickupLng]);
    const hub = await this.hubs.forOrder(dto.customerId, dto.hubCode, dto.vehicleType);
    const atHub = { name: hub.name, address: hub.addressLine, city: hub.city.name, state: hub.city.stateCode, pincode: hub.pincode, lat: hub.lat, lng: hub.lng };
    if (dto.transferToHubCode != null) return this.asTransfer(dto, hub.id, atHub);
    if (dto.toHub) {
      // A reverse pickup (L36): collected at the address sent, delivered to the hub.
      return {
        hubId: hub.id,
        dto: {
          ...dto, pickupName: dto.dropName, pickupAddress: dto.dropAddress, pickupCity: dto.dropCity, pickupState: dto.dropState,
          pickupPincode: dto.dropPincode, pickupLat: dto.dropLat, pickupLng: dto.dropLng,
          dropName: atHub.name, dropAddress: atHub.address, dropCity: atHub.city, dropState: atHub.state, dropPincode: atHub.pincode, dropLat: atHub.lat, dropLng: atHub.lng,
        },
      };
    }
    return {
      hubId: hub.id,
      dto: {
        ...dto, pickupName: atHub.name, pickupAddress: atHub.address, pickupCity: atHub.city, pickupState: atHub.state,
        pickupPincode: atHub.pincode, pickupLat: atHub.lat, pickupLng: atHub.lng,
      },
    };
  }

  /** A hub-to-hub transfer (PRD HUB-5): from the hub to another active hub of the same customer, dropped at that hub. */
  private async asTransfer(dto: NewOrderInput, hubId: string, atHub: { name: string; address: string; city: string; state: string; pincode: string; lat: number; lng: number }) {
    if (dto.toHub) throw new DomainError('TRANSFER_OR_RETURN', 'An order is a transfer to another hub or a reverse pickup, not both', 400);
    if (dto.slotId != null) throw new DomainError('TRANSFER_NO_SLOT', 'A transfer between hubs has no delivery slot: leave out slotId', 400);
    if ([dto.dropName, dto.dropAddress, dto.dropCity, dto.dropState, dto.dropPincode, dto.dropLat, dto.dropLng].some((v) => v !== undefined)) {
      throw new DomainError('TRANSFER_OR_DROP', 'Send transferToHubCode or a drop address, not both: a transfer is dropped at the receiving hub', 400);
    }
    // The receiving hub unloads it: the vehicle must be one it takes.
    const to = await this.hubs.forOrder(dto.customerId, dto.transferToHubCode!, dto.vehicleType);
    if (to.id === hubId) throw new DomainError('SAME_HUB', 'A transfer goes to another hub: the two hub codes are the same', 400);
    return {
      hubId, transferToHubId: to.id,
      dto: {
        ...dto, pickupName: atHub.name, pickupAddress: atHub.address, pickupCity: atHub.city, pickupState: atHub.state,
        pickupPincode: atHub.pincode, pickupLat: atHub.lat, pickupLng: atHub.lng,
        dropName: to.name, dropAddress: to.addressLine, dropCity: to.city.name, dropState: to.city.stateCode, dropPincode: to.pincode, dropLat: to.lat, dropLng: to.lng,
        // The receiving hub signs for the goods: its proof-of-delivery code goes to its contact phone.
        consigneePhone: dto.consigneePhone ?? to.contactPhone ?? undefined,
      },
    };
  }

  /**
   * A same-city order must have both ends in one city's zones (PRD SVC-2), on every channel. Its lane is then that
   * city's name whatever the address calls its locality ("Bangalore", a suburb), so it prices like its quote; the
   * address's own city text is kept at the end of the address. Intercity orders keep what was sent.
   */
  private async sameCity(dto: NewOrderInput, serviceType: ServiceType) {
    const sent = {
      cityId: null as string | null,
      pickupCity: dto.pickupCity.trim(), dropCity: dto.dropCity.trim(), pickupAddress: dto.pickupAddress, dropAddress: dto.dropAddress,
    };
    if (serviceType === ServiceType.INTERCITY_FTL) return sent;
    const served = await this.cities.resolveTrip(
      { pincode: dto.pickupPincode, lat: dto.pickupLat, lng: dto.pickupLng },
      { pincode: dto.dropPincode, lat: dto.dropLat, lng: dto.dropLng },
    );
    if (!served.ok) throw new DomainError(served.code, served.message);
    const name = served.city.name;
    const withCity = (address: string, city: string) =>
      city.toLowerCase() === name.toLowerCase() ? address : `${address}, ${city}`.slice(0, 300);
    return {
      cityId: served.city.id, pickupCity: name, dropCity: name,
      pickupAddress: withCity(dto.pickupAddress, sent.pickupCity), dropAddress: withCity(dto.dropAddress, sent.dropCity),
    };
  }

  async list(q: OrderQuery) {
    const where: Prisma.OrderWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.customerId ? { customerId: q.customerId } : {}),
      ...(q.q ? { OR: [{ orderNo: { contains: q.q, mode: 'insensitive' } }, { pickupCity: { contains: q.q, mode: 'insensitive' } }, { dropCity: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.order.findMany({ where, include: { customer: { select: { id: true, name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.order.count({ where }),
    ]);
    return { items, total };
  }

  async get(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, name: true, gstin: true, gstMode: true } },
        offers: { include: { supplier: { select: { id: true, name: true } }, vehicle: { select: { id: true, regNo: true } } }, orderBy: { createdAt: 'desc' } },
        trips: { select: { id: true, tripNo: true, status: true }, orderBy: { createdAt: 'desc' } },
        hub: { select: { id: true, code: true, name: true, kind: true } },
        slotBookings: CURRENT_SLOT,
        route: { select: { id: true, routeNo: true, date: true } },
        codCollection: { select: { amountPaise: true, mode: true, reference: true, collectedAt: true, outstandingPaise: true, remittance: { select: { id: true, remittanceNo: true, status: true } } } },
      },
    });
    if (!order) throw notFound('Order');
    const { slotBookings, ...rest } = order;
    return { ...rest, slot: slotBookings[0] ? bookedSlotView(slotBookings[0]) : null };
  }

  /**
   * Cancels an open order for the platform that booked it, closing it as staff and customers do (offers and searches
   * stopped, a planned route's stops dropped, the platform told by webhook).
   */
  async cancel(id: string, actorId: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockOrder(tx, id);
      await closeOpenOrder(tx, id, actorId, 'Only an open order with no vehicle assigned can be cancelled. Cancel the trip first.');
    });
    return this.get(id);
  }
}

@Controller()
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly prisma: PrismaService,
    private readonly rules: BookingRulesService,
    private readonly approvals: ApprovalsService,
  ) {}

  /** A customer's contract rate; added and removed through ApprovalsService when the approvals settings say so (task L45). */
  @Post('lane-rates')
  @Roles(Role.ADMIN, Role.OPS, Role.FINANCE)
  async createRate(@Body() dto: LaneRateDto, @CurrentUser() user: AuthUser) {
    if (dto.validTo && new Date(dto.validTo) < new Date(dto.validFrom)) throw new DomainError('BAD_DATES', 'validTo is before validFrom', 400);
    const customer = await this.prisma.party.findUnique({ where: { id: dto.customerId }, select: { name: true } });
    if (!customer) throw notFound('Customer');
    const payload = { ...dto, originCity: dto.originCity.trim(), destCity: dto.destCity.trim() };
    const summary = `New lane rate for ${customer.name}: ${payload.originCity} to ${payload.destCity}, ${dto.vehicleType}, Rs ${(dto.ratePaise / 100).toFixed(2)} ${dto.basis}, from ${dto.validFrom.slice(0, 10)}`;
    return answer(await this.approvals.submit({ kind: 'LANE_RATE_ADD', targetId: null, summary, payload }, user));
  }

  @Get('lane-rates')
  async listRates(@Query() q: LaneRateQuery) {
    // Newest first; an answer cut at the limit says so (X-List-Cut).
    const rows = await this.prisma.laneRate.findMany({
      where: q.customerId ? { customerId: q.customerId } : {},
      include: { customer: { select: { id: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: LANE_RATE_LIMIT + 1,
    });
    return capList(rows, LANE_RATE_LIMIT);
  }

  @Delete('lane-rates/:id')
  @Roles(Role.ADMIN, Role.FINANCE)
  async deleteRate(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const rate = await this.prisma.laneRate.findUnique({ where: { id }, include: { customer: { select: { name: true } } } });
    if (!rate) throw notFound('Lane rate');
    const summary = `Remove lane rate for ${rate.customer.name}: ${rate.originCity} to ${rate.destCity}, ${rate.vehicleType}, Rs ${(rate.ratePaise / 100).toFixed(2)} ${rate.basis}`;
    const out = await this.approvals.submit({ kind: 'LANE_RATE_REMOVE', targetId: id, summary, payload: { customerId: rate.customerId } }, user);
    return 'pending' in out ? answer(out) : { ok: true };
  }

  @Get('lane-rates/quote')
  quote(@Query() q: QuoteQuery) {
    return this.orders.quote(q);
  }

  @Post('orders')
  @Roles(Role.ADMIN, Role.OPS)
  create(@Body() dto: CreateOrderDto, @CurrentUser() user: AuthUser) {
    return this.orders.create(dto, { channel: OrderChannel.CONSOLE, createdById: user.id });
  }

  @Get('orders')
  list(@Query() q: OrderQuery) {
    return this.orders.list(q);
  }

  @Get('orders/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(id);
  }

  /** An app booking cancelled by staff credits the customer, or charges them if they asked for it (PRD FARE-5). */
  @Post('orders/:id/cancel')
  @Roles(Role.ADMIN, Role.OPS)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StaffCancelDto, @CurrentUser() user: AuthUser) {
    const adjustment = await this.rules.cancelByStaff(id, dto, user);
    return { ...(await this.orders.get(id)), adjustment };
  }
}
