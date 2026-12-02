import { randomBytes } from 'crypto';
import { generateApiKey } from '../src/common/api-keys';
import { SettingsService } from '../src/modules/settings';
import { Ctx, start } from './helpers';

describe('rate limiting', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };

  beforeAll(async () => {
    process.env.RATE_LIMIT_GLOBAL_PER_MIN = '25';
    process.env.RATE_LIMIT_PLATFORM_PER_MIN = '5';
    ctx = await start();
    admin = await ctx.staff('ADMIN');
  });
  afterAll(async () => {
    process.env.RATE_LIMIT_GLOBAL_PER_MIN = '100000';
    delete process.env.RATE_LIMIT_PLATFORM_PER_MIN;
    await ctx.close();
  });

  it('counts made-up API keys by address, so rotating fake keys does not escape the limit', async () => {
    const fake = () => `lms_AAAAAAAA_${randomBytes(32).toString('base64url')}`;
    const res = await Promise.all(Array.from({ length: 30 }, () => ctx.api().get('/platform/orders').set('X-Forwarded-For', '10.7.7.7').set('X-Api-Key', fake())));
    expect(res.filter((r) => r.status === 401)).toHaveLength(25);
    expect(res.filter((r) => r.status === 429)).toHaveLength(5);
  });

  it('throttles anonymous traffic per address and tells the client when to retry', async () => {
    const hit = (ip: string) => ctx.api().get('/public/track/nope').set('X-Forwarded-For', ip);
    const first = await hit('10.1.1.1');
    expect(first.status).toBe(404);
    expect(first.headers['x-ratelimit-limit']).toBe('25');
    expect(first.headers['x-ratelimit-remaining']).toBe('24');

    const rest = await Promise.all(Array.from({ length: 30 }, () => hit('10.1.1.1')));
    const limited = rest.filter((r) => r.status === 429);
    expect(rest.filter((r) => r.status === 404)).toHaveLength(24);
    expect(limited).toHaveLength(6);
    expect(limited[0].body.code).toBe('RATE_LIMITED');
    expect(Number(limited[0].headers['retry-after'])).toBeGreaterThan(0);

    // A different address is unaffected.
    expect((await hit('10.1.1.2')).status).toBe(404);
  });

  it('applies before authentication, so floods with bad tokens are rejected cheaply', async () => {
    const rest = await Promise.all(Array.from({ length: 30 }, () => ctx.api('garbage').get('/orders').set('X-Forwarded-For', '10.1.1.3')));
    expect(rest.filter((r) => r.status === 401)).toHaveLength(25);
    expect(rest.filter((r) => r.status === 429)).toHaveLength(5);
  });

  it('counts logged-in users by identity, so people sharing one mobile-network address do not block each other', async () => {
    const other = await ctx.staff('OPS');
    const sharedIp = '10.1.1.6';
    const mine = await Promise.all(Array.from({ length: 30 }, () => ctx.api(admin.token).get('/vehicle-types').set('X-Forwarded-For', sharedIp)));
    expect(mine.filter((r) => r.status === 200)).toHaveLength(25);
    expect(mine.filter((r) => r.status === 429)).toHaveLength(5);
    // Same address, different person: still served.
    expect((await ctx.api(other.token).get('/vehicle-types').set('X-Forwarded-For', sharedIp)).status).toBe(200);
    // Same person from a new address: still throttled.
    expect((await ctx.api(admin.token).get('/vehicle-types').set('X-Forwarded-For', '10.1.1.7')).status).toBe(429);
  });

  it('never throttles the health check', async () => {
    const health = await Promise.all(Array.from({ length: 40 }, () => ctx.api().get('/health').set('X-Forwarded-For', '10.1.1.4')));
    expect(health.every((r) => r.status === 200)).toBe(true);
  });

  it('ignores a spoofed forwarding chain beyond the trusted proxy', async () => {
    // With one trusted proxy, only the last address in the header is believed.
    const spoof = (fake: string) => ctx.api().get('/public/track/nope').set('X-Forwarded-For', `${fake}, 10.9.9.9`);
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => spoof(`1.2.3.${i}`)));
    expect(res.filter((r) => r.status === 429)).toHaveLength(5);
  });
  // Last in the file: it builds its data straight in the database so it spends none of the low global limit.
  it('limits each verified platform key on its own', async () => {
    await ctx.prisma.setting.upsert({ where: { key: 'channels' }, create: { key: 'channels', value: { apiEnabled: true } }, update: { value: { apiEnabled: true } } });
    ctx.app.get(SettingsService).clearCache();
    const customer = await ctx.prisma.party.create({ data: { kind: 'ORG', roles: ['CUSTOMER'], name: 'Busy platform customer', status: 'ACTIVE' } });
    const client = await ctx.prisma.apiClient.create({ data: { name: 'Busy platform', customerId: customer.id, createdById: admin.id } });
    const k = generateApiKey();
    await ctx.prisma.apiKey.create({ data: { clientId: client.id, label: 'k', prefix: k.prefix, keyHash: k.hash, createdById: admin.id } });
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => ctx.api().get('/platform/orders').set('X-Forwarded-For', `10.8.0.${i + 1}`).set('X-Api-Key', k.key)));
    expect(res.filter((r) => r.status === 200)).toHaveLength(5);
    const limited = res.filter((r) => r.status === 429);
    expect(limited).toHaveLength(3);
    expect(Number(limited[0].headers['retry-after'])).toBeGreaterThan(0);
  });
});
