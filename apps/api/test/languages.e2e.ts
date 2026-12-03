import { MockMessaging } from '../src/messaging/mock';
import { MockPushTransport, PushService } from '../src/modules/push';
import { Notifier } from '../src/modules/notify';
import { CONSENT_TEXTS } from '../src/domain/consent-texts';
import { Ctx, World, inDays, phone, start } from './helpers';

/** Messages, consent texts and the app in the person's language (PRD CTL-7, CMP-7; task L20). */
describe('languages', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const notifier = () => ctx.app.get(Notifier);
  const KEYS = { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) };
  const MESSAGING = { whatsappFirst: false, codesOverWhatsapp: false, maxAttempts: 3, retryMinutes: [1, 5, 15], push: true, defaultLanguage: 'en' };

  const useMock = (config: object = {}) => A().put('/messaging/providers/mock', { enabled: true, config, webhookSecret: 'languages-callback-secret' }).expect(200);
  const setMessaging = (value: object) => A().put('/settings/messaging', { value: { ...MESSAGING, ...value } }).expect(200);
  const lastTo = (to: string) => MockMessaging.outbox.filter((o) => o.to === to).at(-1);
  const loginCode = async (to: string) => (await ctx.api().post('/auth/otp/request', { phone: to }).expect(200)).body.devCode as string;
  /** A login code sent straight through the notifier (the request route allows three an hour per number). */
  const codeTo = (to: string) => notifier().send('LOGIN_CODE', to, { code: '424242' });
  const enableBooking = () => A().put('/settings/channels', { value: { bookingEnabled: true } }).expect(200);
  async function signUp(over: object = {}) {
    await enableBooking();
    const ph = phone();
    const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
    const t = (await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, name: 'Asha Rao', termsVersion: 'v1', ...over }).expect(200)).body;
    return { phone: ph, token: t.accessToken as string, user: t.user as { id: string; partyId: string; language: string | null } };
  }

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await useMock();
  });
  afterAll(() => ctx.close());
  afterEach(async () => {
    await setMessaging({});
    await useMock();
  });

  describe('text messages', () => {
    it("goes in the party's language, then the login's own choice, then the install default", async () => {
      const driver = await world.ownerDriver({ preferredLanguage: 'hi' });
      const code = await loginCode(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ kind: 'LOGIN_CODE', language: 'hi', message: `${code} आपका लॉगिन कोड है। यह 5 मिनट तक मान्य है। इसे किसी के साथ साझा न करें।` });
      expect(await ctx.prisma.message.findFirst({ where: { toPhone: driver.phone }, orderBy: { createdAt: 'desc' } })).toMatchObject({ language: 'hi' });

      const D = ctx.api(await ctx.tokenForParty(driver.id));
      expect((await D.put('/auth/me/language', { language: 'kn' }).expect(200)).body).toMatchObject({ language: 'kn' });
      await codeTo(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'kn', message: expect.stringContaining('ನಿಮ್ಮ ಲಾಗಿನ್ ಕೋಡ್') });

      // Back to "the install's default": English, until the admin makes the default Hindi.
      await D.put('/auth/me/language', { language: null }).expect(200);
      await codeTo(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'en', message: expect.stringContaining('is your login code') });
      await setMessaging({ defaultLanguage: 'hi' });
      await codeTo(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'hi' });
    });

    it('reaches someone without a login (a consignee) in the language staff recorded for their number', async () => {
      const consignee = await world.customer({ phone: phone(), preferredLanguage: 'kn' });
      expect(await notifier().send('IN_TRANSIT', consignee.phone, { consignment: 'LR/7', from: 'Peenya', vehicle: 'KA01AB1234', expectedBy: '5 Dec' })).toBe(true);
      expect(lastTo(consignee.phone)).toMatchObject({ language: 'kn', message: expect.stringContaining('ಕನ್ಸೈನ್‌ಮೆಂಟ್ LR/7') });
    });

    it('takes the earliest party with a language for a number without a login, and never another party for a login', async () => {
      const shared = phone();
      await world.customer({ phone: shared });
      await world.customer({ phone: shared, preferredLanguage: 'kn' });
      await world.customer({ phone: shared, preferredLanguage: 'hi' });
      await notifier().send('DELIVERED', shared, { orderNo: 'O-1', from: 'A', to: 'B', consignment: 'LR/1' });
      expect(lastTo(shared)).toMatchObject({ language: 'kn' });

      // A driver with no language of their own gets the default, not the Hindi of a customer record with their number.
      const driver = await world.ownerDriver();
      await world.customer({ phone: driver.phone, preferredLanguage: 'hi' });
      await codeTo(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'en' });
    });

    it('sends a sign-in code in the language the app is in', async () => {
      await enableBooking();
      const ph = phone();
      await ctx.api().post('/booking/auth/otp/request', { phone: ph, language: 'kn' }).expect(200);
      expect(lastTo(ph)).toMatchObject({ kind: 'BOOKING_CODE', language: 'kn' });
      await ctx.api().post('/booking/auth/otp/request', { phone: phone(), language: 'fr' }).expect(400);

      const driver = await world.ownerDriver({ preferredLanguage: 'kn' });
      await ctx.api().post('/auth/otp/request', { phone: driver.phone, language: 'hi' }).expect(200);
      expect(lastTo(driver.phone)).toMatchObject({ kind: 'LOGIN_CODE', language: 'hi' });
      await ctx.api().post('/auth/otp/request', { phone: driver.phone, language: 'fr' }).expect(400);
      // A partner number tried on the booking app is told why, in that app's language.
      await ctx.api().post('/booking/auth/otp/request', { phone: driver.phone, language: 'hi' }).expect(200);
      expect(lastTo(driver.phone)).toMatchObject({ kind: 'PARTNER_NUMBER', language: 'hi' });
    });

    it('opens the tracking link in the language of the message', async () => {
      const consignee = await world.customer({ phone: phone(), preferredLanguage: 'hi' });
      const trackUrl = 'https://track.example.in/track/tok123';
      await notifier().send('IN_TRANSIT', consignee.phone, { consignment: 'LR/8', from: 'Peenya', vehicle: 'KA01', expectedBy: '5 Dec', trackUrl });
      expect(lastTo(consignee.phone)!.message).toContain(`${trackUrl}?lang=hi`);
      const english = await world.customer({ phone: phone() });
      await notifier().send('IN_TRANSIT', english.phone, { consignment: 'LR/9', from: 'Peenya', vehicle: 'KA01', expectedBy: '5 Dec', trackUrl });
      expect(lastTo(english.phone)!.message).toContain(`Track: ${trackUrl}`);
      expect(lastTo(english.phone)!.message).not.toContain('lang=');
    });

    it("names the document and the vehicle in a reminder in the owner's language", async () => {
      const owner = await world.ownerDriver({ preferredLanguage: 'hi' });
      const vehicle = await world.vehicle(owner.id, { docOver: { INSURANCE: { expiresOn: inDays(6) } } });
      await A().post('/alerts/scan').expect(201);
      const reminder = MockMessaging.outbox.filter((o) => o.to === owner.phone && o.kind === 'DOCUMENT_EXPIRING').at(-1);
      expect(reminder).toMatchObject({ language: 'hi', message: `अनुस्मारक: ${vehicle.regNo} का बीमा 6 दिन में खत्म हो रहा है। कृपया इसे नवीनीकृत करके नई कॉपी भेजें, नहीं तो ट्रिप असाइन नहीं हो सकेंगी।` });
      expect(reminder!.message).not.toMatch(/INSURANCE|vehicle/);
    });

    it("shows each message's language in the staff log", async () => {
      const driver = await world.ownerDriver({ preferredLanguage: 'kn' });
      await codeTo(driver.phone);
      const log = (await A().get(`/messages?phone=${driver.phone}`).expect(200)).body;
      expect(log.items[0]).toMatchObject({ kind: 'LOGIN_CODE', language: 'kn' });
    });

    it('sends English when the provider has no template in that language', async () => {
      await useMock({ languages: ['en', 'kn'] });
      const driver = await world.ownerDriver({ preferredLanguage: 'hi' });
      const code = await loginCode(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'en', message: `${code} is your login code. It is valid for 5 minutes. Do not share it.` });
      expect(await ctx.prisma.message.findFirst({ where: { toPhone: driver.phone } })).toMatchObject({ language: 'en' });
      expect((await A().put('/messaging/providers/mock', { enabled: true, config: { languages: ['fr'] } }).expect(400)).body.code).toBe('BAD_PROVIDER_CONFIG');
    });

    it("tries again in the message's language, or in English if the provider lost that template meanwhile", async () => {
      const driver = await world.ownerDriver({ preferredLanguage: 'hi' });
      await useMock({ unreachable: true });
      expect(await notifier().send('TRIP_ASSIGNED', driver.phone, { tripNo: 'T-1', from: 'Peenya', to: 'Hosur', vehicle: 'KA01', reportBy: '9:00', pickupName: 'Gate 2' })).toBe(false);
      const row = await ctx.prisma.message.findFirstOrThrow({ where: { toPhone: driver.phone } });
      expect(row).toMatchObject({ status: 'QUEUED', language: 'hi' });
      await useMock({ languages: ['en'] });
      await notifier().runDue(new Date(Date.now() + 2 * 60_000));
      expect(lastTo(driver.phone)).toMatchObject({ language: 'en', message: expect.stringContaining('Trip T-1') });

      const other = await world.ownerDriver({ preferredLanguage: 'kn' });
      await useMock({ unreachable: true });
      await notifier().send('TRIP_ASSIGNED', other.phone, { tripNo: 'T-2', from: 'Peenya', to: 'Hosur', vehicle: 'KA01', reportBy: '9:00', pickupName: 'Gate 2' });
      await useMock();
      await notifier().runDue(new Date(Date.now() + 2 * 60_000));
      expect(lastTo(other.phone)).toMatchObject({ language: 'kn', message: expect.stringContaining('ಟ್ರಿಪ್ T-2') });
    });

    it('falls back from WhatsApp to SMS in the same language', async () => {
      await setMessaging({ whatsappFirst: true });
      await useMock({ failChannels: ['WHATSAPP'] });
      const driver = await world.ownerDriver({ preferredLanguage: 'kn' });
      await notifier().send('NEW_OFFER', driver.phone, { from: 'Peenya', to: 'Hosur', earning: '₹900' });
      const sent = MockMessaging.outbox.filter((o) => o.to === driver.phone);
      expect(sent.map((o) => [o.channel, o.language])).toEqual([['SMS', 'kn']]);
      const rows = await ctx.prisma.message.findMany({ where: { toPhone: driver.phone }, orderBy: { createdAt: 'asc' } });
      expect(rows.map((r) => [r.channel, r.language])).toEqual([['WHATSAPP', 'kn'], ['SMS', 'kn']]);
    });

    it('always sends an SOS alert to the control room in English', async () => {
      const room = await world.customer({ phone: phone(), preferredLanguage: 'hi' });
      await notifier().send('SOS', room.phone, { who: 'Ravi', phone: '9845012345', vehicle: 'KA01', tripNo: 'T-9', note: '', where: '' }, undefined, 'hi');
      expect(lastTo(room.phone)).toMatchObject({ kind: 'SOS', language: 'en' });
    });
  });

  describe('push', () => {
    it("titles and words a push in the login's language", async () => {
      const customer = await signUp({ language: 'kn' });
      await ctx.api(customer.token).post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/lang-kn', keys: KEYS }).expect(201);
      const push = ctx.app.get(PushService);
      expect(await push.send([customer.user.id], 'DELIVERED', { orderNo: 'ORD-1', from: 'Peenya', to: 'Hosur', consignment: 'LR/1' })).toBe(1);
      await push.settled();
      const sent = MockPushTransport.sent.filter((s) => s.endpoint.endsWith('lang-kn')).map((s) => s.payload);
      expect(sent).toEqual([expect.objectContaining({ kind: 'DELIVERED', title: 'ಡೆಲಿವರಿ ಆಗಿದೆ', body: expect.stringContaining('ಆರ್ಡರ್ ORD-1') })]);
      expect(await ctx.prisma.message.findFirst({ where: { channel: 'PUSH', userId: customer.user.id } })).toMatchObject({ language: 'kn' });
    });

    it("falls back to the account's language, then the install default, and links the page in the same language", async () => {
      const push = ctx.app.get(PushService);
      const owner = await world.ownerDriver({ preferredLanguage: 'hi' });
      const ownerLogin = await ctx.prisma.user.findFirstOrThrow({ where: { partyId: owner.id } });
      const plain = await world.ownerDriver();
      const plainLogin = await ctx.prisma.user.findFirstOrThrow({ where: { partyId: plain.id } });
      await ctx.api(await ctx.tokenForParty(owner.id)).post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/lang-party', keys: KEYS }).expect(201);
      await ctx.api(await ctx.tokenForParty(plain.id)).post('/me/push-subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/lang-default', keys: KEYS }).expect(201);
      await setMessaging({ defaultLanguage: 'kn' });
      const url = 'https://track.example.in/track/tok9';
      await push.send([ownerLogin.id, plainLogin.id], 'IN_TRANSIT', { consignment: 'LR/2', from: 'Peenya', vehicle: 'KA01', expectedBy: '5 Dec', trackUrl: url }, url);
      await push.settled();
      const to = (end: string) => MockPushTransport.sent.filter((x) => x.endpoint.endsWith(end)).map((x) => x.payload);
      expect(to('lang-party')).toEqual([expect.objectContaining({ title: 'रास्ते में', url: `${url}?lang=hi`, body: expect.stringContaining(`${url}?lang=hi`) })]);
      expect(to('lang-default')).toEqual([expect.objectContaining({ title: 'ದಾರಿಯಲ್ಲಿದೆ', url: `${url}?lang=kn` })]);
    });
  });

  describe('choosing a language', () => {
    it("lets every kind of login choose, and makes it an individual's account language but not a company's", async () => {
      const customer = await signUp();
      expect(customer.user.language).toBeNull();
      expect(await ctx.prisma.party.findUniqueOrThrow({ where: { id: customer.user.partyId } })).toMatchObject({ preferredLanguage: null });
      const C = ctx.api(customer.token);
      await C.put('/auth/me/language', { language: 'fr' }).expect(400);
      await C.put('/auth/me/language', {}).expect(400);
      await C.put('/auth/me/language', { language: 'hi' }).expect(200);
      expect((await C.get('/booking/me').expect(200)).body).toMatchObject({ language: 'hi' });
      expect(await ctx.prisma.party.findUniqueOrThrow({ where: { id: customer.user.partyId } })).toMatchObject({ preferredLanguage: 'hi' });

      const agency = await world.agency({ preferredLanguage: 'en' });
      const S = ctx.api(await ctx.tokenForParty(agency.id));
      expect((await S.put('/auth/me/language', { language: 'kn' }).expect(200)).body).toMatchObject({ language: 'kn', role: 'SUPPLIER' });
      expect((await S.get('/auth/me').expect(200)).body).toMatchObject({ language: 'kn' });
      expect(await ctx.prisma.party.findUniqueOrThrow({ where: { id: agency.id } })).toMatchObject({ preferredLanguage: 'en' });
      // The login's own choice comes before its account's.
      await codeTo(agency.phone);
      expect(lastTo(agency.phone)).toMatchObject({ language: 'kn' });

      const ops = await ctx.staff('OPS');
      expect((await ctx.api(ops.token).put('/auth/me/language', { language: 'hi' }).expect(200)).body).toMatchObject({ language: 'hi', role: 'OPS' });
      await ctx.api().put('/auth/me/language', { language: 'hi' }).expect(401);
    });

    it("changes a person's logins when staff change their language, but not a company's", async () => {
      const driver = await world.ownerDriver();
      const D = ctx.api(await ctx.tokenForParty(driver.id));
      await D.put('/auth/me/language', { language: 'kn' }).expect(200);
      await A().patch(`/parties/${driver.id}`, { preferredLanguage: 'hi' }).expect(200);
      expect((await D.get('/auth/me').expect(200)).body).toMatchObject({ language: 'hi' });
      await codeTo(driver.phone);
      expect(lastTo(driver.phone)).toMatchObject({ language: 'hi' });
      // An edit that does not touch the language leaves the login's choice alone (here different from the party's).
      await ctx.prisma.user.updateMany({ where: { partyId: driver.id }, data: { language: 'kn' } });
      await A().patch(`/parties/${driver.id}`, { city: 'Bengaluru' }).expect(200);
      expect((await D.get('/auth/me').expect(200)).body).toMatchObject({ language: 'kn' });

      const agency = await world.agency();
      const S = ctx.api(await ctx.tokenForParty(agency.id));
      await S.put('/auth/me/language', { language: 'kn' }).expect(200);
      await A().patch(`/parties/${agency.id}`, { preferredLanguage: 'hi' }).expect(200);
      expect((await S.get('/auth/me').expect(200)).body).toMatchObject({ language: 'kn' });
    });

    it('refuses a login that staff switched off', async () => {
      const driver = await world.ownerDriver();
      const token = await ctx.tokenForParty(driver.id);
      await ctx.prisma.user.updateMany({ where: { partyId: driver.id }, data: { active: false } });
      await ctx.api(token).put('/auth/me/language', { language: 'hi' }).expect(401);
      expect(await ctx.prisma.party.findUniqueOrThrow({ where: { id: driver.id } })).toMatchObject({ preferredLanguage: null });
    });

    it('takes only known languages, or none, on a party and as the install default', async () => {
      await world.ownerDriver({ preferredLanguage: 'ta' }).then(
        () => { throw new Error('accepted ta'); },
        (e: Error) => expect(e.message).toContain('400'),
      );
      const driver = await world.ownerDriver({ preferredLanguage: 'kn' });
      expect((await A().patch(`/parties/${driver.id}`, { preferredLanguage: null }).expect(200)).body).toMatchObject({ preferredLanguage: null });
      expect((await A().put('/settings/messaging', { value: { ...MESSAGING, defaultLanguage: 'fr' } }).expect(422)).body.code).toBeDefined();
    });

    it('signs a new customer up in the language the app was in', async () => {
      const customer = await signUp({ language: 'kn' });
      expect(customer.user.language).toBe('kn');
      const party = await ctx.prisma.party.findUniqueOrThrow({ where: { id: customer.user.partyId }, include: { consents: true } });
      expect(party).toMatchObject({ preferredLanguage: 'kn', consents: [expect.objectContaining({ purpose: 'BOOKING_TERMS', textVersion: 'v1', language: 'kn' })] });
      await ctx.api().post('/booking/auth/otp/verify', { phone: phone(), code: '123456', termsVersion: 'v1', language: 'fr' }).expect(400);
    });
  });

  describe('consent texts', () => {
    it('shows each purpose in each language, publicly', async () => {
      const hi = (await ctx.api().get('/public/consent-texts/TRIP_TRACKING?lang=hi').expect(200)).body;
      expect(hi).toEqual({ purpose: 'TRIP_TRACKING', version: 'v1', language: 'hi', title: CONSENT_TEXTS.TRIP_TRACKING.title.hi, text: CONSENT_TEXTS.TRIP_TRACKING.text.hi, languages: ['en', 'hi', 'kn'] });
      expect((await ctx.api().get('/public/consent-texts/BOOKING_TERMS').expect(200)).body).toMatchObject({ language: 'en', text: CONSENT_TEXTS.BOOKING_TERMS.text.en });
      await ctx.api().get('/public/consent-texts/BOOKING_TERMS?lang=fr').expect(400);
      await ctx.api().get('/public/consent-texts/SELL_MY_DATA').expect(404);
      await ctx.api().get('/public/consent-texts/constructor').expect(404);
      await ctx.api().get('/public/consent-texts/toString').expect(404);
    });

    it('records a consent only against the current text, in a known language, for a party that exists', async () => {
      const driver = await world.ownerDriver();
      const ok = (await A().post(`/parties/${driver.id}/consents`, { purpose: 'ONBOARDING', textVersion: 'v1', language: 'kn' }).expect(201)).body;
      expect(ok).toMatchObject({ purpose: 'ONBOARDING', textVersion: 'v1', language: 'kn', capturedById: admin.id });
      expect((await A().post(`/parties/${driver.id}/consents`, { purpose: 'ONBOARDING', textVersion: 'v0', language: 'kn' }).expect(422)).body.code).toBe('UNKNOWN_CONSENT_TEXT');
      await A().post(`/parties/${driver.id}/consents`, { purpose: 'ONBOARDING', textVersion: 'v1', language: 'fr' }).expect(400);
      // The customer agrees to the booking terms in the app; staff cannot record it for them.
      await A().post(`/parties/${driver.id}/consents`, { purpose: 'BOOKING_TERMS', textVersion: 'v1', language: 'en' }).expect(400);
      await A().post('/parties/00000000-0000-4000-8000-000000000000/consents', { purpose: 'ONBOARDING', textVersion: 'v1', language: 'en' }).expect(404);
    });

    it("refuses a sign-up against old terms without using up the person's code", async () => {
      await enableBooking();
      const ph = phone();
      const r = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      const wrong = r.devCode === '000000' ? '111111' : '000000';
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: wrong, termsVersion: 'v0' }).expect(401);
      expect((await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, termsVersion: 'v0' }).expect(422)).body.code).toBe('UNKNOWN_CONSENT_TEXT');
      expect(await ctx.prisma.user.findUnique({ where: { phone: ph } })).toBeNull();
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: r.devCode, termsVersion: 'v1' }).expect(200);
      // An existing account signing in again is not asked about the terms.
      const again = (await ctx.api().post('/booking/auth/otp/request', { phone: ph }).expect(200)).body;
      await ctx.api().post('/booking/auth/otp/verify', { phone: ph, code: again.devCode, termsVersion: 'v0' }).expect(200);
    });
  });
});
