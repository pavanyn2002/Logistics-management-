import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient, InstallProfile, applyProfile, parseProfile } from '../src/install/profile';
import { SettingsService } from '../src/modules/settings';
import { Ctx, World, start } from './helpers';

/** A new client's install profile applied through the API (PRD INS-1, task L19). */
describe('install profile', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  const EXAMPLE = join(__dirname, '..', '..', '..', 'deploy', 'install.example.json');

  const client = (token: string): ApiClient => {
    const done = (r: { status: number; body: { code?: string; message?: unknown } }) => {
      if (r.status >= 400) throw new Error(`${r.status} ${r.body.code ?? ''} ${String(r.body.message)}`);
      return r.body as never;
    };
    return {
      get: async (path) => done(await ctx.api(token).get(path)),
      send: async (method, path, body) => {
        const a = ctx.api(token);
        return done(await (method === 'POST' ? a.post(path, body) : method === 'PUT' ? a.put(path, body) : a.patch(path, body)));
      },
    };
  };
  const example = (): InstallProfile => {
    const parsed = parseProfile(JSON.parse(readFileSync(EXAMPLE, 'utf8')));
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    return parsed.profile;
  };

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
  });
  afterAll(() => ctx.close());

  it('sets up an install from the example profile, and applying it again changes no rule', async () => {
    const lines: string[] = [];
    const first = await applyProfile(example(), client(admin.token), (l) => lines.push(l));
    expect(first.unchanged).toEqual([]);
    expect(lines).toContain('add city bengaluru');

    const settings = (await ctx.api(admin.token).get('/settings').expect(200)).body;
    expect(settings.company).toMatchObject({ name: 'Example Transport', stateCode: '29', grievanceOfficerEmail: 'grievance@example.com' });
    expect(settings.branding).toEqual({ appName: 'Example Move', primaryColor: '#0b62c4' });
    const city = await ctx.prisma.city.findUniqueOrThrow({ where: { code: 'bengaluru' }, include: { zones: true } });
    expect(city.zones.map((z) => z.name)).toEqual(['Bengaluru urban']);
    expect(await ctx.prisma.fareRule.count({ where: { cityId: city.id } })).toBe(3);
    expect(await ctx.prisma.earningRule.count()).toBe(2);
    // The notes in the file were not sent.
    expect(JSON.stringify(settings)).not.toContain('bookingEnabled to true');

    // A price comes out of what was set up.
    const customer = await new World(ctx, admin.token).customer({ stateCode: '29', gstin: undefined, gstMode: undefined });
    const quote = (await ctx.api(admin.token).post('/fares/quote', { customerId: customer.id, weightKg: 300, vehicleType: 'TATA_ACE', distanceKm: 8, serviceType: 'CITY_ON_DEMAND', pickupPincode: '560058', dropPincode: '560003', pickupAt: '2026-12-15T11:00:00+05:30' }).expect(200)).body;
    // 250 base + 6 km past the included 2 at 25 a km, plus the minutes: the TATA_ACE on-demand rule from the profile.
    expect(quote.pricePaise).toBeGreaterThanOrEqual(250_00 + 6 * 25_00);

    // Applied again, nothing differs: nothing is sent.
    const second = await applyProfile(example(), client(admin.token), () => undefined);
    expect(second.changed).toEqual([]);
    expect(second.unchanged).toEqual([
      'settings "company"', 'settings "branding"', 'settings "serviceTypes"', 'settings "messaging"', 'city bengaluru', 'zone "Bengaluru urban" of bengaluru',
      'fare rule bengaluru THREE_WHEELER CITY_ON_DEMAND from 2026-12-10T00:00:00+05:30', 'fare rule bengaluru TATA_ACE CITY_ON_DEMAND from 2026-12-10T00:00:00+05:30',
      'fare rule bengaluru TATA_ACE CITY_SCHEDULED from 2026-12-10T00:00:00+05:30', 'earning rule THREE_WHEELER SHARE from 2026-12-10T00:00:00+05:30', 'earning rule TATA_ACE SHARE from 2026-12-10T00:00:00+05:30',
    ]);

    // A console edit to a value the file lists is put back, and named; one the file leaves out stays.
    await ctx.api(admin.token).put('/settings/company', { value: { name: 'Edited in console', gstin: '29AAACC1206D1ZO' } }).expect(200);
    const third = await applyProfile(example(), client(admin.token), () => undefined);
    expect(third.changed).toEqual(['save settings "company" (name)']);
    expect((await ctx.api(admin.token).get('/settings').expect(200)).body.company).toMatchObject({ name: 'Example Transport', gstin: '29AAACC1206D1ZO' });

    // A zone name with stray spaces is the same zone; a new vehicle type listed as withdrawn is added, then withdrawn.
    const listedCity = example().cities![0];
    const spaced = await applyProfile({ version: 1, cities: [{ ...listedCity, zones: [{ name: ' Bengaluru urban ', pincodes: ['560'] }], fareRules: [] }] }, client(admin.token), () => undefined);
    expect(spaced.unchanged).toContain('zone "Bengaluru urban" of bengaluru');
    const ev = await applyProfile({ version: 1, vehicleTypes: [{ code: 'EV_LOADER', name: 'EV loader', payloadKg: 500, serviceTypes: ['CITY_ON_DEMAND'], active: false }] }, client(admin.token), () => undefined);
    expect(ev.changed).toEqual(['add vehicle type EV_LOADER', 'withdraw vehicle type EV_LOADER']);
    expect(await ctx.prisma.vehicleType.findUniqueOrThrow({ where: { code: 'EV_LOADER' } })).toMatchObject({ active: false, payloadKg: 500 });
    expect(await ctx.prisma.fareRule.count()).toBe(3);
    expect(await ctx.prisma.earningRule.count()).toBe(2);
    expect(await ctx.prisma.zone.count({ where: { cityId: city.id } })).toBe(1);
  });

  it('changes nothing on a dry run, and names the step the API refused', async () => {
    const mysuru = { code: 'mysuru', name: 'Mysuru', stateCode: '29', zones: [{ name: 'Urban', pincodes: ['570'] }], fareRules: [{ vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 20000, perKmPaise: 2000, validFrom: '2026-12-10T00:00:00+05:30' }] };
    const plan = await applyProfile({ version: 1, cities: [mysuru], settings: { branding: { appName: 'Changed' } } }, client(admin.token), () => undefined, true);
    expect(plan.changed).toEqual(['save settings "branding" (appName)', 'add city mysuru', 'add zone "Urban" to mysuru', 'add fare rule mysuru TATA_ACE CITY_ON_DEMAND from 2026-12-10T00:00:00+05:30']);
    expect(await ctx.prisma.city.count({ where: { code: 'mysuru' } })).toBe(0);
    expect((await ctx.api(admin.token).get('/settings').expect(200)).body.branding.appName).toBe('Example Move');

    const bad = { ...mysuru, fareRules: [{ ...mysuru.fareRules[0], vehicleType: 'SPACESHIP' }] };
    await expect(applyProfile({ version: 1, cities: [bad] }, client(admin.token), () => undefined)).rejects.toThrow(/^add fare rule mysuru SPACESHIP CITY_ON_DEMAND .*: 422 BAD_VEHICLE_TYPE/);
    // What came before the refusal stays, and applying again carries on from there.
    expect(await ctx.prisma.city.count({ where: { code: 'mysuru' } })).toBe(1);
    await expect(applyProfile({ version: 1, settings: { branding: { primaryColor: 'blue' } } }, client(admin.token), () => undefined)).rejects.toThrow(/save settings "branding" \(primaryColor\): 422 BAD_SETTING/);

    // The order channels go last: a refused city leaves the booking app closed.
    const opening = { version: 1 as const, settings: { channels: { bookingEnabled: true } }, cities: [bad] };
    await expect(applyProfile(opening, client(admin.token), () => undefined)).rejects.toThrow(/BAD_VEHICLE_TYPE/);
    expect((await ctx.api(admin.token).get('/settings').expect(200)).body.channels.bookingEnabled).toBe(false);
  });

  it('needs an admin: other staff are refused at the first change', async () => {
    const ops = await ctx.staff('OPS');
    const edit = { ...example(), settings: { ...example().settings, branding: { appName: 'Changed by ops' } } };
    await expect(applyProfile(edit, client(ops.token), () => undefined)).rejects.toThrow(/^save settings "branding" \(appName\): 403/);
    expect((await ctx.api(admin.token).get('/settings').expect(200)).body.branding.appName).toBe('Example Move');
  });

  it('saves a carrier, switched off, from the profile', async () => {
    await applyProfile({ version: 1, carriers: [{ code: 'mock', name: 'Test carrier', enabled: false, config: {} }] }, client(admin.token), () => undefined);
    const carriers = (await ctx.api(admin.token).get('/carriers').expect(200)).body as { code: string; configured: boolean; enabled?: boolean }[];
    expect(carriers.find((c) => c.code === 'mock')).toMatchObject({ configured: true, enabled: false });
  });

  it('asks once for a change that waits for a second approver, however often it is applied (L45 review)', async () => {
    await ctx.staff('ADMIN');
    const approvals = (value: object) =>
      ctx.prisma.setting.update({ where: { key: 'approvals' }, data: { value } }).then(() => ctx.app.get(SettingsService).clearCache());
    await approvals({ bankDetails: false, rateCards: true, complianceRules: false, approverRoles: ['ADMIN'], settingKeys: ['gst'] });
    try {
      const gst = (await ctx.api(admin.token).get('/settings').expect(200)).body.gst;
      const profile: InstallProfile = {
        version: 1,
        settings: { gst: { forwardRateBps: gst.forwardRateBps === 500 ? 1800 : 500 } },
        earningRules: [{ vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 7500, validFrom: '2027-01-01T00:00:00+05:30' }],
      };
      const lines: string[] = [];
      const first = await applyProfile(profile, client(admin.token), (l) => lines.push(l));
      expect(first.changed).toHaveLength(2);
      expect(lines.filter((l) => l.includes('waits for a second approver'))).toHaveLength(2);
      const second = await applyProfile(profile, client(admin.token), () => undefined);
      expect(second.changed).toEqual([]);
      expect(second.unchanged.filter((l) => l.endsWith('(waiting for approval)'))).toHaveLength(2);
      expect(await ctx.prisma.changeRequest.count({ where: { status: 'PENDING', kind: { in: ['SETTING', 'EARNING_RULE_ADD'] } } })).toBe(2);
    } finally {
      await approvals({ bankDetails: false, rateCards: false, complianceRules: false, settingKeys: [] });
    }
  });
});
