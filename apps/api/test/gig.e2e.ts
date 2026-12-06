import { Prisma } from '@prisma/client';
import { MockPushTransport, PushService } from '../src/modules/push';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Duties to platform drivers under the Karnataka gig-worker Act 2025 (GIG-2; task L24). */
describe('gig-worker duties', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const DAY = 86_400_000;
  const text = (lang: string, v: string) => `${lang.toUpperCase()} ${v}: you may refuse any order without any effect on later offers. Payment is weekly with reasons for every deduction.`;
  const terms = (version: string, effectiveFrom: string) => ({
    version, effectiveFrom, changeSummary: `Terms ${version}`, text: { en: text('en', version), hi: text('hi', version), kn: text('kn', version) },
  });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  describe('terms (s.12)', () => {
    it('publishes versions with 14 days\' notice and keeps each driver\'s acceptance', async () => {
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post('/driver-terms', terms('v1', new Date().toISOString())).expect(403);
      expect((await A().post('/driver-terms', terms('v1', inDays(-1))).expect(422)).body.code).toBe('NOTICE_TOO_SHORT');
      await A().post('/driver-terms', terms('v1', new Date().toISOString())).expect(201);

      const owner = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(owner.id));
      const seen = (await D.get('/partner/terms?lang=kn').expect(200)).body;
      expect(seen).toMatchObject({ current: { version: 'v1', text: text('kn', 'v1'), accepted: false }, upcoming: null });
      await D.post('/partner/terms/accept', { version: 'v1', language: 'kn' }).expect(201);
      expect((await D.post('/partner/terms/accept', { version: 'v1', language: 'kn' }).expect(201)).body.current.accepted).toBe(true);
      expect(await ctx.prisma.consent.count({ where: { partyId: owner.id, purpose: 'DRIVER_TERMS' } })).toBe(1);

      // A change needs 14 days' notice; the driver is told at once, sees it coming and may accept it early.
      await D.post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/gig-terms', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }).expect(201);
      expect((await A().post('/driver-terms', terms('v2', inDays(10))).expect(422)).body.code).toBe('NOTICE_TOO_SHORT');
      await A().post('/driver-terms', terms('v2', inDays(15))).expect(201);
      await ctx.app.get(PushService).settled();
      expect(MockPushTransport.sent.filter((x) => x.endpoint.endsWith('gig-terms')).map((x) => x.payload.kind)).toEqual(['TERMS_CHANGED']);
      expect((await A().post('/driver-terms', terms('v2', inDays(20))).expect(409)).body.code).toBe('DUPLICATE');
      expect((await A().post('/driver-terms', terms('v1.5', inDays(14.5))).expect(409)).body.code).toBe('TERMS_ORDER');
      const next = (await D.get('/partner/terms').expect(200)).body;
      expect(next).toMatchObject({ current: { version: 'v1', accepted: true }, upcoming: { version: 'v2', accepted: false, text: text('en', 'v2') } });
      expect((await D.post('/partner/terms/accept', { version: 'v9', language: 'en' }).expect(422)).body.code).toBe('UNKNOWN_TERMS');
      await D.post('/partner/terms/accept', { version: 'v2', language: 'en' }).expect(201);
      const list = (await A().get('/driver-terms').expect(200)).body;
      expect(list.map((v: { version: string; acceptedBy: number }) => [v.version, v.acceptedBy])).toEqual([['v2', 1], ['v1', 1]]);
      // Customers and staff have no driver terms.
      await A().get('/partner/terms').expect(403);
    });
  });

  describe('automated decisions (s.13)', () => {
    it('explains dispatch, refusals, fares, earnings and payouts from the settings, in each language', async () => {
      await A().put('/settings/dispatch', { value: { radiusStepsM: [1500, 5000], offerTimeoutSec: 45 } }).expect(200);
      await A().put('/settings/gig', { value: { supportName: 'Partner desk', supportPhone: '9876500000', disputeCommittee: 'A. Rao (chair), S. Khan, a driver member', boardContact: 'Karnataka Platform-based Gig Workers Welfare Board, Bengaluru' } }).expect(200);
      await A().post('/earning-rules', { vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 8000, validFrom: inDays(-1) }).expect(201);
      const en = (await ctx.api().get('/public/partner-explainer?lang=en').expect(200)).body;
      const byTopic = Object.fromEntries(en.sections.map((s: { topic: string; text: string }) => [s.topic, s.text]));
      expect(Object.keys(byTopic)).toEqual(['DISPATCH', 'REFUSING', 'FARES', 'EARNINGS', 'RATINGS', 'PAYOUTS']);
      expect(byTopic.DISPATCH).toContain('1.5, 5 km');
      expect(byTopic.DISPATCH).toContain('45 seconds');
      expect(byTopic.EARNINGS).toContain('TATA_ACE: 80% of the fare');
      expect(byTopic.PAYOUTS).toContain('within 7 days');
      expect(en.contact).toMatchObject({ support: { name: 'Partner desk', phone: '9876500000' }, disputeCommittee: expect.stringContaining('A. Rao'), board: expect.stringContaining('Welfare Board') });
      const kn = (await ctx.api().get('/public/partner-explainer?lang=kn').expect(200)).body;
      expect(kn.language).toBe('kn');
      expect(kn.sections[0].text).toContain('45 ಸೆಕೆಂಡು');
      // The periods default to the Act's and are kept to sane ranges; their legal reading is the client's (L46).
      await A().put('/settings/gig', { value: { payoutDays: 91 } }).expect(422);
      expect((await A().put('/settings/gig', { value: { payoutDays: 6.5 } }).expect(422)).body.code).toBe('BAD_SETTING');
      await A().put('/settings/gig', { value: { noticeDays: 181 } }).expect(422);
      await A().put('/settings/gig', { value: { supportPhone: 'call the office' } }).expect(422);
      await A().put('/settings/gig', { value: { supportEmail: 'desk-at-example' } }).expect(422);
      await A().put('/settings/gig', { value: { supportEmail: 'desk@example.in' } }).expect(200);
    });
  });

  describe('deactivation (s.14)', () => {
    it('gives notice with reasons, takes effect after 14 days, and hears an appeal first', async () => {
      const compliance = await ctx.staff('COMPLIANCE');
      const C = ctx.api(compliance.token);
      const owner = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(owner.id));

      // Setting a driver's status by hand is refused: it goes through a notice.
      expect((await A().post(`/parties/${owner.id}/status`, { status: 'SUSPENDED' }).expect(422)).body.code).toBe('DEACTIVATION_NEEDED');
      await C.post(`/parties/${owner.id}/deactivations`, { ground: 'SLOW', reasons: 'Not a listed ground at all, so it is refused.' }).expect(400);
      await C.post(`/parties/${owner.id}/deactivations`, { ground: 'FRAUD', reasons: 'short' }).expect(400);
      const before = Date.now();
      const d = (await C.post(`/parties/${owner.id}/deactivations`, { ground: 'FRAUD', reasons: 'Trip TR-1 was marked delivered 40 km from the drop on 2 Dec; the receiver says nothing arrived.' }).expect(201)).body;
      expect(d).toMatchObject({ status: 'NOTICE', immediate: false });
      expect(new Date(d.effectiveAt).getTime() - before).toBeGreaterThanOrEqual(14 * DAY - 5000);
      expect((await C.post(`/parties/${owner.id}/deactivations`, { ground: 'FRAUD', reasons: 'A second notice while one is open is refused.' }).expect(409)).body.code).toBe('DEACTIVATION_OPEN');
      const notices = ctx.notifier.sent.filter((m) => m.kind === 'DEACTIVATION_NOTICE');
      expect(notices).toHaveLength(1);
      // The notice says whom to call when the app cannot be opened.
      expect(notices[0].message).toContain('call 9876500000');

      // The driver keeps working during the notice and sees the reasons in their language.
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: owner.id } })).status).toBe('ACTIVE');
      const mine = (await D.get('/partner/deactivations?lang=hi').expect(200)).body;
      expect(mine.items[0]).toMatchObject({ ground: 'FRAUD', groundText: expect.stringContaining('धोखाधड़ी'), reasons: expect.stringContaining('40 km'), canAppeal: true });
      // Another driver cannot see or appeal it.
      const other = await world.ownerDriver();
      const O = ctx.api(await ctx.tokenForParty(other.id));
      expect((await O.get('/partner/deactivations').expect(200)).body.items).toEqual([]);
      await O.post(`/partner/deactivations/${d.id}/appeal`, { text: 'Not mine but I will try anyway.' }).expect(404);

      await D.post(`/partner/deactivations/${d.id}/appeal`, { text: 'The receiver was not home; I have the call log and a photo at the gate.' }).expect(201);
      expect((await D.post(`/partner/deactivations/${d.id}/appeal`, { text: 'Appealing a second time here.' }).expect(409)).body.code).toBe('APPEAL_MADE');

      // The date passes with the appeal open: nothing happens until it is decided.
      await ctx.prisma.deactivation.update({ where: { id: d.id }, data: { effectiveAt: new Date(Date.now() - 1000) } });
      expect((await A().post('/deactivations/run').expect(201)).body.applied).toBe(0);
      expect((await A().get('/deactivations?appealPending=true').expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([d.id]);

      // The person who issued the notice does not decide the appeal.
      expect((await C.post(`/deactivations/${d.id}/appeal-decision`, { reverse: false, note: 'I stand by my own notice.' }).expect(409)).body.code).toBe('SAME_PERSON');
      const upheld = (await A().post(`/deactivations/${d.id}/appeal-decision`, { reverse: false, note: 'The GPS trail shows the vehicle never went near the drop.' }).expect(201)).body;
      expect(upheld).toMatchObject({ appealDecision: 'UPHELD', status: 'IN_EFFECT' });
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: owner.id } })).status).toBe('SUSPENDED');
      expect((await A().post(`/deactivations/${d.id}/appeal-decision`, { reverse: true, note: 'Deciding it a second time.' }).expect(409)).body.code).toBe('APPEAL_DECIDED');

      // Reinstating goes through the deactivation, not the status.
      expect((await A().post(`/parties/${owner.id}/status`, { status: 'ACTIVE' }).expect(409)).body.code).toBe('DEACTIVATION_IN_EFFECT');
      expect((await C.post(`/deactivations/${d.id}/withdraw`, { note: 'New evidence from the customer.' }).expect(201)).body.status).toBe('WITHDRAWN');
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: owner.id } })).status).toBe('ACTIVE');
      // The driver can sign in again.
      const code = (await ctx.api().post('/auth/otp/request', { phone: owner.phone }).expect(200)).body.devCode;
      await ctx.api().post('/auth/otp/verify', { phone: owner.phone, code }).expect(200);
    });

    it('applies a notice on its date, suspends at once only for harm to people, and reverses on appeal', async () => {
      const a = await world.ownerDriver();
      const n = (await A().post(`/parties/${a.id}/deactivations`, { ground: 'INVALID_DOCUMENTS', reasons: 'The licence on file was found to be forged by the RTO on 1 Dec.' }).expect(201)).body;
      expect((await A().post('/deactivations/run').expect(201)).body.applied).toBe(0);
      await ctx.prisma.deactivation.update({ where: { id: n.id }, data: { effectiveAt: new Date(Date.now() - 1000) } });
      expect((await A().post('/deactivations/run').expect(201)).body.applied).toBe(1);
      expect((await A().post('/deactivations/run').expect(201)).body.applied).toBe(0);
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('SUSPENDED');
      expect(await ctx.prisma.user.findFirstOrThrow({ where: { partyId: a.id } })).toMatchObject({ active: false });

      const b = await world.ownerDriver();
      const now = (await A().post(`/parties/${b.id}/deactivations`, { ground: 'HARM_TO_PEOPLE', reasons: 'The customer reports being threatened at the drop on 3 Dec; police complaint filed.' }).expect(201)).body;
      expect(now).toMatchObject({ status: 'IN_EFFECT', immediate: true });
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('SUSPENDED');
      expect(await ctx.prisma.user.findFirstOrThrow({ where: { partyId: b.id } })).toMatchObject({ active: false });
      // The appeal can still be made (staff record it from a call, or the driver signs in after reinstatement).
      await ctx.prisma.deactivation.update({ where: { id: now.id }, data: { appealText: 'It was the customer who shouted at me.', appealAt: new Date() } });
      const second = await ctx.staff('ADMIN');
      const reversed = (await ctx.api(second.token).post(`/deactivations/${now.id}/appeal-decision`, { reverse: true, note: 'The dashcam shows the driver did not threaten anyone.' }).expect(201)).body;
      expect(reversed).toMatchObject({ status: 'REVERSED', appealDecision: 'REVERSED' });
      expect((await ctx.prisma.party.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('ACTIVE');
      expect(ctx.notifier.sent.filter((m) => m.kind === 'APPEAL_DECIDED')).toHaveLength(2);

      // Only drivers get notices; other parties' status is set directly.
      const agency = await world.agency();
      expect((await A().post(`/parties/${agency.id}/deactivations`, { ground: 'FRAUD', reasons: 'An agency is not a platform driver.' }).expect(422)).body.code).toBe('NOT_A_DRIVER');
      await A().post(`/parties/${agency.id}/status`, { status: 'SUSPENDED' }).expect(201);
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).post(`/parties/${a.id}/deactivations`, { ground: 'FRAUD', reasons: 'Operations cannot issue notices.' }).expect(403);
    });

    const HARM = { ground: 'HARM_TO_PEOPLE', reasons: 'Threatened the receiver at the drop on 4 Dec; police complaint filed.' };
    const FRAUD = { ground: 'FRAUD', reasons: 'Trip receipts for 3 Dec do not match the toll records on the route.' };
    const statusOf = async (id: string) => (await ctx.prisma.party.findUniqueOrThrow({ where: { id } })).status;

    it('lets staff write down the appeal of a driver who cannot sign in', async () => {
      const b = await world.ownerDriver();
      const d = (await A().post(`/parties/${b.id}/deactivations`, HARM).expect(201)).body;
      // Suspended: the login is closed, so the appeal comes by phone.
      expect((await ctx.api().post('/auth/otp/request', { phone: b.phone }).expect(200)).body.devCode).toBeUndefined();
      const compliance = await ctx.staff('COMPLIANCE');
      const recorded = (await ctx.api(compliance.token).post(`/deactivations/${d.id}/appeal`, { text: 'Called the desk: says the receiver shouted first; a loader saw it.' }).expect(201)).body;
      expect(recorded).toMatchObject({ appealCapturedById: compliance.id, appealText: expect.stringContaining('loader') });
      expect((await A().post(`/deactivations/${d.id}/appeal`, { text: 'A second appeal is not taken.' }).expect(409)).body.code).toBe('APPEAL_MADE');
      await ctx.api((await ctx.staff('OPS')).token).post(`/deactivations/${d.id}/appeal`, { text: 'Operations cannot record one.' }).expect(403);
      await ctx.api((await ctx.staff('ADMIN')).token).post(`/deactivations/${d.id}/appeal-decision`, { reverse: true, note: 'The loader confirms the driver did not threaten anyone.' }).expect(201);
      expect(await statusOf(b.id)).toBe('ACTIVE');
    });

    it('withdraws or reverses a notice before its date without touching the driver, and decides only open notices', async () => {
      const c = await world.ownerDriver();
      const n = (await A().post(`/parties/${c.id}/deactivations`, FRAUD).expect(201)).body;
      expect((await A().post(`/deactivations/${n.id}/withdraw`, { note: 'Toll records were for another vehicle.' }).expect(201)).body.status).toBe('WITHDRAWN');
      expect(await statusOf(c.id)).toBe('ACTIVE');
      expect((await A().post(`/deactivations/${n.id}/withdraw`, { note: 'Again.' }).expect(409)).body.code).toBe('NOT_OPEN');
      // A closed notice takes no appeal, from the driver or written down by staff.
      expect((await ctx.api(await ctx.tokenForParty(c.id)).post(`/partner/deactivations/${n.id}/appeal`, { text: 'Appealing a notice that was withdrawn.' }).expect(409)).body.code).toBe('NOT_OPEN');
      expect((await A().post(`/deactivations/${n.id}/appeal`, { text: 'Recording an appeal on a withdrawn notice.' }).expect(409)).body.code).toBe('NOT_OPEN');

      // An appeal waiting on a withdrawn notice is not decided afterwards.
      const n2 = (await A().post(`/parties/${c.id}/deactivations`, FRAUD).expect(201)).body;
      const D = ctx.api(await ctx.tokenForParty(c.id));
      await D.post(`/partner/deactivations/${n2.id}/appeal`, { text: 'These receipts are genuine; I can show the originals.' }).expect(201);
      await A().post(`/deactivations/${n2.id}/withdraw`, { note: 'Withdrawn after the originals were seen.' }).expect(201);
      const second = await ctx.staff('ADMIN');
      expect((await ctx.api(second.token).post(`/deactivations/${n2.id}/appeal-decision`, { reverse: true, note: 'Too late to decide this one.' }).expect(409)).body.code).toBe('NOT_OPEN');

      // Reversed on appeal during the notice: the driver was never suspended and stays active.
      const n3 = (await A().post(`/parties/${c.id}/deactivations`, FRAUD).expect(201)).body;
      expect((await ctx.api(second.token).post(`/deactivations/${n3.id}/appeal-decision`, { reverse: true, note: 'Deciding with no appeal made.' }).expect(409)).body.code).toBe('NO_APPEAL');
      await D.post(`/partner/deactivations/${n3.id}/appeal`, { text: 'The toll booth camera shows my vehicle there.' }).expect(201);
      expect((await ctx.api(second.token).post(`/deactivations/${n3.id}/appeal-decision`, { reverse: true, note: 'The camera footage clears the driver.' }).expect(201)).body.status).toBe('REVERSED');
      expect(await statusOf(c.id)).toBe('ACTIVE');

      // Upheld before its date: still a notice until the date comes.
      const n4 = (await A().post(`/parties/${c.id}/deactivations`, FRAUD).expect(201)).body;
      await D.post(`/partner/deactivations/${n4.id}/appeal`, { text: 'Please look at the receipts again.' }).expect(201);
      expect((await ctx.api(second.token).post(`/deactivations/${n4.id}/appeal-decision`, { reverse: false, note: 'The receipts were altered; the notice stands.' }).expect(201)).body.status).toBe('NOTICE');
      expect(await statusOf(c.id)).toBe('ACTIVE');
    });

    it('deactivates only active drivers, and never reinstates an erased one or one locked out by hand', async () => {
      // An applicant not yet approved is refused instead.
      const applicant = (await A().post('/parties', { kind: 'PERSON', roles: ['DRIVER'], name: 'New Applicant', phone: phone() }).expect(201)).body;
      expect((await A().post(`/parties/${applicant.id}/deactivations`, FRAUD).expect(409)).body.code).toBe('DRIVER_NOT_ACTIVE');
      // Sending an active driver back to pending is a suspension by another name.
      const e = await world.ownerDriver();
      expect((await A().post(`/parties/${e.id}/status`, { status: 'PENDING' }).expect(422)).body.code).toBe('DEACTIVATION_NEEDED');
      // A partner login is not switched off (or on) by hand.
      const login = await ctx.prisma.user.findFirstOrThrow({ where: { partyId: e.id } });
      expect((await A().patch(`/users/${login.id}`, { active: false }).expect(422)).body.code).toBe('PARTNER_LOGIN');
      // (A staff login cannot be turned into a partner one either: the role must be a staff role.)
      await A().patch(`/users/${(await ctx.staff('OPS')).id}`, { role: 'DRIVER' }).expect(400);

      // Erased while deactivated: withdrawing the notice leaves the record suspended.
      const d = (await A().post(`/parties/${e.id}/deactivations`, HARM).expect(201)).body;
      await A().post(`/parties/${e.id}/anonymise`).expect(201);
      await A().post(`/deactivations/${d.id}/withdraw`, { note: 'Closed after the erasure request.' }).expect(201);
      expect(await statusOf(e.id)).toBe('SUSPENDED');
      expect((await A().post(`/parties/${e.id}/deactivations`, FRAUD).expect(409)).body.code).toBe('DRIVER_NOT_ACTIVE');
      expect((await A().post(`/parties/${e.id}/status`, { status: 'ACTIVE' }).expect(409)).body.code).toBe('ERASED');
      expect(await statusOf(e.id)).toBe('SUSPENDED');
    });

    it('puts the status right when it drifted from the deactivations', async () => {
      const f = await world.ownerDriver();
      await A().post(`/parties/${f.id}/deactivations`, HARM).expect(201);
      // As if the suspension had failed after the deactivation was saved.
      await ctx.prisma.party.update({ where: { id: f.id }, data: { status: 'ACTIVE' } });
      await A().post('/deactivations/run').expect(201);
      expect(await statusOf(f.id)).toBe('SUSPENDED');
      expect(await ctx.prisma.user.findFirstOrThrow({ where: { partyId: f.id } })).toMatchObject({ active: false });
    });
  });

  describe('payouts (s.15) and the State report (s.21)', () => {
    it('shows each payout\'s due date and every deduction with its reason, and flags late ones', async () => {
      const w = await world.delivered({ hirePricePaise: 20_000_00 });
      await A().post(`/trips/${w.trip.id}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'SHORTAGE', amountPaise: 500_00 }).expect(201);
      expect((await A().post(`/trips/${w.trip.id}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'OTHER', amountPaise: 100_00 }).expect(422)).body.code).toBe('REASON_REQUIRED');
      await A().post(`/trips/${w.trip.id}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'OTHER', amountPaise: 100_00, note: 'Tarpaulin not returned' }).expect(201);
      // What the customer is charged is not the driver's addition or deduction.
      await A().post(`/trips/${w.trip.id}/charges`, { side: 'CUSTOMER', effect: 'ADD', kind: 'DETENTION', amountPaise: 300_00, note: 'Held at the gate for a day' }).expect(201);
      const D = ctx.api(await ctx.tokenForParty(w.owner.id));
      const p = (await D.get('/partner/payouts').expect(200)).body;
      expect(p).toMatchObject({ payoutDays: 7, items: [{ tripNo: w.trip.tripNo, status: 'NOT_STARTED', late: false, hirePaise: 20_000_00 }] });
      expect(p.items[0].deductions).toEqual([
        { kind: 'SHORTAGE', amountPaise: 500_00, reason: 'Goods short at delivery' },
        { kind: 'OTHER', amountPaise: 100_00, reason: 'Tarpaulin not returned' },
      ]);
      expect(p.items[0].additions).toEqual([]);

      // A second driver, paid on time, delivered just as long ago; they see only their own payouts.
      const finance = await ctx.staff('FINANCE');
      const F = ctx.api(finance.token);
      const w2 = await world.delivered({ hirePricePaise: 10_000_00 });
      const s2 = (await A().post(`/trips/${w2.trip.id}/settlement`).expect(201)).body;
      await F.post(`/settlements/${s2.id}/approve`).expect(201);
      await F.post(`/settlements/${s2.id}/pay`, { reference: 'UTR777' }).expect(201);
      const D2 = ctx.api(await ctx.tokenForParty(w2.owner.id));
      expect((await D2.get('/partner/payouts').expect(200)).body.items.map((x: { tripNo: string }) => x.tripNo)).toEqual([w2.trip.tripNo]);

      // Eight days after delivery with no payment: late, and an alert for staff (not for the one paid).
      await ctx.prisma.pod.updateMany({ where: { tripId: { in: [w.trip.id, w2.trip.id] } }, data: { submittedAt: new Date(Date.now() - 8 * DAY) } });
      expect((await D.get('/partner/payouts').expect(200)).body.items[0].late).toBe(true);
      await A().post('/alerts/scan').expect(201);
      const alerts = (await A().get('/alerts?status=OPEN&pageSize=200').expect(200)).body.items.filter((a: { type: string }) => a.type === 'PAYOUT_LATE');
      expect(alerts.map((a: { subjectId: string }) => a.subjectId)).toEqual([w.trip.id]);

      // Paid: no longer late, and on the State report with the worker's IDs.
      const s = (await A().post(`/trips/${w.trip.id}/settlement`).expect(201)).body;
      await F.post(`/settlements/${s.id}/approve`).expect(201);
      await F.post(`/settlements/${s.id}/pay`, { reference: 'UTR123456' }).expect(201);
      const paid = (await D.get('/partner/payouts').expect(200)).body.items[0];
      expect(paid).toMatchObject({ status: 'PAID', late: false, paymentReference: 'UTR123456', netPayablePaise: s.netPayablePaise });

      await A().patch(`/parties/${w.owner.id}`, { eshramUan: '123412341234', stateWorkerId: 'KA-GIG-0001' }).expect(200);
      await A().patch(`/parties/${w.owner.id}`, { eshramUan: '1234' }).expect(400);
      const from = new Date(Date.now() - DAY).toISOString();
      const to = new Date(Date.now() + DAY).toISOString();
      // The second driver has only one of the two IDs: counted as missing.
      await A().patch(`/parties/${w2.owner.id}`, { eshramUan: '999988887777' }).expect(200);
      // A paid supplier that is not a driver (an owner who no longer drives) is not on the report.
      const w3 = await world.delivered({ hirePricePaise: 5_000_00 });
      const s3 = (await A().post(`/trips/${w3.trip.id}/settlement`).expect(201)).body;
      await F.post(`/settlements/${s3.id}/approve`).expect(201);
      await F.post(`/settlements/${s3.id}/pay`, { reference: 'UTR555' }).expect(201);
      await ctx.prisma.party.update({ where: { id: w3.owner.id }, data: { roles: ['OWNER'] } });
      const report = (await F.get(`/gig/transactions?from=${from}&to=${to}`).expect(200)).body;
      const mineOnly = (x: { workerId: string }) => [w.owner.id, w2.owner.id, w3.owner.id].includes(x.workerId);
      expect(report.items.filter(mineOnly).map((x: { tripNo: string }) => x.tripNo).sort()).toEqual([w.trip.tripNo, w2.trip.tripNo].sort());
      expect(report.items.find((x: { tripNo: string }) => x.tripNo === w.trip.tripNo)).toMatchObject({ eshramUan: '123412341234', stateWorkerId: 'KA-GIG-0001', netPayablePaise: s.netPayablePaise, paymentReference: 'UTR123456' });
      expect(report.workers.filter(mineOnly).map((x: { workerId: string; payouts: number }) => [x.workerId, x.payouts]).sort()).toEqual([[w.owner.id, 1], [w2.owner.id, 1]].sort());
      expect(report.missingIds).toBeGreaterThanOrEqual(1);
      expect(report.workers.filter((x: { eshramUan: string | null; stateWorkerId: string | null }) => !x.eshramUan || !x.stateWorkerId)).toHaveLength(report.missingIds);
      const csv = await F.get(`/gig/transactions?from=${from}&to=${to}&format=csv`).expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text.split('\r\n')[0]).toBe('paidAt,workerId,workerName,eshramUan,stateWorkerId,tripNo,vehicleType,state,deliveredAt,grossPaise,deductionsPaise,tdsPaise,netPayablePaise,paymentReference');
      expect(csv.text).toContain('"KA-GIG-0001"');
      await F.get(`/gig/transactions?from=${to}&to=${from}`).expect(400);
      await ctx.api((await ctx.staff('OPS')).token).get(`/gig/transactions?from=${from}&to=${to}`).expect(403);
    });
  });

  describe('dispute committee (s.22)', () => {
    it('takes a driver\'s grievance with a 14-day clock and shows the Board after the action report', async () => {
      const owner = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(owner.id));
      await D.post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/gig-driver', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } }).expect(201);
      const before = Date.now();
      const t = (await D.post('/partner/tickets', { category: 'PAYMENT', description: 'My payment for last week has not come and nobody answers.' }).expect(201)).body;
      expect(t).toMatchObject({ status: 'OPEN', category: 'PAYMENT', forDriver: true });
      expect(new Date(t.resolveDueAt).getTime() - before).toBeLessThanOrEqual(14 * DAY + 5000);
      expect((await D.post('/partner/tickets', { category: 'DAMAGE', description: 'Drivers do not file damage claims here.' }).expect(422)).body.code).toBe('WRONG_CATEGORY');
      expect((await D.post('/partner/tickets', { category: 'PAYMENT', description: 'Asking for a sum through the desk.', claimedRupees: 500 }).expect(422)).body.code).toBe('NOT_FOR_DRIVERS');
      // A customer ticket of the same party (an owner who also books) is not on the driver desk.
      const src = await ctx.prisma.ticket.findUniqueOrThrow({ where: { id: t.id } });
      const { id: _id, ...copy } = src;
      const asCustomer = await ctx.prisma.ticket.create({ data: { ...copy, ticketNo: `${src.ticketNo}-C`, forDriver: false } as unknown as Prisma.TicketUncheckedCreateInput });
      await D.get(`/partner/tickets/${asCustomer.id}`).expect(404);
      expect((await D.get('/partner/tickets').expect(200)).body).toMatchObject({ total: 1, contact: { board: expect.stringContaining('Welfare Board') } });
      expect((await A().get('/tickets?forDriver=true').expect(200)).body.items.map((x: { id: string }) => x.id)).toEqual([t.id]);
      await A().post(`/tickets/${t.id}/resolve`, { resolution: 'Committee met on 5 Dec: payment released by UTR 998877; the delay was a bank holiday.' }).expect(201);
      const done = (await D.get(`/partner/tickets/${t.id}`).expect(200)).body;
      expect(done).toMatchObject({ status: 'RESOLVED', resolution: expect.stringContaining('UTR 998877'), contact: { board: expect.stringContaining('Welfare Board') } });
      expect(done.grievanceOfficer).toBeUndefined();
      expect(done.messages[0]).toMatchObject({ side: 'DRIVER', body: expect.stringContaining('nobody answers') });
      await ctx.app.get(PushService).settled();
      expect(MockPushTransport.sent.filter((x) => x.endpoint.endsWith('gig-driver')).map((x) => x.payload.kind)).toEqual(['TICKET_RECEIVED', 'TICKET_RESOLVED']);

      // An agency's driver logs in as a driver, not a supplier, and has the same desk.
      const agency = await world.agency();
      const hired = await world.agencyDriver(agency.id);
      const H = ctx.api(await ctx.tokenForParty(hired.id));
      await H.post('/partner/tickets', { category: 'ALLOCATION', description: 'I am never offered trips near my home in Peenya.' }).expect(201);
      expect((await H.get('/partner/tickets').expect(200)).body.total).toBe(1);
      await H.get('/partner/terms').expect(200);
      expect((await H.get('/partner/deactivations').expect(200)).body.items).toEqual([]);
      // A customer category is not a driver's, and a customer cannot use the driver desk.
      await A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
      const c = (await ctx.api().post('/booking/auth/otp/request', { phone: '9123456780' }).expect(200)).body;
      const cust = (await ctx.api().post('/booking/auth/otp/verify', { phone: '9123456780', code: c.devCode, name: 'Asha', termsVersion: 'v1' }).expect(200)).body;
      await ctx.api(cust.accessToken).post('/partner/tickets', { category: 'PAYMENT', description: 'A customer at the driver desk.' }).expect(403);
      expect((await ctx.api(cust.accessToken).post('/booking/tickets', { category: 'PAYMENT', description: 'A driver category at the customer desk.' }).expect(422)).body.code).toBe('WRONG_CATEGORY');
    });
  });

  describe('periods from the settings (L46)', () => {
    it('takes the notice for a change to the terms from the settings, so a changed law needs no code', async () => {
      await A().put('/settings/gig', { value: { termsNoticeDays: 30 } }).expect(200);
      try {
        const refused = (await A().post('/driver-terms', terms('v90', inDays(20))).expect(422)).body;
        expect(refused).toMatchObject({ code: 'NOTICE_TOO_SHORT', message: expect.stringContaining('30 days') });
        // A period beyond the Act's old ceiling is accepted: the reading of the law is the client's (a second person approves).
        await A().put('/settings/gig', { value: { payoutDays: 10 } }).expect(200);
        expect((await A().put('/settings/gig', { value: { payoutDays: 0 } }).expect(422)).body.code).toBe('BAD_SETTING');
      } finally {
        await A().put('/settings/gig', { value: { termsNoticeDays: 14, payoutDays: 7 } }).expect(200);
      }
    });
  });
});
