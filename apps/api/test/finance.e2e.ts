import { Ctx, World, start } from './helpers';

describe('finance rules', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  it('never lets advances exceed the hire price, even when two are paid at once', async () => {
    const w = await world.assigned({ hirePricePaise: 30_000_00 });
    const A = ctx.api(admin.token);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 30_000_01, mode: 'BANK' }).expect(422);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 0, mode: 'BANK' }).expect(400);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: -5, mode: 'BANK' }).expect(400);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 10.5, mode: 'BANK' }).expect(400);

    const results = await Promise.all([
      A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 20_000_00, mode: 'BANK' }),
      A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 20_000_00, mode: 'UPI' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    const total = await ctx.prisma.advance.aggregate({ where: { tripId: w.trip.id }, _sum: { amountPaise: true } });
    expect(total._sum.amountPaise).toBe(20_000_00);
  });

  it('caps cash paid to one supplier in a day; other payment modes are unaffected', async () => {
    const A = ctx.api(admin.token);
    const w = await world.assigned({ hirePricePaise: 90_000_00 });
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 30_000_00, mode: 'CASH' }).expect(201);
    const over = await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 5_000_01, mode: 'CASH' });
    expect(over.body.code).toBe('CASH_CAP');
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 5_000_00, mode: 'CASH' }).expect(201);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 1, mode: 'CASH' }).expect(422);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 20_000_00, mode: 'FUEL' }).expect(201);
  });

  it('charges 2% TDS to a company, 20% without PAN, and none with a valid declaration', async () => {
    const A = ctx.api(admin.token);
    const net = async (partyPatch: object) => {
      const w = await world.delivered({ hirePricePaise: 50_000_00 });
      await A.patch(`/parties/${w.owner.id}`, partyPatch).expect(200);
      const s = await A.post(`/trips/${w.trip.id}/settlement`).expect(201);
      return { rate: s.body.tdsRateBps, tds: s.body.tdsPaise, net: s.body.netPayablePaise, partyId: w.owner.id };
    };
    expect(await net({ tdsCategory: 'OTHER' })).toMatchObject({ rate: 200, tds: 1000_00, net: 49_000_00 });
    expect(await net({ tdsExempt: true })).toMatchObject({ rate: 0, tds: 0, net: 50_000_00 });
    expect(await net({ tdsExempt: true, tdsDeclarationValidUntil: '2020-03-31T00:00:00Z' })).toMatchObject({ rate: 100, tds: 500_00 });

    const noPan = await world.delivered({ hirePricePaise: 50_000_00 });
    await ctx.prisma.party.update({ where: { id: noPan.owner.id }, data: { pan: null } });
    const s = await A.post(`/trips/${noPan.trip.id}/settlement`).expect(201);
    expect(s.body).toMatchObject({ tdsRateBps: 2000, tdsPaise: 10_000_00, netPayablePaise: 40_000_00 });
  });

  it('recomputes a draft settlement when a charge or advance is added afterwards', async () => {
    const A = ctx.api(admin.token);
    const w = await world.delivered({ hirePricePaise: 50_000_00 });
    const first = await A.post(`/trips/${w.trip.id}/settlement`).expect(201);
    expect(first.body.netPayablePaise).toBe(49_500_00);
    await A.post(`/trips/${w.trip.id}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'DAMAGE', amountPaise: 10_000_00 }).expect(201);
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 5_000_00, mode: 'UPI' }).expect(201);
    const view = await A.get(`/trips/${w.trip.id}`).expect(200);
    // 40,000 gross, 400 TDS, 5,000 advance.
    expect(view.body.settlement).toMatchObject({ id: first.body.id, deductionsPaise: 10_000_00, advancesPaise: 5_000_00, tdsPaise: 400_00, netPayablePaise: 34_600_00, status: 'DRAFT' });
  });

  it('records a recoverable balance when advances exceed what was earned, and still balances', async () => {
    const A = ctx.api(admin.token);
    const w = await world.assigned({ hirePricePaise: 20_000_00 });
    await A.post(`/trips/${w.trip.id}/advances`, { amountPaise: 19_000_00, mode: 'BANK' }).expect(201);
    const D = ctx.api(await ctx.tokenForParty(w.owner.id));
    for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await D.post(`/trips/${w.trip.id}/transition`, { to }).expect(201);
    const otp = await D.post(`/trips/${w.trip.id}/pod/otp`).expect(201);
    await D.post(`/trips/${w.trip.id}/pod`, { receiverName: 'R K', otp: otp.body.devCode }).expect(201);
    await A.post(`/trips/${w.trip.id}/pod/verify`, { approve: true }).expect(201);
    await A.post(`/trips/${w.trip.id}/charges`, { side: 'SUPPLIER', effect: 'DEDUCT', kind: 'DAMAGE', amountPaise: 6_000_00 }).expect(201);

    const s = await A.post(`/trips/${w.trip.id}/settlement`).expect(201);
    // ₹14,000 is under the ₹30,000 per-payment TDS threshold (TAX-2), so nothing is deducted.
    expect(s.body).toMatchObject({ tdsPaise: 0, tdsReason: 'BELOW_THRESHOLD', netPayablePaise: 14_000_00 - 19_000_00 });
    await ctx.api(finance.token).post(`/settlements/${s.body.id}/approve`).expect(201);
    await ctx.api(finance.token).post(`/settlements/${s.body.id}/pay`, { reference: 'no-payment-due' }).expect(201);

    const tb = await ctx.api(finance.token).get('/ledger/trial-balance').expect(200);
    expect(tb.body.balanced).toBe(true);
    const ledger = await ctx.api(finance.token).get(`/ledger?tripId=${w.trip.id}&account=SUPPLIER_RECOVERABLE`).expect(200);
    expect(ledger.body.items[0].debitPaise).toBe(5_000_00);
  });

  it('bills GST itself when the customer is on forward charge: split in-state, integrated across states', async () => {
    const A = ctx.api(admin.token);
    await A.put('/settings/company', { value: { stateCode: '27', name: 'Test Carriers' } }).expect(200);

    const intra = await world.delivered({ customer: { gstMode: 'FORWARD', stateCode: '27' } });
    const i1 = await ctx.api(finance.token).post(`/trips/${intra.trip.id}/invoice`).expect(201);
    expect(i1.body).toMatchObject({ gstMode: 'FORWARD', gstRateBps: 500, cgstPaise: 1_500_00, sgstPaise: 1_500_00, igstPaise: 0, totalPaise: 63_000_00 });

    await A.put('/settings/gst', { value: { forwardRateBps: 1800 } }).expect(200);
    const inter = await world.delivered({ customer: { gstMode: 'FORWARD', stateCode: '29', gstin: '29AAACC1206D1ZI' } });
    const i2 = await ctx.api(finance.token).post(`/trips/${inter.trip.id}/invoice`).expect(201);
    expect(i2.body).toMatchObject({ gstRateBps: 1800, cgstPaise: 0, sgstPaise: 0, igstPaise: 10_800_00, totalPaise: 70_800_00 });
    // A rate change never rewrites an invoice already issued.
    expect((await ctx.prisma.invoice.findUniqueOrThrow({ where: { id: i1.body.id } })).gstRateBps).toBe(500);
    await A.put('/settings/gst', { value: { forwardRateBps: 500 } }).expect(200);

    const numbers = [i1.body.invoiceNo, i2.body.invoiceNo].map((n: string) => Number(n.split('/')[2]));
    expect(numbers[1]).toBe(numbers[0] + 1);
    const tb = await ctx.api(finance.token).get('/ledger/trial-balance').expect(200);
    expect(tb.body.balanced).toBe(true);
  });

  it('validates settings before saving them', async () => {
    const A = ctx.api(admin.token);
    await A.put('/settings/nope', { value: { a: 1 } }).expect(422);
    await A.put('/settings/gst', { value: { forwardRateBps: '18%' } }).expect(422);
    await A.put('/settings/gst', { value: { forwardRateBps: -5 } }).expect(422);
    await A.put('/settings/gst', { value: { unknownKey: 1 } }).expect(422);
    expect((await A.get('/settings')).body.gst.forwardRateBps).toBe(500);
  });

  it('saving one setting keeps the others in its group', async () => {
    const A = ctx.api(admin.token);
    await A.put('/settings/company', { value: { name: 'Shree Carriers', gstin: '27AAACS1234A1Z5' } }).expect(200);
    await A.put('/settings/company', { value: { address: 'Pune' } }).expect(200);
    const company = (await A.get('/settings')).body.company;
    expect(company).toMatchObject({ name: 'Shree Carriers', gstin: '27AAACS1234A1Z5', address: 'Pune', stateCode: '27' });
  });

  it('issues invoice numbers without gaps or duplicates under concurrency', async () => {
    const trips = [];
    for (let i = 0; i < 4; i++) trips.push(await world.delivered());
    const before = await ctx.prisma.invoice.count();
    const res = await Promise.all(trips.map((w) => ctx.api(finance.token).post(`/trips/${w.trip.id}/invoice`)));
    expect(res.every((r) => r.status === 201)).toBe(true);
    const seq = res.map((r) => Number(r.body.invoiceNo.split('/')[2])).sort((a, b) => a - b);
    expect(seq).toEqual([before + 1, before + 2, before + 3, before + 4]);
  });

  it('operations staff cannot approve or pay settlements or raise invoices', async () => {
    const ops = await ctx.staff('OPS');
    const w = await world.delivered();
    const s = await ctx.api(ops.token).post(`/trips/${w.trip.id}/settlement`).expect(201);
    await ctx.api(ops.token).post(`/settlements/${s.body.id}/approve`).expect(403);
    await ctx.api(ops.token).post(`/settlements/${s.body.id}/pay`, { reference: 'abc' }).expect(403);
    await ctx.api(ops.token).post(`/trips/${w.trip.id}/invoice`).expect(403);
    await ctx.api(ops.token).get('/ledger').expect(403);
  });
});
