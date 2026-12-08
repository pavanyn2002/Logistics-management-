import { Body, Controller, Get, Inject, Injectable, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { GstMode, Party, PartyKind, PartyRole, Prisma, RecordStatus, Role, TdsCategory } from '@prisma/client';
import { ArrayNotEmpty, IsArray, IsBoolean, IsDateString, IsEmail, IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { AnyUser, AuthUser, CurrentUser, Roles, isStaff } from '../common/auth';
import { encryptField } from '../common/crypto';
import { OptionalOnUpdate, PageQuery, normalisePhone, paging } from '../common/dto';
import { DomainError, forbidden, notFound } from '../common/errors';
import { PrismaService } from '../common/prisma.service';
import { AppConfig, CONFIG } from '../config';
import { CONSENT_PURPOSES, consentProblem } from '../domain/consent-texts';
import { LANGUAGES } from '../domain/languages';
import { ACTIVE_TRIP_STATUSES } from '../domain/trip-state';
import { bankChange, bankSummary } from '../domain/approvals';
import { ApprovalsService, ChangeView } from './approvals';
import { PresenceService } from './presence';
import { PushService } from './push';

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

class PartyFields {
  @OptionalOnUpdate() @IsString() @MinLength(2) @MaxLength(160) name?: string;
  @IsOptional() @IsString() @Length(10, 15) phone?: string;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string;
  @IsOptional() @IsString() @MaxLength(300) addressLine?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Matches(/^[0-9]{2}$/, { message: 'stateCode must be the 2-digit GST state code' }) stateCode?: string;
  @IsOptional() @Matches(PAN_RE, { message: 'pan is not a valid PAN' }) pan?: string;
  @IsOptional() @Matches(GSTIN_RE, { message: 'gstin is not a valid GSTIN' }) gstin?: string;
  @IsOptional() @IsEnum(GstMode) gstMode?: GstMode;
  @IsOptional() @IsEnum(TdsCategory) tdsCategory?: TdsCategory;
  @IsOptional() @IsBoolean() tdsExempt?: boolean;
  @IsOptional() @IsDateString() tdsDeclarationValidUntil?: string;
  @IsOptional() @IsString() @MaxLength(40) udyamNumber?: string;
  @IsOptional() @Matches(/^[0-9]{6,18}$/, { message: 'bankAccount must be 6 to 18 digits' }) bankAccount?: string;
  @IsOptional() @Matches(IFSC_RE, { message: 'bankIfsc is not a valid IFSC' }) bankIfsc?: string;
  @IsOptional() @IsString() @MaxLength(80) upiId?: string;
  @IsOptional() @Matches(/^[0-9]{4}$/, { message: 'aadhaarLast4 must be the last 4 digits only' }) aadhaarLast4?: string;
  /** The e-Shram Universal Account Number (PRD GIG-1). */
  @IsOptional() @Matches(/^[0-9]{12}$/, { message: 'eshramUan must be the 12-digit UAN' }) eshramUan?: string;
  /** The ID the State gives a platform worker (Karnataka: from the Board's registration). */
  @IsOptional() @Matches(/^[A-Za-z0-9/-]{3,40}$/, { message: 'stateWorkerId is 3 to 40 letters, digits, / or -' }) stateWorkerId?: string;
  /** null: the install's default language. */
  @IsOptional() @IsIn([...LANGUAGES]) preferredLanguage?: string | null;
  @IsOptional() @IsUUID() parentId?: string;
}

class CreatePartyDto extends PartyFields {
  static readonly creating = true;
  @IsEnum(PartyKind) kind: PartyKind;
  @IsArray() @ArrayNotEmpty() @IsEnum(PartyRole, { each: true }) roles: PartyRole[];
  declare name: string;
}
class UpdatePartyDto extends PartyFields {}

class StatusDto {
  @IsEnum(RecordStatus) status: RecordStatus;
}
class PartyQuery extends PageQuery {
  @IsOptional() @IsEnum(PartyRole) role?: PartyRole;
  @IsOptional() @IsEnum(RecordStatus) status?: RecordStatus;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsUUID() parentId?: string;
}
class ConsentDto {
  /** Booking terms are agreed by the customer in the app, not recorded by staff. */
  @IsIn(CONSENT_PURPOSES.filter((p) => p !== 'BOOKING_TERMS')) purpose: string;
  @IsString() @MaxLength(20) textVersion: string;
  @IsIn([...LANGUAGES]) language: string;
}

/** Never send encrypted or full account numbers to clients. */
export function presentParty<T extends Party>(p: T) {
  const { bankAccountEnc, ...rest } = p;
  void bankAccountEnc;
  return rest;
}

@Injectable()
export class PartiesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly presence: PresenceService,
    private readonly approvals: ApprovalsService,
  ) {}

  /**
   * Bank details go through ApprovalsService (task L45): applied at once, or kept for a second person when the approvals
   * settings say so. Returns the pending request, if any. Runs in the caller's transaction.
   */
  private async bank(tx: Prisma.TransactionClient, party: { id: string; name: string; bankIfsc: string | null; upiId: string | null }, dto: PartyFields, user: AuthUser): Promise<ChangeView | null> {
    const change = bankChange(party, dto);
    if (!Object.keys(change).length) return null;
    const { bankAccount, ...clear } = change;
    const out = await this.approvals.submit({
      kind: 'PARTY_BANK', targetId: party.id, summary: bankSummary(party.name, change),
      payload: { ...clear, ...(bankAccount ? { bankAccountLast4: bankAccount.slice(-4) } : {}) },
      secretEnc: bankAccount ? encryptField(bankAccount, this.config.dataKey) : null,
    }, user, tx);
    return 'pending' in out ? out.pending : null;
  }

  private fields(dto: PartyFields): Prisma.PartyUncheckedUpdateInput {
    let phone: string | undefined;
    if (dto.phone !== undefined) {
      const n = normalisePhone(dto.phone);
      if (!n) throw new DomainError('BAD_PHONE', 'Enter a valid 10-digit mobile number', 400);
      phone = n;
    }
    return {
      name: dto.name?.trim(),
      phone,
      email: dto.email?.trim().toLowerCase(),
      addressLine: dto.addressLine,
      city: dto.city?.trim(),
      stateCode: dto.stateCode,
      pan: dto.pan,
      gstin: dto.gstin,
      gstMode: dto.gstMode,
      tdsCategory: dto.tdsCategory,
      tdsExempt: dto.tdsExempt,
      tdsDeclarationValidUntil: dto.tdsDeclarationValidUntil ? new Date(dto.tdsDeclarationValidUntil) : undefined,
      udyamNumber: dto.udyamNumber,
      aadhaarLast4: dto.aadhaarLast4,
      eshramUan: dto.eshramUan,
      stateWorkerId: dto.stateWorkerId,
      preferredLanguage: dto.preferredLanguage,
      parentId: dto.parentId,
      // Bank details (account, IFSC, UPI id) are applied by bank(), under maker-checker.
    };
  }

  async create(dto: CreatePartyDto, user: AuthUser) {
    const data = this.fields(dto) as Prisma.PartyUncheckedCreateInput;
    const needsLogin = dto.roles.some((r) => r === 'DRIVER' || r === 'AGENCY' || r === 'OWNER');
    if (needsLogin && !data.phone) throw new DomainError('PHONE_REQUIRED', 'A mobile number is required for drivers, owners and agencies', 400);
    if (dto.parentId) {
      const parent = await this.prisma.party.findUnique({ where: { id: dto.parentId } });
      if (!parent || !parent.roles.some((r) => r === 'AGENCY' || r === 'OWNER')) {
        throw new DomainError('BAD_PARENT', 'parentId must be an agency or owner');
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const party = await tx.party.create({ data: { ...data, kind: dto.kind, roles: dto.roles, name: dto.name.trim() } });
      if (needsLogin && party.phone) {
        const taken = await tx.user.findUnique({ where: { phone: party.phone } });
        if (taken) throw new DomainError('PHONE_IN_USE', 'This mobile number already has a login', 409);
        // Agencies and owners manage a fleet; a pure driver only sees their own trips.
        const role = dto.roles.some((r) => r === 'AGENCY' || r === 'OWNER') ? Role.SUPPLIER : Role.DRIVER;
        await tx.user.create({ data: { phone: party.phone, name: party.name, role, partyId: party.id } });
      }
      const pendingChange = await this.bank(tx, party, dto, user);
      return { ...presentParty(await tx.party.findUniqueOrThrow({ where: { id: party.id } })), pendingChange };
    });
  }

  async list(q: PartyQuery) {
    const where: Prisma.PartyWhereInput = {
      ...(q.role ? { roles: { has: q.role } } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.parentId ? { parentId: q.parentId } : {}),
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q } }, { gstin: { contains: q.q.toUpperCase() } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.party.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...paging(q) }),
      this.prisma.party.count({ where }),
    ]);
    return { items: items.map(presentParty), total };
  }

  async get(id: string, user: AuthUser) {
    const party = await this.prisma.party.findUnique({ where: { id }, include: { documents: { orderBy: { createdAt: 'desc' } }, consents: true } });
    if (!party) throw notFound('Party');
    if (!isStaff(user) && party.id !== user.partyId && party.parentId !== user.partyId) throw forbidden();
    return presentParty(party);
  }

  async update(id: string, dto: UpdatePartyDto, user: AuthUser) {
    const existing = await this.prisma.party.findUnique({ where: { id } });
    if (!existing) throw notFound('Party');
    const data = this.fields(dto);
    return this.prisma.$transaction(async (tx) => {
      const party = await tx.party.update({ where: { id }, data });
      if (typeof data.phone === 'string' && data.phone !== existing.phone) {
        await tx.user.updateMany({ where: { partyId: id }, data: { phone: data.phone } });
      }
      if (dto.preferredLanguage !== undefined && party.kind === 'PERSON') {
        await tx.user.updateMany({ where: { partyId: id }, data: { language: party.preferredLanguage } });
      }
      const pendingChange = await this.bank(tx, party, dto, user);
      return { ...presentParty(await tx.party.findUniqueOrThrow({ where: { id } })), pendingChange };
    });
  }

  async setStatus(id: string, status: RecordStatus) {
    const party = await this.prisma.party.update({ where: { id }, data: { status } });
    if (status === 'SUSPENDED') {
      const users = await this.prisma.user.findMany({ where: { partyId: id }, select: { id: true } });
      await this.prisma.refreshToken.updateMany({ where: { userId: { in: users.map((u) => u.id) }, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    // Suspending closes every login still open and marks it; leaving suspension reopens only the marked ones, so a
    // login staff switched off on its own stays off.
    if (status === 'SUSPENDED') await this.prisma.user.updateMany({ where: { partyId: id, active: true }, data: { active: false, suspendedWithParty: true } });
    else await this.prisma.user.updateMany({ where: { partyId: id, suspendedWithParty: true }, data: { active: true, suspendedWithParty: false } });
    // A suspended driver is offered nothing more.
    if (status === 'SUSPENDED') await this.presence.takePartyOffline(id, 'SUSPENDED');
    return presentParty(party);
  }

  /**
   * A status set by staff by hand. A platform driver is deactivated by a notice on a listed ground and reinstated by
   * closing it (PRD GIG-2; Karnataka gig-worker Act 2025, s.14; src/modules/gig.ts).
   */
  async setStatusByStaff(id: string, status: RecordStatus) {
    const party = await this.prisma.party.findUnique({ where: { id }, select: { roles: true, status: true, erasedAt: true, employment: true } });
    if (!party) throw notFound('Party');
    if (party.erasedAt && status !== 'SUSPENDED') throw new DomainError('ERASED', 'This record was erased and cannot be made active again', 409);
    // The notice rules are the gig-worker law's; an employed driver's status follows their employment (PRD FLT-1).
    if (party.roles.includes('DRIVER') && party.employment === 'GIG') {
      // Moving an active driver back to pending would stop their work as surely as a suspension.
      if (status === 'SUSPENDED' || (status === 'PENDING' && party.status === 'ACTIVE')) {
        throw new DomainError('DEACTIVATION_NEEDED', 'Deactivate a driver with a notice on a listed ground (at once only for harm to people)', 422);
      }
      if (await this.prisma.deactivation.count({ where: { partyId: id, status: 'IN_EFFECT' } })) {
        throw new DomainError('DEACTIVATION_IN_EFFECT', 'Withdraw the deactivation or decide the appeal to reinstate this driver', 409);
      }
    }
    return this.setStatus(id, status);
  }

  async addConsent(id: string, dto: ConsentDto, userId: string) {
    const problem = consentProblem(dto.purpose, dto.textVersion);
    if (problem) throw new DomainError('UNKNOWN_CONSENT_TEXT', problem);
    if (!(await this.prisma.party.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Party');
    return this.prisma.consent.create({ data: { partyId: id, purpose: dto.purpose, textVersion: dto.textVersion, language: dto.language, capturedById: userId } });
  }

  async withdrawConsent(id: string, consentId: string) {
    const c = await this.prisma.consent.findFirst({ where: { id: consentId, partyId: id } });
    if (!c) throw notFound('Consent');
    return this.prisma.consent.update({ where: { id: consentId }, data: { withdrawnAt: new Date() } });
  }

  /** Everything we hold about a person, for a data-access request. */
  async exportData(id: string) {
    const party = await this.prisma.party.findUnique({ where: { id }, include: { documents: true, consents: true, vehicles: true } });
    if (!party) throw notFound('Party');
    const [driverTrips, supplyTrips, logins, orders, cashCollections, cashDeposits, presence, driverOffers, hubs, bankChanges] = await Promise.all([
      this.prisma.trip.findMany({ where: { driverId: id }, select: { tripNo: true, status: true, plannedStartAt: true, plannedEndAt: true } }),
      this.prisma.trip.findMany({ where: { supplierId: id }, select: { tripNo: true, status: true, hirePricePaise: true } }),
      this.prisma.user.findMany({ where: { partyId: id }, select: { name: true, phone: true, email: true, role: true, active: true, createdAt: true } }),
      this.prisma.order.findMany({
        where: { customerId: id },
        select: {
          orderNo: true, status: true, channel: true, createdAt: true, reportingAt: true, pricePaise: true, paymentMode: true,
          pickupName: true, pickupAddress: true, pickupLat: true, pickupLng: true, dropName: true, dropAddress: true, dropLat: true, dropLng: true,
          consigneePhone: true, receiverNote: true, material: true, notes: true,
        },
      }),
      this.prisma.cashCollection.findMany({ where: { driverId: id }, select: { amountPaise: true, outstandingPaise: true, collectedAt: true, trip: { select: { tripNo: true } } } }),
      this.prisma.cashDeposit.findMany({ where: { driverId: id }, select: { amountPaise: true, mode: true, reference: true, createdAt: true } }),
      this.prisma.driverPresence.findMany({ where: { driverId: id }, select: { vehicleType: true, onlineAt: true, offlineAt: true, offlineReason: true }, orderBy: { onlineAt: 'desc' }, take: 5000 }),
      this.prisma.driverOffer.findMany({ where: { driverId: id }, select: { orderId: true, vehicleId: true, status: true, distanceM: true, earningPaise: true, offeredAt: true, respondedAt: true }, orderBy: { offeredAt: 'desc' }, take: 5000 }),
      // A customer's stores and warehouses, with the contact person named for each (PRD HUB-1).
      this.prisma.hub.findMany({ where: { ownerId: id }, select: { code: true, name: true, addressLine: true, pincode: true, contactName: true, contactPhone: true, active: true, createdAt: true } }),
      // Changes to the bank details asked for, and what was decided (task L45; account numbers by their last four digits).
      this.prisma.changeRequest.findMany({ where: { kind: 'PARTY_BANK', targetId: id }, select: { summary: true, status: true, createdAt: true, decidedAt: true, note: true }, orderBy: { createdAt: 'desc' } }),
    ]);
    // What an agency is paid stays with the agency: its drivers' offers carry no earning.
    const offerVehicles = await this.prisma.vehicle.findMany({ where: { id: { in: [...new Set(driverOffers.map((o) => o.vehicleId))] } }, select: { id: true, ownerId: true } });
    const ownerOf = new Map(offerVehicles.map((v) => [v.id, v.ownerId]));
    const offers = driverOffers.map(({ vehicleId, ...o }) => ({ ...o, earningPaise: ownerOf.get(vehicleId) === id ? o.earningPaise : null }));
    return { party: presentParty(party), logins, driverTrips, supplyTrips, orders, cashCollections, cashDeposits, presence, driverOffers: offers, hubs, bankChanges };
  }

  /** Erasure request: blank personal details but keep the financial and transport records the law requires. */
  async anonymise(id: string) {
    const active = await this.prisma.trip.count({ where: { OR: [{ driverId: id }, { supplierId: id }], status: { in: [...ACTIVE_TRIP_STATUSES, 'POD_SUBMITTED', 'POD_VERIFIED'] } } });
    if (active > 0) throw new DomainError('HAS_OPEN_TRIPS', 'Cannot erase while trips are open or unsettled');
    const openOrders = await this.prisma.order.count({ where: { customerId: id, status: { in: ['OPEN', 'ASSIGNED', 'IN_PROGRESS'] } } });
    if (openOrders > 0) throw new DomainError('HAS_OPEN_ORDERS', 'Cannot erase a customer while their orders are open; cancel or finish them first');
    const erased = await this.prisma.$transaction(async (tx) => {
      const users = await tx.user.findMany({ where: { partyId: id }, select: { id: true } });
      await tx.refreshToken.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
      // Erased: nothing that identifies the person's phones or browsers is kept.
      await PushService.forgetDevices(tx, users.map((u) => u.id));
      await tx.user.updateMany({ where: { partyId: id }, data: { active: false, suspendedWithParty: false, phone: null, email: null, name: 'Erased' } });
      await tx.consent.updateMany({ where: { partyId: id, withdrawnAt: null }, data: { withdrawnAt: new Date() } });
      // A platform that booked on this customer's account stops working too.
      await tx.apiClient.updateMany({ where: { customerId: id }, data: { active: false } });
      // Quotes not booked hold where the person was going; booked orders keep the addresses the transport record needs,
      // but lose the receiver's number and free-text notes.
      await tx.quote.deleteMany({ where: { customerId: id, orderId: null } });
      await tx.order.updateMany({ where: { customerId: id }, data: { consigneePhone: null, notes: null, receiverNote: null, receiverNoteAt: null } });
      // Hubs keep their address (orders refer to it) but lose the contact person, and close.
      await tx.hub.updateMany({ where: { ownerId: id }, data: { contactName: null, contactPhone: null, active: false } });
      // Bank changes waiting for approval are dropped, and none keeps an account number (task L45).
      await tx.changeRequest.updateMany({ where: { kind: 'PARTY_BANK', targetId: id, status: 'PENDING' }, data: { status: 'WITHDRAWN', note: 'Erased', decidedAt: new Date() } });
      await tx.changeRequest.updateMany({ where: { kind: 'PARTY_BANK', targetId: id }, data: { secretEnc: null, summary: 'Bank details of an erased record', payload: {} } });
      // A lane rate's request names its customer (L45 review): the rate stays, the name goes.
      const laneRates = { kind: { in: ['LANE_RATE_ADD', 'LANE_RATE_REMOVE'] }, payload: { path: ['customerId'], equals: id } } satisfies Prisma.ChangeRequestWhereInput;
      await tx.changeRequest.updateMany({ where: { ...laneRates, status: 'PENDING' }, data: { status: 'WITHDRAWN', note: 'Erased', decidedAt: new Date() } });
      await tx.changeRequest.updateMany({ where: laneRates, data: { summary: 'Lane rate of an erased customer' } });
      const party = await tx.party.update({
        where: { id },
        data: {
          name: 'Erased', phone: null, email: null, addressLine: null, aadhaarLast4: null, upiId: null,
          bankAccountEnc: null, bankAccountLast4: null, bankIfsc: null, status: 'SUSPENDED', erasedAt: new Date(),
        },
      });
      return presentParty(party);
    });
    // The live position goes once the erasure has committed; the online history (times only, no positions) stays with
    // the trip records.
    await this.presence.takePartyOffline(id, 'ERASED');
    return erased;
  }
}

@Controller('parties')
export class PartiesController {
  constructor(private readonly parties: PartiesService) {}

  @Post()
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY)
  create(@Body() dto: CreatePartyDto, @CurrentUser() user: AuthUser) {
    return this.parties.create(dto, user);
  }

  @Get()
  list(@Query() q: PartyQuery) {
    return this.parties.list(q);
  }

  @Get(':id')
  @AnyUser()
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.parties.get(id, user);
  }

  @Patch(':id')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY, Role.FINANCE)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartyDto, @CurrentUser() user: AuthUser) {
    return this.parties.update(id, dto, user);
  }

  @Post(':id/status')
  @Roles(Role.ADMIN, Role.SUPPLY, Role.COMPLIANCE)
  setStatus(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StatusDto) {
    return this.parties.setStatusByStaff(id, dto.status);
  }

  @Post(':id/consents')
  @Roles(Role.ADMIN, Role.OPS, Role.SUPPLY, Role.COMPLIANCE)
  addConsent(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConsentDto, @CurrentUser() user: AuthUser) {
    return this.parties.addConsent(id, dto, user.id);
  }

  @Post(':id/consents/:consentId/withdraw')
  @Roles(Role.ADMIN, Role.COMPLIANCE, Role.SUPPLY)
  withdrawConsent(@Param('id', ParseUUIDPipe) id: string, @Param('consentId', ParseUUIDPipe) consentId: string) {
    return this.parties.withdrawConsent(id, consentId);
  }

  @Get(':id/export')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  exportData(@Param('id', ParseUUIDPipe) id: string) {
    return this.parties.exportData(id);
  }

  @Post(':id/anonymise')
  @Roles(Role.ADMIN, Role.COMPLIANCE)
  anonymise(@Param('id', ParseUUIDPipe) id: string) {
    return this.parties.anonymise(id);
  }
}
