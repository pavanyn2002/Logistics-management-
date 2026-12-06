import { SettingsService } from '../src/modules/settings';
import { Ctx, World, inDays, phone, start } from './helpers';

/**
 * Maker-checker (task L45): bank details, rate cards and named settings change only when a second person with an
 * approver role approves. The suite turns the checks on (other suites start with them off).
 */
describe('approvals', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let admin2: { id: string; token: string };
  let finance: { id: string; token: string };
  let ops: { id: string; token: string };
  let world: World;
  let blrId: string;

  const as = (u: { token: string }) => ctx.api(u.token);
  const turnOn = async (value: object = {}) => {
    await ctx.prisma.setting.update({ where: { key: 'approvals' }, data: { value: { bankDetails: true, rateCards: true, approverRoles: ['ADMIN', 'FINANCE'], settingKeys: ['gst'], ...value } } });
    ctx.app.get(SettingsService).clearCache();
  };
  const rule = (over: object = {}) => ({
    cityId: blrId, vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 250_00, includedKm: 2, perKmPaise: 25_00, perMinPaise: 2_00,
    minFarePaise: 300_00, helperPaise: 200_00, waitingFreeMin: 20, waitingPerMinPaise: 3_00, validFrom: inDays(-1), ...over,
  });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    admin2 = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    ops = await ctx.staff('OPS');
    world = new World(ctx, admin.token);
    blrId = (await as(admin).post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body.id;
    await turnOn();
  });
  afterAll(() => ctx.close());

  it("keeps a supplier's new bank account waiting until another person approves it, never showing the number", async () => {
    const supplier = (await as(ops).post('/parties', { kind: 'PERSON', roles: ['OWNER', 'DRIVER'], name: 'Ravi Transport', phone: phone(), bankAccount: '111122223333', bankIfsc: 'HDFC0001234' }).expect(201)).body;
    // Created without the bank details; they wait.
    expect(supplier).toMatchObject({ bankAccountLast4: null, bankIfsc: null, pendingChange: { kind: 'PARTY_BANK', status: 'PENDING', summary: 'Bank details of Ravi Transport: account ending 3333, IFSC HDFC0001234' } });
    const first = supplier.pendingChange.id;
    // A later change replaces the waiting one.
    const edited = (await as(ops).patch(`/parties/${supplier.id}`, { bankAccount: '999988887777', bankIfsc: 'SBIN0000001' }).expect(200)).body;
    const id = edited.pendingChange.id;
    expect((await as(finance).get(`/approvals?targetId=${supplier.id}`).expect(200)).body.map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([[id, 'PENDING'], [first, 'WITHDRAWN']]);
    const listed = JSON.stringify((await as(finance).get('/approvals?status=PENDING').expect(200)).body);
    expect(listed).not.toContain('999988887777');
    expect(listed).not.toContain('secretEnc');
    // An edit that changes no bank detail asks for nothing.
    expect((await as(ops).patch(`/parties/${supplier.id}`, { name: 'Ravi Transport Co' }).expect(200)).body.pendingChange).toBeNull();

    // Operations cannot approve, nor can the person who asked; finance can, once.
    expect((await as(ops).post(`/approvals/${id}/approve`, {}).expect(403)).body.code).toBe('NOT_AN_APPROVER');
    const both = await Promise.all([as(finance).post(`/approvals/${id}/approve`, { note: 'Called the owner back' }), as(admin).post(`/approvals/${id}/approve`, {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const party = (await as(admin).get(`/parties/${supplier.id}`).expect(200)).body;
    expect(party).toMatchObject({ bankAccountLast4: '7777', bankIfsc: 'SBIN0000001', bankVerified: false, upiId: null });
    expect((await ctx.prisma.changeRequest.findUniqueOrThrow({ where: { id } })).secretEnc).toBeNull();
    const row = await ctx.prisma.party.findUniqueOrThrow({ where: { id: supplier.id } });
    expect(row.bankAccountEnc).toBeTruthy();
    expect(row.bankAccountEnc).not.toContain('999988887777');
    // A same IFSC saved again asks for nothing; nobody approves their own change.
    expect((await as(ops).patch(`/parties/${supplier.id}`, { bankIfsc: 'SBIN0000001' }).expect(200)).body.pendingChange).toBeNull();
    const own = (await as(finance).patch(`/parties/${supplier.id}`, { upiId: 'ravi@okhdfc' }).expect(200)).body.pendingChange;
    expect((await as(finance).post(`/approvals/${own.id}/approve`, {}).expect(403)).body.code).toBe('SELF_APPROVAL');

    // Refused with a reason (needed), or withdrawn by the person who asked; the details stay as they were.
    await as(admin).post(`/approvals/${own.id}/reject`, {}).expect(400);
    expect((await as(admin).post(`/approvals/${own.id}/reject`, { note: 'UPI id belongs to someone else' }).expect(200)).body).toMatchObject({ status: 'REJECTED', note: 'UPI id belongs to someone else' });
    expect((await as(admin).get(`/parties/${supplier.id}`).expect(200)).body.upiId).toBeNull();
    const again = (await as(ops).patch(`/parties/${supplier.id}`, { upiId: 'ravi@oksbi' }).expect(200)).body.pendingChange;
    expect((await as(finance).post(`/approvals/${again.id}/withdraw`).expect(403)).body.code).toBe('FORBIDDEN');
    await as(ops).post(`/approvals/${again.id}/withdraw`).expect(200);
    expect((await as(admin).post(`/approvals/${again.id}/approve`, {}).expect(409)).body.code).toBe('NOT_PENDING');

    // Erasing the person drops what was waiting and keeps no account number.
    const waiting = (await as(ops).patch(`/parties/${supplier.id}`, { bankAccount: '555566667777' }).expect(200)).body.pendingChange;
    await as(admin).post(`/parties/${supplier.id}/anonymise`).expect(201);
    const erased = await ctx.prisma.changeRequest.findUniqueOrThrow({ where: { id: waiting.id } });
    expect(erased).toMatchObject({ status: 'WITHDRAWN', secretEnc: null });
  });

  it('adds and removes a lane rate only once approved; quotes use it only then', async () => {
    const customer = await world.customer();
    const body = { customerId: customer.id, originCity: 'Pune', destCity: 'Mumbai', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 30_000_00, validFrom: inDays(-1) };
    // A bad change is refused at once, not when the approver gets to it.
    await as(ops).post('/lane-rates', { ...body, customerId: '00000000-0000-4000-8000-000000000000' }).expect(404);
    const asked = (await as(ops).post('/lane-rates', body).expect(201)).body;
    expect(asked).toMatchObject({ pendingApproval: true, changeRequest: { kind: 'LANE_RATE_ADD', summary: expect.stringContaining('Pune to Mumbai') } });
    expect(await ctx.prisma.laneRate.count({ where: { customerId: customer.id } })).toBe(0);
    const approved = (await as(finance).post(`/approvals/${asked.changeRequest.id}/approve`, {}).expect(200)).body;
    const rate = await ctx.prisma.laneRate.findFirstOrThrow({ where: { customerId: customer.id } });
    expect(approved).toMatchObject({ status: 'APPROVED', resultId: rate.id, decidedBy: { id: finance.id } });
    expect(rate.ratePaise).toBe(30_000_00);

    const removal = (await as(finance).del(`/lane-rates/${rate.id}`).expect(200)).body;
    expect(removal.pendingApproval).toBe(true);
    expect(await ctx.prisma.laneRate.count({ where: { id: rate.id } })).toBe(1);
    await as(admin).post(`/approvals/${removal.changeRequest.id}/approve`, {}).expect(200);
    expect(await ctx.prisma.laneRate.count({ where: { id: rate.id } })).toBe(0);
  });

  it('adds and ends fare and earning rules only once approved, checking them again when approved', async () => {
    // Refused at once when the rule is wrong.
    expect((await as(finance).post('/fare-rules', rule({ serviceType: 'INTERCITY_FTL' })).expect(422)).body.code).toBe('SAME_CITY_ONLY');
    const asked = (await as(finance).post('/fare-rules', rule()).expect(201)).body;
    expect(asked.changeRequest).toMatchObject({ kind: 'FARE_RULE_ADD', summary: expect.stringContaining('Bengaluru') });
    expect(await ctx.prisma.fareRule.count()).toBe(0);
    await as(admin).post(`/approvals/${asked.changeRequest.id}/approve`, {}).expect(200);
    const fareRule = await ctx.prisma.fareRule.findFirstOrThrow();
    // Made by the person who asked, not the approver.
    expect(fareRule.createdById).toBe(finance.id);

    const end = (await as(admin).post(`/fare-rules/${fareRule.id}/end`, {}).expect(200)).body;
    expect(end.changeRequest.kind).toBe('FARE_RULE_END');
    expect((await ctx.prisma.fareRule.findUniqueOrThrow({ where: { id: fareRule.id } })).validTo).toBeNull();
    // Two changes to end the same rule: the second fails when approved, as the rule has ended by then.
    const end2 = (await as(finance).post(`/fare-rules/${fareRule.id}/end`, {}).expect(200)).body;
    await as(finance).post(`/approvals/${end.changeRequest.id}/approve`, {}).expect(200);
    expect((await ctx.prisma.fareRule.findUniqueOrThrow({ where: { id: fareRule.id } })).validTo).not.toBeNull();
    expect((await as(admin).post(`/approvals/${end2.changeRequest.id}/approve`, {}).expect(409)).body.code).toBe('RULE_ENDED');
    expect((await ctx.prisma.changeRequest.findUniqueOrThrow({ where: { id: end2.changeRequest.id } })).status).toBe('PENDING');

    const earn = (await as(admin).post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201)).body;
    expect(earn.changeRequest).toMatchObject({ kind: 'EARNING_RULE_ADD', summary: 'New driver earning rule: TATA_ACE, 80% of the fare, from ' + inDays(-1).slice(0, 10) });
    await as(finance).post(`/approvals/${earn.changeRequest.id}/approve`, {}).expect(200);
    expect(await ctx.prisma.earningRule.count()).toBe(1);
  });

  it('keeps a dispatch compliance rule as it is until a second person approves the change', async () => {
    const compliance = await ctx.staff('COMPLIANCE');
    const before = (await as(admin).get('/compliance/rules').expect(200)).body.find((r: { code: string }) => r.code === 'FASTAG');
    const asked = (await as(compliance).patch('/compliance/rules/FASTAG', { active: !before.active }).expect(200)).body;
    expect(asked.changeRequest).toMatchObject({ kind: 'COMPLIANCE_RULE', targetId: 'FASTAG', summary: `Compliance rule FASTAG: ${before.active ? 'turn off' : 'turn on'}` });
    expect((await ctx.prisma.complianceRule.findUniqueOrThrow({ where: { code: 'FASTAG' } })).active).toBe(before.active);
    await as(compliance).patch('/compliance/rules/NO_SUCH_RULE', { active: false }).expect(404);
    // The compliance officer is not an approver by default; an admin is.
    expect((await as(compliance).post(`/approvals/${asked.changeRequest.id}/approve`, {}).expect(403)).body.code).toBe('NOT_AN_APPROVER');
    await as(admin).post(`/approvals/${asked.changeRequest.id}/approve`, {}).expect(200);
    expect((await ctx.prisma.complianceRule.findUniqueOrThrow({ where: { code: 'FASTAG' } })).active).toBe(!before.active);
  });

  it('holds the settings groups it names, and the approvals settings themselves, for a second admin', async () => {
    const before = (await as(admin).get('/settings').expect(200)).body.gst.forwardRateBps;
    const gst = (await as(admin).put('/settings/gst', { value: { forwardRateBps: before === 500 ? 1800 : 500 } }).expect(200)).body;
    expect(gst).toMatchObject({ pendingApproval: true, changeRequest: { kind: 'SETTING', targetId: 'gst' } });
    expect((await as(admin).get('/settings').expect(200)).body.gst.forwardRateBps).toBe(before);
    // A value the group refuses is refused at once.
    expect((await as(admin).put('/settings/gst', { value: { forwardRateBps: 1200 } }).expect(422)).body.code).toBe('BAD_SETTING');
    await as(admin2).post(`/approvals/${gst.changeRequest.id}/approve`, {}).expect(200);
    expect((await as(admin).get('/settings').expect(200)).body.gst.forwardRateBps).toBe(before === 500 ? 1800 : 500);
    // A group not named changes at once.
    expect((await as(admin).put('/settings/cash', { value: { codNetFreight: true } }).expect(200)).body.cash.codNetFreight).toBe(true);
    // One admin cannot switch the checks off alone.
    const off = (await as(admin).put('/settings/approvals', { value: { bankDetails: false } }).expect(200)).body;
    expect(off.pendingApproval).toBe(true);
    expect((await as(admin).put('/settings/approvals', { value: { approverRoles: ['DRIVER'] } }).expect(422)).body.code).toBe('BAD_SETTING');
    await as(admin).post(`/approvals/${off.changeRequest.id}/withdraw`).expect(200);
  });

  it('holds changes to who can approve for another approver, so one admin cannot act alone (L45 review)', async () => {
    // A user who cannot approve is made, renamed and reset at once.
    const clerk = (await as(admin).post('/users', { email: `clerk${phone()}@test.local`, name: 'Clerk', role: 'OPS', password: 'a-long-enough-password' }).expect(201)).body;
    expect(clerk).toMatchObject({ role: 'OPS', active: true });
    await as(admin).patch(`/users/${clerk.id}`, { password: 'another-long-password' }).expect(200);
    // A new approver waits; its password is never shown.
    const email = `checker${phone()}@test.local`;
    const made = (await as(admin).post('/users', { email, name: 'Second checker', role: 'FINANCE', password: 'checker-password-123' }).expect(201)).body;
    expect(made).toMatchObject({ pendingApproval: true, changeRequest: { kind: 'USER_ACCESS', summary: `New user Second checker (${email}) with role FINANCE` } });
    expect(await ctx.prisma.user.count({ where: { email } })).toBe(0);
    const listed = JSON.stringify((await as(admin2).get('/approvals?status=PENDING').expect(200)).body);
    expect(listed).not.toContain('checker-password-123');
    expect(listed).not.toContain('$argon');
    expect((await as(admin).post(`/approvals/${made.changeRequest.id}/approve`, {}).expect(403)).body.code).toBe('SELF_APPROVAL');
    await as(admin2).post(`/approvals/${made.changeRequest.id}/approve`, {}).expect(200);
    const checker = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(checker).toMatchObject({ role: 'FINANCE', active: true });
    expect(checker.passwordHash).toBeTruthy();
    expect((await ctx.prisma.changeRequest.findUniqueOrThrow({ where: { id: made.changeRequest.id } })).secretEnc).toBeNull();
    // The admin can now log in as it only if they knew its password: they did not set it.
    await ctx.api().post('/auth/login', { email, password: 'checker-password-123' }).expect(200);

    // Resetting an approver's password, deactivating one, or making an operator an admin all wait.
    const hash = (await ctx.prisma.user.findUniqueOrThrow({ where: { id: finance.id } })).passwordHash;
    const reset = (await as(admin).patch(`/users/${finance.id}`, { password: 'admin-knows-this-one' }).expect(200)).body;
    expect(reset.changeRequest).toMatchObject({ kind: 'USER_ACCESS', targetId: finance.id, summary: 'Access of FINANCE user: new password' });
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: finance.id } })).passwordHash).toBe(hash);
    const deactivate = (await as(admin).patch(`/users/${admin2.id}`, { active: false }).expect(200)).body;
    expect(deactivate.pendingApproval).toBe(true);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: admin2.id } })).active).toBe(true);
    const promote = (await as(admin).patch(`/users/${ops.id}`, { role: 'ADMIN' }).expect(200)).body;
    expect(promote.changeRequest.summary).toBe('Access of OPS user: role OPS to ADMIN');
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: ops.id } })).role).toBe('OPS');
    // Renaming an approver changes nothing about approving.
    expect((await as(admin).patch(`/users/${finance.id}`, { name: 'Finance lead' }).expect(200)).body.name).toBe('Finance lead');
    // Approved, a reset takes effect and signs the account out.
    await as(admin2).post(`/approvals/${reset.changeRequest.id}/approve`, {}).expect(200);
    expect((await ctx.prisma.user.findUniqueOrThrow({ where: { id: finance.id } })).passwordHash).not.toBe(hash);
    for (const c of [deactivate, promote]) await as(admin).post(`/approvals/${c.changeRequest.id}/withdraw`).expect(200);
    await as(admin).patch(`/users/${admin.id}`, { active: false }).expect(422);
    await ctx.prisma.user.update({ where: { id: finance.id }, data: { name: 'FINANCE user' } });
    await ctx.prisma.user.update({ where: { id: checker.id }, data: { active: false } });
  });

  it('applies only the fields a settings change changed, so approving an older one keeps a newer one (L45 review)', async () => {
    const gst = (await as(admin).get('/settings').expect(200)).body.gst;
    const fwd = gst.forwardRateBps === 500 ? 1800 : 500;
    // Two admins each save the whole group from the same starting values, changing different fields.
    const a = (await as(admin).put('/settings/gst', { value: { ...gst, forwardRateBps: fwd } }).expect(200)).body;
    const b = (await as(admin2).put('/settings/gst', { value: { ...gst, deliveryRateBps: gst.deliveryRateBps + 100 } }).expect(200)).body;
    expect(a.changeRequest.payload).toEqual({ value: { forwardRateBps: fwd } });
    expect(b.changeRequest.payload).toEqual({ value: { deliveryRateBps: gst.deliveryRateBps + 100 } });
    await as(admin2).post(`/approvals/${a.changeRequest.id}/approve`, {}).expect(200);
    await as(admin).post(`/approvals/${b.changeRequest.id}/approve`, {}).expect(200);
    expect((await as(admin).get('/settings').expect(200)).body.gst).toEqual({ forwardRateBps: fwd, deliveryRateBps: gst.deliveryRateBps + 100 });
    // Saving the group as it stands asks for nothing.
    const now = (await as(admin).get('/settings').expect(200)).body.gst;
    expect((await as(admin).put('/settings/gst', { value: now }).expect(200)).body.gst).toEqual(now);
    expect(await ctx.prisma.changeRequest.count({ where: { kind: 'SETTING', targetId: 'gst', status: 'PENDING' } })).toBe(0);
  });

  it("drops an erased customer's name from its lane rate requests (L45 review)", async () => {
    const person = (await as(admin).post('/parties', { kind: 'PERSON', roles: ['CUSTOMER'], name: 'Meena Iyer', phone: phone() }).expect(201)).body;
    const lane = { customerId: person.id, originCity: 'Pune', destCity: 'Goa', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 40_000_00, validFrom: inDays(-1) };
    const added = (await as(ops).post('/lane-rates', lane).expect(201)).body;
    await as(finance).post(`/approvals/${added.changeRequest.id}/approve`, {}).expect(200);
    const waiting = (await as(ops).post('/lane-rates', { ...lane, destCity: 'Kolhapur' }).expect(201)).body;
    const rate = await ctx.prisma.laneRate.findFirstOrThrow({ where: { customerId: person.id } });
    const removal = (await as(finance).del(`/lane-rates/${rate.id}`).expect(200)).body;
    expect(removal.changeRequest.summary).toContain('Meena Iyer');
    await as(admin).post(`/parties/${person.id}/anonymise`).expect(201);
    const rows = await ctx.prisma.changeRequest.findMany({ where: { id: { in: [added.changeRequest.id, waiting.changeRequest.id, removal.changeRequest.id] } }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.status, r.summary])).toEqual([
      ['APPROVED', 'Lane rate of an erased customer'],
      ['WITHDRAWN', 'Lane rate of an erased customer'],
      ['WITHDRAWN', 'Lane rate of an erased customer'],
    ]);
    expect(JSON.stringify((await as(admin).get('/approvals').expect(200)).body)).not.toContain('Meena Iyer');
  });

  it('applies a change at once, and records it, when nobody else could approve it', async () => {
    // Only finance may approve, and the only finance user asks.
    await turnOn({ approverRoles: ['FINANCE'] });
    try {
      const customer = await world.customer();
      const out = (await as(finance).post('/lane-rates', { customerId: customer.id, originCity: 'Pune', destCity: 'Nashik', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 12_000_00, validFrom: inDays(-1) }).expect(201)).body;
      expect(out).toMatchObject({ customerId: customer.id, ratePaise: 12_000_00 });
      const record = await ctx.prisma.changeRequest.findFirstOrThrow({ where: { kind: 'LANE_RATE_ADD', resultId: out.id } });
      expect(record).toMatchObject({ status: 'APPROVED', requestedById: finance.id, decidedById: finance.id, note: 'No other approver: applied at once' });
      // An admin asking still waits for the finance user.
      const waits = (await as(admin).post('/lane-rates', { customerId: customer.id, originCity: 'Pune', destCity: 'Satara', vehicleType: 'TRUCK_22FT', basis: 'PER_TRIP', ratePaise: 9_000_00, validFrom: inDays(-1) }).expect(201)).body;
      expect(waits.pendingApproval).toBe(true);
      expect((await as(admin2).post(`/approvals/${waits.changeRequest.id}/approve`, {}).expect(403)).body.code).toBe('NOT_AN_APPROVER');
      expect((await as(ops).get('/approvals/count').expect(200)).body.pending).toBeGreaterThanOrEqual(1);
    } finally {
      await turnOn();
    }
  });
});
