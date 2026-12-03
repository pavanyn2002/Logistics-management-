import { Ctx, World, start } from './helpers';

/** Tax mode per service type (PRD TAX-1) and TDS thresholds with section numbers (PRD TAX-2). */
describe('tax modes and TDS thresholds', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let finance: { id: string; token: string };
  let world: World;

  const A = () => ctx.api(admin.token);
  const F = () => ctx.api(finance.token);

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    finance = await ctx.staff('FINANCE');
    world = new World(ctx, admin.token);
  });
  afterAll(() => ctx.close());

  describe('tax mode', () => {
    it('refuses tax settings that do not exist in law or in the product', async () => {
      expect((await A().put('/settings/gst', { value: { forwardRateBps: 1200 } }).expect(422)).body.message).toMatch(/one of 500, 1800/);
      await A().put('/settings/taxModes', { value: { intercityFtl: 'NONE' } }).expect(422);
      await A().put('/settings/taxModes', { value: { airFreight: 'GTA' } }).expect(422);
      const ops = await ctx.staff('OPS');
      await ctx.api(ops.token).put('/settings/taxModes', { value: { intercityFtl: 'EXEMPT' } }).expect(403);
    });

    it('fixes the mode on the order when it is created, and the invoice follows it', async () => {
      await A().put('/settings/taxModes', { value: { intercityFtl: 'DELIVERY' } }).expect(200);
      const delivery = await world.delivered();
      await A().put('/settings/taxModes', { value: { intercityFtl: 'EXEMPT' } }).expect(200);
      const exempt = await world.delivered();
      await A().put('/settings/taxModes', { value: { intercityFtl: 'GTA' } }).expect(200);
      const gta = await world.delivered();

      // Only the GTA order got a consignment note: issuing one would make the others GTA service.
      const lr = async (tripId: string) => (await ctx.prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).lrNumber;
      expect(await lr(gta.trip.id)).toMatch(/^LR\//);
      expect(await lr(delivery.trip.id)).toBeNull();
      expect(await lr(exempt.trip.id)).toBeNull();
      expect((await A().get(`/trips/${exempt.trip.id}/lr`).expect(409)).body.message).toMatch(/not billed as goods transport agency/);
      await A().get(`/trips/${gta.trip.id}/lr`).expect(200);

      // Invoiced after the setting changed: the order keeps the mode it was created with.
      const inv1 = (await F().post(`/trips/${delivery.trip.id}/invoice`).expect(201)).body;
      expect(inv1).toMatchObject({ taxMode: 'DELIVERY', gstMode: 'FORWARD', gstRateBps: 500, cgstPaise: 1_500_00, sgstPaise: 1_500_00, igstPaise: 0, totalPaise: 63_000_00 });
      const inv2 = (await F().post(`/trips/${exempt.trip.id}/invoice`).expect(201)).body;
      expect(inv2).toMatchObject({ taxMode: 'EXEMPT', gstMode: null, gstRateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 60_000_00 });
      const inv3 = (await F().post(`/trips/${gta.trip.id}/invoice`).expect(201)).body;
      expect(inv3).toMatchObject({ taxMode: 'GTA', gstMode: 'RCM', gstRateBps: 0, totalPaise: 60_000_00 });

      const tb = (await F().get('/ledger/trial-balance').expect(200)).body;
      expect(tb.balanced).toBe(true);
      const gstOut = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'GST_OUTPUT', tripId: { in: [delivery.trip.id, exempt.trip.id, gta.trip.id] } }, _sum: { creditPaise: true } });
      expect(gstOut._sum.creditPaise).toBe(3_000_00);
    });
  });

  describe('TDS thresholds', () => {
    /** Delivered trips for one owner-driver, one after another, each with its settlement prepared by an admin. */
    async function supplierWithTrips(hires: number[]) {
      const owner = await world.ownerDriver();
      const vehicle = await world.vehicle(owner.id);
      const customer = await world.customer();
      const driver = ctx.api(await ctx.tokenForParty(owner.id));
      const settlements: string[] = [];
      for (const hirePricePaise of hires) {
        const order = await world.order(customer.id);
        const trip = (await A().post(`/orders/${order.id}/assign`, { vehicleId: vehicle.id, driverId: owner.id, hirePricePaise }).expect(201)).body.trip;
        for (const to of ['AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED']) await driver.post(`/trips/${trip.id}/transition`, { to }).expect(201);
        const otp = (await driver.post(`/trips/${trip.id}/pod/otp`).expect(201)).body;
        await driver.post(`/trips/${trip.id}/pod`, { receiverName: 'Site', otp: otp.devCode }).expect(201);
        await A().post(`/trips/${trip.id}/pod/verify`, { approve: true }).expect(201);
        settlements.push((await A().post(`/trips/${trip.id}/settlement`).expect(201)).body.id);
      }
      return { owner, settlements };
    }

    const settlement = (id: string) => ctx.prisma.settlement.findUniqueOrThrow({ where: { id } });

    it('takes none up to ₹30,000 a payment, catches up the year once it passes ₹1 lakh, and names the section', async () => {
      const { owner, settlements: [s1, s2, s3, s4, s5] } = await supplierWithTrips([30_000_00, 30_000_00, 30_000_00, 30_000_00, 10_000_00]);

      expect(await settlement(s1)).toMatchObject({ tdsPaise: 0, tdsReason: 'BELOW_THRESHOLD', tdsSection: '393(1) Table Sl. 6(i)', netPayablePaise: 30_000_00 });
      await F().post(`/settlements/${s1}/approve`).expect(201);
      await F().post(`/settlements/${s2}/approve`).expect(201);
      expect(await settlement(s2)).toMatchObject({ status: 'APPROVED', tdsPaise: 0, tdsReason: 'BELOW_THRESHOLD' });

      // Two approvals at once that together take the year over ₹1 lakh: exactly one of them catches up.
      const both = await Promise.all([F().post(`/settlements/${s3}/approve`), F().post(`/settlements/${s4}/approve`)]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      const pair = [await settlement(s3), await settlement(s4)];
      expect(pair.map((s) => s.tdsReason).sort()).toEqual(['BELOW_THRESHOLD', 'RATE']);
      const caught = pair.find((s) => s.tdsReason === 'RATE')!;
      expect(caught).toMatchObject({ tdsCatchUpPaise: 90_000_00, tdsTaxedPaise: 1_20_000_00, tdsRateBps: 100, tdsPaise: 1_200_00, netPayablePaise: 30_000_00 - 1_200_00 });

      // After the catch-up, only the new payment is taxed.
      await F().post(`/settlements/${s5}/approve`).expect(201);
      expect(await settlement(s5)).toMatchObject({ tdsReason: 'RATE', tdsCatchUpPaise: 0, tdsTaxedPaise: 10_000_00, tdsPaise: 100_00 });

      const tds = await ctx.prisma.ledgerEntry.aggregate({ where: { account: 'TDS_PAYABLE', partyId: owner.id }, _sum: { creditPaise: true } });
      expect(tds._sum.creditPaise).toBe(1_300_00);
      expect((await F().get('/ledger/trial-balance').expect(200)).body.balanced).toBe(true);
      // The statement the supplier sees carries the section.
      const mine = (await ctx.api(await ctx.tokenForParty(owner.id)).get('/settlements').expect(200)).body.items;
      expect(mine.every((s: { tdsSection: string }) => s.tdsSection === '393(1) Table Sl. 6(i)')).toBe(true);
    });

    it('names the no-PAN and declaration sections, and an approved settlement is never worked out again', async () => {
      const declared = await supplierWithTrips([40_000_00]);
      await A().patch(`/parties/${declared.owner.id}`, { tdsExempt: true }).expect(200);
      await A().post(`/trips/${(await settlement(declared.settlements[0])).tripId}/settlement`).expect(201);
      expect(await settlement(declared.settlements[0])).toMatchObject({ tdsPaise: 0, tdsReason: 'DECLARATION', tdsSection: '393(4) Table Sl. 8' });

      const noPan = await supplierWithTrips([40_000_00]);
      await ctx.prisma.party.update({ where: { id: noPan.owner.id }, data: { pan: null } });
      await F().post(`/settlements/${noPan.settlements[0]}/approve`).expect(201);
      const s = await settlement(noPan.settlements[0]);
      expect(s).toMatchObject({ tdsRateBps: 2000, tdsPaise: 8_000_00, tdsReason: 'NO_PAN', tdsSection: '393(1) Table Sl. 6(i) read with 397' });

      // A second approval is refused and changes nothing.
      expect((await F().post(`/settlements/${s.id}/approve`).expect(409)).body.code).toBe('NOT_DRAFT');
      expect(await settlement(s.id)).toEqual(s);
    });
  });
});
