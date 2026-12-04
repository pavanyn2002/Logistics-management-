import { MockDeviceTransport } from '../src/modules/device-push';
import { PushService } from '../src/modules/push';
import { Ctx, World, start } from './helpers';

/** What the native driver app needs from the server (task L12): its phone's push token and the vehicle picker. */
describe('driver app', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  let n = 0;
  const token = () => `ExponentPushToken[phone${String(Date.now()).slice(-8)}${String(++n).padStart(4, '0')}]`;
  const DELIVERED = { orderNo: 'ORD-9', from: 'Peenya', to: 'Hosur', consignment: 'LR/9' };
  const sentTo = (t: string) => MockDeviceTransport.sent.filter((s) => s.token === t).map((s) => s.payload);

  async function driverLogin() {
    const owner = await world.ownerDriver();
    const user = await ctx.prisma.user.findFirstOrThrow({ where: { partyId: owner.id } });
    return { owner, user, api: ctx.api(await ctx.tokenForParty(owner.id)) };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  describe('push to the phone', () => {
    it("registers the phone and sends a driver's messages to it", async () => {
      const d = await driverLogin();
      const t = token();
      expect((await d.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201)).body).toEqual({ registered: true, enabled: true });
      const push = ctx.app.get(PushService);
      expect(await push.send([d.user.id], 'DELIVERED', DELIVERED, '/trips/t9')).toBe(1);
      expect(sentTo(t)).toEqual([expect.objectContaining({ kind: 'DELIVERED', url: '/trips/t9', body: expect.stringContaining('ORD-9') })]);
      expect(await ctx.prisma.deviceToken.findUniqueOrThrow({ where: { token: t } })).toMatchObject({ userId: d.user.id, platform: 'ANDROID', lastUsedAt: expect.any(Date) });
      expect(await ctx.prisma.message.findFirst({ where: { channel: 'PUSH', userId: d.user.id }, orderBy: { createdAt: 'desc' } })).toMatchObject({ status: 'SENT' });
    });

    it('takes only an Expo token from a driver login', async () => {
      const d = await driverLogin();
      await d.api.post('/me/device-tokens', { token: 'https://fcm.googleapis.com/fcm/send/abc1234567890', platform: 'ANDROID' }).expect(400);
      await d.api.post('/me/device-tokens', { token: token(), platform: 'WINDOWS' }).expect(400);
      await ctx.api((await ctx.staff('OPS')).token).post('/me/device-tokens', { token: token(), platform: 'ANDROID' }).expect(403);
    });

    it('moves a phone to the login now signed in on it, and lets a login remove only its own phone', async () => {
      const first = await driverLogin();
      const second = await driverLogin();
      const t = token();
      await first.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      await second.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      const push = ctx.app.get(PushService);
      expect(await push.send([first.user.id], 'DELIVERED', DELIVERED)).toBe(0);
      expect(sentTo(t)).toHaveLength(0);
      expect((await first.api.del('/me/device-tokens').send({ token: t }).expect(200)).body).toEqual({ removed: 0 });
      expect((await second.api.del('/me/device-tokens').send({ token: t }).expect(200)).body).toEqual({ removed: 1 });
      expect(await ctx.prisma.deviceToken.count({ where: { token: t } })).toBe(0);
    });

    it('forgets an uninstalled app and records the failure', async () => {
      const d = await driverLogin();
      const t = token();
      await d.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      MockDeviceTransport.gone.add(t);
      try {
        expect(await ctx.app.get(PushService).send([d.user.id], 'DELIVERED', DELIVERED)).toBe(0);
      } finally {
        MockDeviceTransport.gone.delete(t);
      }
      expect(await ctx.prisma.deviceToken.count({ where: { token: t } })).toBe(0);
      expect(await ctx.prisma.message.findFirst({ where: { channel: 'PUSH', userId: d.user.id }, orderBy: { createdAt: 'desc' } })).toMatchObject({ status: 'FAILED', lastError: 'DeviceNotRegistered' });
    });

    it('keeps the newest five phones of a login', async () => {
      const d = await driverLogin();
      const tokens = Array.from({ length: 6 }, token);
      for (const t of tokens) await d.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      const kept = (await ctx.prisma.deviceToken.findMany({ where: { userId: d.user.id } })).map((x) => x.token).sort();
      expect(kept).toEqual(tokens.slice(1).sort());
      // Signing in again on the oldest kept phone makes it the newest.
      await d.api.post('/me/device-tokens', { token: tokens[1], platform: 'ANDROID' }).expect(201);
      const extra = token();
      await d.api.post('/me/device-tokens', { token: extra, platform: 'IOS' }).expect(201);
      const after = (await ctx.prisma.deviceToken.findMany({ where: { userId: d.user.id } })).map((x) => x.token);
      expect(after).toContain(tokens[1]);
      expect(after).not.toContain(tokens[2]);
    });

    it('sends nothing to a deactivated driver', async () => {
      const d = await driverLogin();
      const t = token();
      await d.api.post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      await A().post(`/parties/${d.owner.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'Threatened the receiver at the drop on 4 Dec; police complaint filed.' }).expect(201);
      expect(await ctx.app.get(PushService).send([d.user.id], 'DELIVERED', DELIVERED)).toBe(0);
      expect(sentTo(t)).toHaveLength(0);
    });

    it('forgets the phones and browsers of a login whose sessions all end', async () => {
      // A refresh token used twice (stolen): every session of the chain ends, and the phones stop getting pushes.
      const d = await driverLogin();
      const code = (await ctx.api().post('/auth/otp/request', { phone: d.owner.phone }).expect(200)).body.devCode;
      const first = (await ctx.api().post('/auth/otp/verify', { phone: d.owner.phone, code }).expect(200)).body;
      const t = token();
      await ctx.api(first.accessToken).post('/me/device-tokens', { token: t, platform: 'ANDROID' }).expect(201);
      await ctx.api().post('/auth/refresh', { refreshToken: first.refreshToken }).expect(200);
      await ctx.api().post('/auth/refresh', { refreshToken: first.refreshToken }).expect(401);
      expect(await ctx.prisma.deviceToken.count({ where: { userId: d.user.id } })).toBe(0);

      // A new password set by an admin (a lost phone reported): the staff login's browsers are forgotten too.
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/ops-lost', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }).expect(201);
      await A().patch(`/users/${ops.id}`, { password: 'A new password 2026!' }).expect(200);
      expect(await ctx.prisma.pushSubscription.count({ where: { userId: ops.id } })).toBe(0);
      // Their own new password does the same.
      await ctx.api(ops.token).post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/ops-lost', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }).expect(201);
      await ctx.prisma.deviceToken.create({ data: { userId: ops.id, token: 'ExponentPushToken[ops-lost-phone]', platform: 'ANDROID' } });
      await ctx.api(ops.token).post('/auth/change-password', { currentPassword: 'A new password 2026!', newPassword: 'Another password 2026!' }).expect(200);
      expect(await ctx.prisma.pushSubscription.count({ where: { userId: ops.id } })).toBe(0);
      expect(await ctx.prisma.deviceToken.count({ where: { userId: ops.id } })).toBe(0);

      // Erased: nothing identifying the person's phone is kept.
      const e = await driverLogin();
      await e.api.post('/me/device-tokens', { token: token(), platform: 'ANDROID' }).expect(201);
      await A().post(`/parties/${e.owner.id}/anonymise`).expect(201);
      expect(await ctx.prisma.deviceToken.count({ where: { userId: e.user.id } })).toBe(0);
    });

    it("reaches a login's browser even when its phone fails, and sends to many logins at once", async () => {
      const d = await driverLogin();
      const dead = token();
      await d.api.post('/me/device-tokens', { token: dead, platform: 'ANDROID' }).expect(201);
      await d.api.post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/both-1', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }).expect(201);
      MockDeviceTransport.gone.add(dead);
      try {
        expect(await ctx.app.get(PushService).send([d.user.id], 'DELIVERED', DELIVERED)).toBe(1);
      } finally {
        MockDeviceTransport.gone.delete(dead);
      }
      expect(await ctx.prisma.message.findFirst({ where: { channel: 'PUSH', userId: d.user.id }, orderBy: { createdAt: 'desc' } })).toMatchObject({ status: 'SENT' });

      const many = await Promise.all(Array.from({ length: 12 }, () => driverLogin()));
      const phones = many.map(() => token());
      await Promise.all(many.map((m, i) => m.api.post('/me/device-tokens', { token: phones[i], platform: 'ANDROID' }).expect(201)));
      expect(await ctx.app.get(PushService).send(many.map((m) => m.user.id), 'NEW_OFFER', { from: 'Peenya', to: 'Hosur', earning: '₹500' }, '/driver')).toBe(12);
      expect(phones.every((p) => sentTo(p).length === 1 && sentTo(p)[0].kind === 'NEW_OFFER')).toBe(true);
    });
  });

  describe('vehicle picker', () => {
    it("lists a driver's own active vehicles, and an agency driver's agency's", async () => {
      const owner = await world.ownerDriver();
      const mine = await world.vehicle(owner.id);
      const pending = (await A().post('/vehicles', { regNo: `KA01ZP${String(Date.now()).slice(-4)}`, ownerId: owner.id, vehicleType: 'TATA_ACE', gvwKg: 1500, hasGps: true, fastagActive: true }).expect(201)).body;
      const other = await world.ownerDriver();
      const theirs = await world.vehicle(other.id);
      const ownerApi = ctx.api(await ctx.tokenForParty(owner.id));
      const listed = (await ownerApi.get('/presence/vehicles').expect(200)).body as Array<{ id: string; regNo: string; vehicleType: string }>;
      expect(listed).toEqual([{ id: mine.id, regNo: mine.regNo, vehicleType: mine.vehicleType }]);
      expect(listed.map((v) => v.id)).not.toContain(pending.id);
      expect(listed.map((v) => v.id)).not.toContain(theirs.id);

      const agency = await world.agency();
      const fleet = await world.vehicle(agency.id);
      const driver = await world.agencyDriver(agency.id);
      expect((await ctx.api(await ctx.tokenForParty(driver.id)).get('/presence/vehicles').expect(200)).body.map((v: { id: string }) => v.id)).toEqual([fleet.id]);
      // The agency itself does not drive.
      await ctx.api(await ctx.tokenForParty(agency.id)).get('/presence/vehicles').expect(403);
      // A suspended agency's vehicles are not offered (going online in one is refused).
      await A().post(`/parties/${agency.id}/status`, { status: 'SUSPENDED' }).expect(201);
      expect((await ctx.api(await ctx.tokenForParty(driver.id)).get('/presence/vehicles').expect(200)).body).toEqual([]);
    });
  });
});
