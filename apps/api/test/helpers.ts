import { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { signAccessToken } from '../src/common/auth';
import { PrismaService } from '../src/common/prisma.service';
import { RedisService } from '../src/common/redis.service';
import { AppConfig, CONFIG } from '../src/config';
import { Notifier } from '../src/modules/notify';
import { SeedService } from '../src/modules/seed.service';
import { SettingsService } from '../src/modules/settings';

export interface Ctx {
  app: INestApplication;
  prisma: PrismaService;
  config: AppConfig;
  notifier: Notifier;
  api: (token?: string) => Api;
  staff: (role: Role, name?: string) => Promise<{ id: string; token: string }>;
  tokenForParty: (partyId: string) => Promise<string>;
  close: () => Promise<void>;
}

export interface Api {
  get: (path: string) => request.Test;
  post: (path: string, body?: object) => request.Test;
  patch: (path: string, body?: object) => request.Test;
  put: (path: string, body?: object) => request.Test;
  del: (path: string) => request.Test;
  upload: (path: string, content: Buffer, filename: string) => request.Test;
}

let counter = 0;
export const uniq = () => ++counter;
export const phone = () => `9${String(100000000 + uniq()).padStart(9, '0')}`;
export const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

export async function start(): Promise<Ctx> {
  const app = await createApp();
  await app.init();
  const prisma = app.get(PrismaService);
  const config = app.get<AppConfig>(CONFIG);

  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  await app.get(RedisService).client.flushdb();
  app.get(SettingsService).clearCache();
  await app.get(SeedService).run();
  // The trip safeguards (L21) are on in a real install. Suites that drive trips through every step without a phone's
  // position or the sender's code start with them off; safeguards.e2e switches them on.
  await prisma.setting.create({ data: { key: 'safeguards', value: { arrivalCheck: false, pickupCodeCity: false } } });
  // Maker-checker (L45) is on in a real install. Suites that set rates, bank details and tax settings as one admin start
  // with it off; approvals.e2e switches it on.
  await prisma.setting.create({ data: { key: 'approvals', value: { bankDetails: false, rateCards: false, complianceRules: false, settingKeys: [] } } });
  app.get(SettingsService).clearCache();

  const server = app.getHttpServer();
  const api = (token?: string): Api => {
    const wrap = (t: request.Test) => (token ? t.set('Authorization', `Bearer ${token}`) : t);
    return {
      get: (p) => wrap(request(server).get(`/api/v1${p}`)),
      post: (p, b = {}) => wrap(request(server).post(`/api/v1${p}`)).send(b),
      patch: (p, b = {}) => wrap(request(server).patch(`/api/v1${p}`)).send(b),
      put: (p, b = {}) => wrap(request(server).put(`/api/v1${p}`)).send(b),
      del: (p) => wrap(request(server).delete(`/api/v1${p}`)),
      upload: (p, content, filename) => wrap(request(server).post(`/api/v1${p}`)).attach('file', content, filename),
    };
  };

  const staff = async (role: Role, name = `${role} user`) => {
    const user = await prisma.user.create({ data: { email: `${role.toLowerCase()}${uniq()}@test.local`, name, role } });
    return { id: user.id, token: signAccessToken({ id: user.id, role, partyId: null, name }, config) };
  };

  const tokenForParty = async (partyId: string) => {
    const user = await prisma.user.findFirstOrThrow({ where: { partyId } });
    return signAccessToken({ id: user.id, role: user.role, partyId, name: user.name }, config);
  };

  return { app, prisma, config, notifier: app.get(Notifier), api, staff, tokenForParty, close: () => app.close() };
}

/** Builders that go through the API, so they exercise validation too. */
export class World {
  constructor(private readonly ctx: Ctx, private readonly admin: string) {}

  private async ok(t: request.Test, status = 201) {
    const res = await t;
    if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  async customer(over: object = {}) {
    const c = await this.ok(this.ctx.api(this.admin).post('/parties', { kind: 'ORG', roles: ['CUSTOMER'], name: `Customer ${uniq()}`, stateCode: '27', gstin: '27AAACC1206D1ZM', gstMode: 'RCM', ...over }));
    await this.ok(this.ctx.api(this.admin).post(`/parties/${c.id}/status`, { status: 'ACTIVE' }));
    return c;
  }

  /** An individual who owns a truck and drives it. */
  async ownerDriver(over: object = {}) {
    const p = await this.ok(this.ctx.api(this.admin).post('/parties', { kind: 'PERSON', roles: ['OWNER', 'DRIVER'], name: `Owner Driver ${uniq()}`, phone: phone(), pan: 'ABCPD1234E', ...over }));
    await this.ok(this.ctx.api(this.admin).post(`/parties/${p.id}/status`, { status: 'ACTIVE' }));
    await this.licence(p.id);
    return p;
  }

  async agency(over: object = {}) {
    const a = await this.ok(this.ctx.api(this.admin).post('/parties', { kind: 'ORG', roles: ['AGENCY'], name: `Agency ${uniq()}`, phone: phone(), pan: 'AAACA1234F', tdsCategory: 'OTHER', ...over }));
    await this.ok(this.ctx.api(this.admin).post(`/parties/${a.id}/status`, { status: 'ACTIVE' }));
    return a;
  }

  async agencyDriver(agencyId: string) {
    const d = await this.ok(this.ctx.api(this.admin).post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: `Driver ${uniq()}`, phone: phone(), parentId: agencyId }));
    await this.ok(this.ctx.api(this.admin).post(`/parties/${d.id}/status`, { status: 'ACTIVE' }));
    await this.licence(d.id);
    return d;
  }

  async doc(body: object, verify = true) {
    const d = await this.ok(this.ctx.api(this.admin).post('/documents', body));
    if (verify) await this.ok(this.ctx.api(this.admin).post(`/documents/${d.id}/verify`, { approve: true }));
    return d;
  }

  licence(partyId: string, over: object = {}) {
    return this.doc({ partyId, type: 'DRIVING_LICENCE', number: `MH12${uniq()}`, expiresOn: inDays(400), meta: { classes: ['HMV', 'TRANS'] }, ...over });
  }

  /** A vehicle with every document valid and verified, unless told otherwise. */
  async vehicle(ownerId: string, opts: { skipDocs?: string[]; docOver?: Record<string, object>; over?: object } = {}) {
    const n = uniq();
    const v = await this.ok(
      this.ctx.api(this.admin).post('/vehicles', {
        regNo: `MH12AB${String(1000 + n).slice(-4)}`, ownerId, vehicleType: 'TRUCK_22FT', gvwKg: 16000, hasGps: true, fastagActive: true, ...opts.over,
      }),
    );
    await this.ok(this.ctx.api(this.admin).post(`/vehicles/${v.id}/status`, { status: 'ACTIVE' }));
    const docs: Record<string, object> = {
      RC: {}, FITNESS: { expiresOn: inDays(200) }, INSURANCE: { expiresOn: inDays(200) }, PUC: { expiresOn: inDays(90) },
      ROAD_TAX: { expiresOn: inDays(200) }, PERMIT: { expiresOn: inDays(200), meta: { national: true } },
    };
    for (const [type, body] of Object.entries(docs)) {
      if (opts.skipDocs?.includes(type)) continue;
      await this.doc({ vehicleId: v.id, type, number: `${type}-${n}`, ...body, ...(opts.docOver?.[type] ?? {}) });
    }
    return v;
  }

  order(customerId: string, over: object = {}) {
    return this.ok(
      this.ctx.api(this.admin).post('/orders', {
        customerId, pickupName: 'Plant A', pickupAddress: 'MIDC Chakan', pickupCity: 'Pune', pickupState: '27',
        dropName: 'Depot B', dropAddress: 'Peenya Industrial Area', dropCity: 'Bengaluru', dropState: '29', consigneePhone: phone(),
        material: 'Auto parts', weightKg: 9000, declaredValueRupees: 40_000, vehicleType: 'TRUCK_22FT',
        reportingAt: inDays(1), distanceKm: 840, pricePaise: 60_000_00, ...over,
      }),
    );
  }

  async assigned(over: { order?: object; hirePricePaise?: number; customer?: object } = {}) {
    const customer = await this.customer(over.customer);
    const owner = await this.ownerDriver();
    const vehicle = await this.vehicle(owner.id);
    const order = await this.order(customer.id, over.order);
    const res = await this.ok(this.ctx.api(this.admin).post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise: over.hirePricePaise ?? 48_000_00 }));
    return { customer, owner, vehicle, order, trip: res.trip as { id: string; tripNo: string; trackingToken: string } };
  }

  /** Drives a trip from assigned to POD verified. */
  async delivered(over: Parameters<World['assigned']>[0] = {}) {
    const w = await this.assigned(over);
    const driver = this.ctx.api(await this.ctx.tokenForParty(w.owner.id));
    for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) {
      await this.ok(driver.post(`/trips/${w.trip.id}/transition`, { to }));
    }
    const otp = await this.ok(driver.post(`/trips/${w.trip.id}/pod/otp`));
    await this.ok(driver.post(`/trips/${w.trip.id}/pod`, { receiverName: 'Ramesh', otp: otp.devCode }));
    await this.ok(this.ctx.api(this.admin).post(`/trips/${w.trip.id}/pod/verify`, { approve: true }));
    return w;
  }
}
