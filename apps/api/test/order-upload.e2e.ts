import { localDate, localInstant, weekdayOf } from '../src/domain/slots';
import { Ctx, World, phone, start, uniq } from './helpers';

/** Sheet upload of a day's orders with hub and slot columns, row-level errors and safe re-upload (PRD CHN-7, STF-6; task L33). */
describe('order sheet upload', () => {
  let ctx: Ctx;
  let admin: { id: string; token: string };
  let world: World;
  let merchant: { id: string };
  let hub: { id: string; code: string };

  const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
    type: 'Polygon',
    coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
  });
  const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const at = (date: string, hhmm: string) => localInstant(date, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))).toISOString();
  const A = () => ctx.api(admin.token);

  const HEADER = 'reference,hubCode,slotDate,slotStart,pickupAt,dropName,dropAddress,dropCity,dropState,dropPincode,receiverPhone,material,weightKg,packages,vehicleType,priceRupees';
  const line = (ref: string, over: Partial<Record<string, string>> = {}) => {
    const v: Record<string, string> = {
      reference: ref, hubCode: hub.code, slotDate: day(2), slotStart: '10:00', pickupAt: '', dropName: 'Asha', dropAddress: '"12, 4th Cross, BTM"', dropCity: 'Bengaluru', dropState: '29', dropPincode: '560076',
      receiverPhone: phone(), material: 'Groceries', weightKg: '20', packages: '2', vehicleType: 'THREE_WHEELER', priceRupees: '120.50', ...over,
    };
    return HEADER.split(',').map((c) => v[c] ?? '').join(',');
  };
  const sheet = (...lines: string[]) => [HEADER, ...lines].join('\r\n');
  const upload = (csv: string, dryRun = false, customerId = merchant.id) => A().post('/orders/upload', { customerId, csv, dryRun });

  beforeAll(async () => {
    ctx = await start();
    admin = await ctx.staff('ADMIN');
    world = new World(ctx, admin.token);
    await A().put('/settings/serviceTypes', { value: { cityScheduled: true } }).expect(200);
    await A().put('/settings/channels', { value: { uploadEnabled: true } }).expect(200);
    const blr = (await A().post('/cities', { code: 'bengaluru', name: 'Bengaluru', stateCode: '29', centreLat: 12.97, centreLng: 77.59 }).expect(201)).body;
    const south = (await A().post(`/cities/${blr.id}/zones`, { name: 'South', geometry: box(77.5, 12.85, 77.7, 12.99), pincodes: ['560011', '560076'] }).expect(201)).body;
    merchant = await world.customer({ stateCode: '29', gstin: '29AAACC1206D1ZM' });
    hub = (await A().post('/hubs', {
      ownerId: merchant.id, code: `H${uniq()}`, name: 'Jayanagar store', addressLine: '9th Main, Jayanagar', pincode: '560011', lat: 12.93, lng: 77.58,
      openingHours: {}, contactPhone: phone(), zoneIds: [south.id],
    }).expect(201)).body;
    await A().post(`/hubs/${hub.id}/slot-templates`, { weekday: weekdayOf(day(2)), from: '10:00', to: '12:00', capacity: 4, cutoffMinutes: 60, validFrom: at(day(-1), '00:00') }).expect(201);
  });
  afterAll(() => ctx.close());

  it('finds a slot whose template came into force earlier on the same day (review of L33)', async () => {
    // Before the fix the template was matched against midnight, so one made at 09:00 hid its own 14:00 slot.
    await A().post(`/hubs/${hub.id}/slot-templates`, { weekday: weekdayOf(day(2)), from: '14:00', to: '16:00', capacity: 4, cutoffMinutes: 60, validFrom: at(day(2), '09:00') }).expect(201);
    const check = (await upload(sheet(line('SO-LATE', { slotStart: '14:00' })), true).expect(200)).body;
    expect(check.rows).toEqual([expect.objectContaining({ reference: 'SO-LATE', status: 'READY' })]);
  });

  it('checks a sheet row by row without creating anything, then creates its good rows and reports the bad ones', async () => {
    const csv = sheet(
      line('SO-1'),
      line('SO-2', { slotStart: '', slotDate: '', pickupAt: `${day(2)} 09:30` }),
      line('SO-3', { slotStart: '15:00' }),
      line('SO-4', { weightKg: 'heavy', dropName: '' }),
      line('SO-1'),
      line('SO-5', { hubCode: 'NOPE' }),
      line('SO-6', { vehicleType: 'HOVERCRAFT' }),
    );
    const check = (await upload(csv, true).expect(200)).body;
    expect(check).toMatchObject({ dryRun: true, ready: 3, created: 0, errors: 4 });
    expect(check.rows.map((r: { line: number; status: string }) => [r.line, r.status])).toEqual([[2, 'READY'], [3, 'READY'], [4, 'ERROR'], [5, 'ERROR'], [6, 'ERROR'], [7, 'ERROR'], [8, 'READY']]);
    expect(check.rows[2].errors).toEqual([expect.stringMatching(/no slot starting at 15:00/)]);
    expect(check.rows[3].errors.join(' ')).toMatch(/weightKg: a whole number.*dropName: needed|dropName: needed.*weightKg/);
    expect(check.rows[4].errors).toEqual(['reference: already on line 2 of this sheet']);
    expect(check.rows[5].errors).toEqual([expect.stringMatching(/no hub "NOPE"/)]);
    expect(await ctx.prisma.order.count({ where: { customerId: merchant.id } })).toBe(0);

    const done = (await upload(csv).expect(200)).body;
    expect(done).toMatchObject({ dryRun: false, created: 2, errors: 5 });
    // A vehicle type the business does not run is found only when the order is made: reported on its row.
    expect(done.rows[6]).toMatchObject({ reference: 'SO-6', status: 'ERROR', errors: [expect.stringMatching(/vehicle type/i)] });
    const [o1] = await ctx.prisma.order.findMany({ where: { customerId: merchant.id, externalRef: 'SO-1' }, include: { slotBookings: true, hub: true } });
    expect(o1).toMatchObject({ channel: 'UPLOAD', serviceType: 'CITY_SCHEDULED', pricePaise: 120_50, pickupAddress: '9th Main, Jayanagar', dropAddress: '12, 4th Cross, BTM', packages: 2 });
    expect(o1.hub?.code).toBe(hub.code);
    expect(o1.slotBookings).toEqual([expect.objectContaining({ status: 'CONFIRMED' })]);
    expect(o1.reportingAt.toISOString()).toBe(at(day(2), '10:00'));
    const o2 = await ctx.prisma.order.findFirstOrThrow({ where: { customerId: merchant.id, externalRef: 'SO-2' } });
    expect(o2.reportingAt.toISOString()).toBe(at(day(2), '09:30'));

    // Uploaded again (fixed), the rows already made are not made twice.
    const again = (await upload(sheet(line('SO-1'), line('SO-3'), line('SO-2', { slotStart: '', slotDate: '', pickupAt: `${day(2)} 09:30` }))).expect(200)).body;
    expect(again.rows.map((r: { status: string }) => r.status)).toEqual(['EXISTS', 'CREATED', 'EXISTS']);
    expect(again.rows[0].orderNo).toBe(o1.orderNo);
    expect(await ctx.prisma.order.count({ where: { customerId: merchant.id } })).toBe(3);
  });

  it('makes one order when the same sheet is uploaded twice at once, and stops at the slot\'s capacity', async () => {
    const csv = sheet(line('SO-10'), line('SO-11'));
    const [a, b] = await Promise.all([upload(csv), upload(csv)]);
    const statuses = [...a.body.rows, ...b.body.rows].map((r: { status: string }) => r.status).sort();
    expect(statuses).toEqual(['CREATED', 'CREATED', 'EXISTS', 'EXISTS']);
    expect(await ctx.prisma.order.count({ where: { customerId: merchant.id, externalRef: { in: ['SO-10', 'SO-11'] } } })).toBe(2);
    // The slot holds 4: SO-1, SO-3 (fixed on the second upload), SO-10 and SO-11 fill it.
    const full = (await upload(sheet(line('SO-12'))).expect(200)).body;
    expect(full.rows[0]).toMatchObject({ status: 'ERROR', errors: [expect.stringMatching(/full/i)] });
  });

  it('is for admins and operations staff, with the sheet channel open, for an active customer, and a readable sheet', async () => {
    const finance = await ctx.staff('FINANCE');
    await ctx.api(finance.token).post('/orders/upload', { customerId: merchant.id, csv: sheet(line('SO-20')) }).expect(403);
    const ops = await ctx.staff('OPS');
    await ctx.api(ops.token).post('/orders/upload', { customerId: merchant.id, csv: sheet(line('SO-20')), dryRun: true }).expect(200);
    expect((await upload('reference,colour\nX,red').expect(400)).body).toMatchObject({ code: 'BAD_SHEET', message: expect.stringMatching(/Unknown column/) });
    expect((await upload(sheet(line('SO-20')), false, (await world.agency()).id).expect(422)).body.code).toBe('BAD_CUSTOMER');
    await A().post('/orders/upload', { customerId: merchant.id, csv: 'x'.repeat(240_001) }).expect(400);
    const template = await A().get('/orders/upload/template.csv').expect(200);
    expect(template.headers['content-type']).toMatch(/text\/csv/);
    expect(template.text.split(',')[0]).toBe('reference');

    await A().put('/settings/channels', { value: { uploadEnabled: false } }).expect(200);
    expect((await upload(sheet(line('SO-21'))).expect(403)).body.code).toBe('CHANNEL_CLOSED');
    await A().put('/settings/channels', { value: { uploadEnabled: true } }).expect(200);
  });
});
