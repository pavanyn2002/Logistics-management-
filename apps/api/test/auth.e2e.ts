import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ctx, World, phone, start } from './helpers';

describe('authentication and access control', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const ip = (n: number) => `10.0.0.${n}`;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  it('reports health and the running release without login (PRD INS-2)', async () => {
    const res = await ctx.api().get('/health');
    expect(res.status).toBe(200);
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
    expect(res.body).toEqual({ status: 'ok', db: true, redis: true, version: pkg.version, commit: expect.stringMatching(/^([0-9a-f]{7,40}|unknown)$/) });
  });

  it('logs in the seeded admin and rejects wrong passwords without saying which part was wrong', async () => {
    const ok = await ctx.api().post('/auth/login', { email: 'ADMIN@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', ip(1));
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('ADMIN');
    expect(ok.body.user.passwordHash).toBeUndefined();

    const wrongPw = await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'nope-nope-nope' }).set('X-Forwarded-For', ip(1));
    const wrongUser = await ctx.api().post('/auth/login', { email: 'ghost@test.local', password: 'nope-nope-nope' }).set('X-Forwarded-For', ip(1));
    expect(wrongPw.status).toBe(401);
    expect(wrongUser.status).toBe(401);
    expect(wrongPw.body).toEqual(wrongUser.body);
  });

  it('locks out an address after five bad passwords for an account, without locking out the real owner elsewhere', async () => {
    const attacker = ip(20);
    for (let i = 0; i < 5; i++) {
      await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'bad-password-x' }).set('X-Forwarded-For', attacker).expect(401);
    }
    const blocked = await ctx.api().post('/auth/login', { email: 'Admin@Test.Local', password: 'Admin-Password-123' }).set('X-Forwarded-For', attacker);
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // The owner, on their own connection, still gets in.
    await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', ip(21)).expect(200);
  });

  it('does not count successful logins towards the lockout', async () => {
    const office = ip(30);
    for (let i = 0; i < 8; i++) {
      await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', office).expect(200);
    }
    // Failures after a success still count from zero and still lock.
    for (let i = 0; i < 5; i++) {
      await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'bad-password-x' }).set('X-Forwarded-For', office).expect(401);
    }
    await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', office).expect(429);
  });

  it('caps total attempts on one account across many addresses', async () => {
    const email = 'victim@test.local';
    for (let i = 0; i < 30; i++) {
      await ctx.api().post('/auth/login', { email, password: 'bad-password-x' }).set('X-Forwarded-For', `10.2.${i}.1`).expect(401);
    }
    await ctx.api().post('/auth/login', { email, password: 'bad-password-x' }).set('X-Forwarded-For', '10.3.0.1').expect(429);
  });

  it('rotates refresh tokens and kills the whole session if an old one is replayed', async () => {
    const login = await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', ip(2));
    const first = login.body.refreshToken;
    const r1 = await ctx.api().post('/auth/refresh', { refreshToken: first });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(first);

    const replay = await ctx.api().post('/auth/refresh', { refreshToken: first });
    expect(replay.status).toBe(401);
    const afterReplay = await ctx.api().post('/auth/refresh', { refreshToken: r1.body.refreshToken });
    expect(afterReplay.status).toBe(401);
  });

  it('logout ends the session', async () => {
    const login = await ctx.api().post('/auth/login', { email: 'admin@test.local', password: 'Admin-Password-123' }).set('X-Forwarded-For', ip(3));
    await ctx.api().post('/auth/logout', { refreshToken: login.body.refreshToken }).expect(200);
    await ctx.api().post('/auth/refresh', { refreshToken: login.body.refreshToken }).expect(401);
  });

  it('rejects missing, malformed and tampered tokens', async () => {
    await ctx.api().get('/orders').expect(401);
    await ctx.api('not-a-token').get('/orders').expect(401);
    await ctx.api(admin.token.slice(0, -2) + 'xx').get('/orders').expect(401);
  });

  it('logs a driver in by one-time code', async () => {
    const driver = await world.ownerDriver();
    const req = await ctx.api().post('/auth/otp/request', { phone: `+91 ${driver.phone}` });
    expect(req.status).toBe(200);
    expect(req.body.devCode).toMatch(/^[0-9]{6}$/);
    expect(ctx.notifier.sent.at(-1)?.to).toBe(driver.phone);

    const wrong = req.body.devCode === '000000' ? '111111' : '000000';
    await ctx.api().post('/auth/otp/verify', { phone: driver.phone, code: wrong }).expect(401);

    const ok = await ctx.api().post('/auth/otp/verify', { phone: driver.phone, code: req.body.devCode });
    expect(ok.status).toBe(200);
    expect(ok.body.user.partyId).toBe(driver.id);

    // A code works once.
    await ctx.api().post('/auth/otp/verify', { phone: driver.phone, code: req.body.devCode }).expect(401);
  });

  it('gives the same answer for unknown numbers and sends nothing', async () => {
    const before = ctx.notifier.sent.length;
    const res = await ctx.api().post('/auth/otp/request', { phone: phone() });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true });
    expect(ctx.notifier.sent.length).toBe(before);
  });

  it('limits code requests per phone number', async () => {
    const driver = await world.ownerDriver();
    for (let i = 0; i < 3; i++) await ctx.api().post('/auth/otp/request', { phone: driver.phone }).set('X-Forwarded-For', ip(40 + i)).expect(200);
    await ctx.api().post('/auth/otp/request', { phone: driver.phone }).set('X-Forwarded-For', ip(50)).expect(429);
  });

  it('counts a number the same however it is written, so reformatting it does not escape the limit', async () => {
    const driver = await world.ownerDriver();
    const forms = [driver.phone, `+91 ${driver.phone}`, `0${driver.phone}`];
    for (const [i, p] of forms.entries()) await ctx.api().post('/auth/otp/request', { phone: p }).set('X-Forwarded-For', ip(60 + i)).expect(200);
    await ctx.api().post('/auth/otp/request', { phone: `91-${driver.phone}` }).set('X-Forwarded-For', ip(70)).expect(429);
  });

  it('a code stops working after five wrong guesses', async () => {
    const driver = await world.ownerDriver();
    const req = await ctx.api().post('/auth/otp/request', { phone: driver.phone });
    const wrong = req.body.devCode === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) await ctx.api().post('/auth/otp/verify', { phone: driver.phone, code: wrong }).set('X-Forwarded-For', ip(60 + i)).expect(401);
    await ctx.api().post('/auth/otp/verify', { phone: driver.phone, code: req.body.devCode }).set('X-Forwarded-For', ip(70)).expect(401);
  });

  it('keeps drivers and suppliers out of staff screens', async () => {
    const driver = await world.ownerDriver();
    const token = await ctx.tokenForParty(driver.id);
    for (const path of ['/orders', '/parties', '/vehicles', '/users', '/ledger', '/audit-logs', '/settings', '/alerts', '/reports/dashboard', '/invoices']) {
      const res = await ctx.api(token).get(path);
      expect([path, res.status]).toEqual([path, 403]);
    }
  });

  it('keeps non-admin staff out of user management and settings changes', async () => {
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).get('/users').expect(403);
    await ctx.api(ops.token).put('/settings/gst', { value: { forwardRateBps: 1800 } }).expect(403);
    await ctx.api(ops.token).post('/users', { email: 'x@test.local', name: 'X Y', role: 'ADMIN', password: 'long-enough-password' }).expect(403);
  });

  it('admin manages users; a deactivated user cannot refresh', async () => {
    const created = await ctx.api(admin.token).post('/users', { email: 'Ops.One@test.local', name: 'Ops One', role: 'OPS', password: 'Ops-Password-12345' });
    expect(created.status).toBe(201);
    expect(created.body.email).toBe('ops.one@test.local');
    await ctx.api(admin.token).post('/users', { email: 'weak@test.local', name: 'Weak', role: 'OPS', password: 'short' }).expect(400);
    await ctx.api(admin.token).post('/users', { email: 'drv@test.local', name: 'Drv', role: 'DRIVER', password: 'long-enough-password' }).expect(400);

    const login = await ctx.api().post('/auth/login', { email: 'ops.one@test.local', password: 'Ops-Password-12345' }).set('X-Forwarded-For', ip(4));
    expect(login.status).toBe(200);
    await ctx.api(admin.token).patch(`/users/${created.body.id}`, { active: false }).expect(200);
    await ctx.api().post('/auth/refresh', { refreshToken: login.body.refreshToken }).expect(401);
    await ctx.api().post('/auth/login', { email: 'ops.one@test.local', password: 'Ops-Password-12345' }).set('X-Forwarded-For', ip(5)).expect(401);
    await ctx.api(admin.token).patch(`/users/${admin.id}`, { active: false }).expect(422);
  });

  it('rejects unknown fields and bad input instead of ignoring them', async () => {
    await ctx.api(admin.token).post('/parties', { kind: 'ORG', roles: ['CUSTOMER'], name: 'X Co', isAdmin: true }).expect(400);
    await ctx.api(admin.token).post('/parties', { kind: 'ORG', roles: ['CUSTOMER'], name: 'X Co', gstin: 'NOT-A-GSTIN' }).expect(400);
    await ctx.api(admin.token).get('/orders/not-a-uuid').expect(400);
    await ctx.api(admin.token).get('/orders?pageSize=100000').expect(400);
    const res = await ctx.api(admin.token).post('/orders').set('Content-Type', 'application/json').send('{"broken":');
    expect(res.status).toBe(400);
  });

  it('refuses oversized request bodies', async () => {
    const res = await ctx.api(admin.token).post('/parties', { kind: 'ORG', roles: ['CUSTOMER'], name: 'x'.repeat(400_000) });
    expect(res.status).toBe(413);
  });

  it('sets security headers and hides the framework', async () => {
    const res = await ctx.api().get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['strict-transport-security']).toBeDefined();
  });

  it('only allows configured browser origins', async () => {
    const allowed = await ctx.api().get('/health').set('Origin', 'http://localhost:5173');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const other = await ctx.api().get('/health').set('Origin', 'https://evil.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });
});
