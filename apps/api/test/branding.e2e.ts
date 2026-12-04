import { Ctx, World, inDays, start } from './helpers';

/** The booking app's branding per install (PRD BKG-7, task L10). */
describe('branding', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  const A = () => ctx.api(admin.token);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
  });
  afterAll(async () => {
    await ctx.prisma.setting.deleteMany({ where: { key: { in: ['branding', 'brandingLogo'] } } });
    await ctx.close();
  });

  it('shows the name, colour and customer care before sign-in, the company name when no app name is set', async () => {
    await A().put('/settings/company', { value: { name: 'Ravi Transport', carePhone: '08040001234', careEmail: 'care@ravi.example' } }).expect(200);
    await A().put('/settings/branding', { value: { appName: '', primaryColor: '#0b62c4' } }).expect(200);
    const plain = (await ctx.api().get('/public/branding').expect(200)).body;
    expect(plain).toEqual({ name: 'Ravi Transport', primaryColor: '#0b62c4', logoPath: null, carePhone: '08040001234', careEmail: 'care@ravi.example', bookingEnabled: expect.any(Boolean) });

    await A().put('/settings/branding', { value: { appName: 'Ravi Go', primaryColor: '#7A1F5C' } }).expect(200);
    expect((await ctx.api().get('/public/branding').expect(200)).body).toMatchObject({ name: 'Ravi Go', primaryColor: '#7A1F5C' });
  });

  it('takes only a plain hex colour and a short name', async () => {
    for (const primaryColor of ['red', '#fff', '#12345g', 'url(x)', '#0b62c4;']) {
      expect((await A().put('/settings/branding', { value: { primaryColor } }).expect(422)).body.code).toBe('BAD_SETTING');
    }
    expect((await A().put('/settings/branding', { value: { appName: 'x'.repeat(61) } }).expect(422)).body.code).toBe('BAD_SETTING');
    // Only an admin changes it.
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).put('/settings/branding', { value: { appName: 'Mine' } }).expect(403);
  });

  it("serves a logo an admin uploaded on its own, and never a trip's or a document's file", async () => {
    const up = (await A().upload('/files', png, 'logo.png').expect(201)).body;
    const set = (await A().put('/branding/logo', { fileId: up.id }).expect(200)).body;
    expect(set.logoPath).toBe('/public/branding/logo');
    const logo = await ctx.api().get('/public/branding/logo').expect(200);
    expect(logo.headers['content-type']).toBe('image/png');
    expect(logo.headers['x-content-type-options']).toBe('nosniff');

    const pdf = (await A().upload('/files', Buffer.from('%PDF-1.4\n%test\n'), 'logo.pdf').expect(201)).body;
    expect((await A().put('/branding/logo', { fileId: pdf.id }).expect(415)).body.code).toBe('BAD_FILE_TYPE');
    expect((await A().put('/branding/logo', { fileId: '00000000-0000-4000-8000-000000000000' }).expect(422)).body.code).toBe('BAD_FILE');
    await A().put('/branding/logo', { fileId: 'not-an-id' }).expect(400);

    const owner = await world.ownerDriver();
    const scan = (await A().upload('/files', png, 'licence.png').expect(201)).body;
    await A().post('/documents', { partyId: owner.id, type: 'DRIVING_LICENCE', number: 'KA0120260009876', expiresOn: inDays(400), fileId: scan.id }).expect(201);
    expect((await A().put('/branding/logo', { fileId: scan.id }).expect(409)).body.code).toBe('FILE_IN_USE');
    const theirs = (await ctx.api(await ctx.tokenForParty(owner.id)).upload('/files', png, 'mine.png').expect(201)).body;
    expect((await A().put('/branding/logo', { fileId: theirs.id }).expect(409)).body.code).toBe('FILE_IN_USE');

    // The logo cannot become a document's scan later, and only an admin sets it.
    expect((await A().post('/documents', { partyId: owner.id, type: 'PAN', number: 'ABCPG1234E', fileId: up.id }).expect(409)).body.code).toBe('FILE_IN_USE');
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).put('/branding/logo', { fileId: null }).expect(403);

    await A().put('/branding/logo', { fileId: null }).expect(200);
    expect((await ctx.api().get('/public/branding').expect(200)).body.logoPath).toBeNull();
    await ctx.api().get('/public/branding/logo').expect(404);
  });

  it("never takes a trip's file or a help ticket's attachment, and a logo is never attached to a ticket", async () => {
    const { trip, customer } = await world.assigned();
    const tripFile = (await A().upload(`/files?tripId=${trip.id}`, png, 'load.png').expect(201)).body;
    expect((await A().put('/branding/logo', { fileId: tripFile.id }).expect(409)).body.code).toBe('FILE_IN_USE');

    const ticket = (await A().post('/tickets', { customerId: customer.id, channel: 'PHONE', category: 'OTHER', description: 'Asked for a copy of the invoice' }).expect(201)).body;
    const scan = (await A().upload('/files', png, 'invoice-scan.png').expect(201)).body;
    await A().post(`/tickets/${ticket.id}/messages`, { body: 'Invoice attached', fileIds: [scan.id], internal: true }).expect(201);
    expect((await A().put('/branding/logo', { fileId: scan.id }).expect(409)).body.code).toBe('FILE_IN_USE');

    const logo = (await A().upload('/files', png, 'logo.png').expect(201)).body;
    await A().put('/branding/logo', { fileId: logo.id }).expect(200);
    expect((await A().post(`/tickets/${ticket.id}/messages`, { body: 'Our logo', fileIds: [logo.id] }).expect(409)).body.code).toBe('FILE_IN_USE');
    await A().put('/branding/logo', { fileId: null }).expect(200);
  });

  it('answers 404 when the logo file has gone from the storage', async () => {
    const up = (await A().upload('/files', png, 'logo.png').expect(201)).body;
    await A().put('/branding/logo', { fileId: up.id }).expect(200);
    await ctx.prisma.storedFile.update({ where: { id: up.id }, data: { path: 'gone/never-there.png' } });
    const res = await ctx.api().get('/public/branding/logo').expect(404);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.code).toBe('NOT_FOUND');
    await A().put('/branding/logo', { fileId: null }).expect(200);
  });
});
