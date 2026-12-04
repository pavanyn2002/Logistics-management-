import { randomBytes } from 'node:crypto';
import { encryptField } from '../common/crypto';
import { TestMaps } from '../maps/mock';
import { MAPS_ADAPTERS, MapsService } from './maps';

const KEY = randomBytes(32);
const PEENYA = { lat: 13.0285, lng: 77.5197 };
const MALLESWARAM = { lat: 13.0035, lng: 77.5709 };

/** The service over a pretend database holding one provider row (or none). */
function service(row: { code: string; config: object } | null, env = 'development') {
  const stored = row ? { code: row.code, name: row.code, enabled: true, configEnc: encryptField(JSON.stringify(row.config), KEY), createdAt: new Date(), updatedAt: new Date() } : null;
  const prisma = {
    mapProvider: { findFirst: async () => stored, findMany: async () => (stored ? [stored] : []), findUnique: async () => stored },
  };
  return new MapsService(prisma as never, null as never, { env, dataKey: KEY } as never);
}

describe('MapsService', () => {
  const test = MAPS_ADAPTERS.find((a) => a.code === 'test') as TestMaps;
  afterEach(() => jest.restoreAllMocks());

  it('neither lists nor uses the test provider in production', async () => {
    const prod = service({ code: 'test', config: {} }, 'production');
    expect((await prod.listProviders()).map((p) => p.code)).toEqual(['mappls']);
    await expect(prod.configure('test', { enabled: true, config: {} })).rejects.toMatchObject({ status: 404 });
    expect(await prod.road([PEENYA, MALLESWARAM], 'CAR')).toBeNull();
    expect(await prod.available()).toEqual({ search: false });
    expect((await service({ code: 'test', config: {} }).listProviders()).map((p) => p.code)).toEqual(['test', 'mappls']);
  });

  it('keeps a road for the same points and profile, and asks again for another profile', async () => {
    const route = jest.spyOn(test, 'route');
    const s = service({ code: 'test', config: {} });
    const first = await s.road([PEENYA, MALLESWARAM], 'CAR');
    expect(first).not.toBeNull();
    expect(await s.road([{ lat: PEENYA.lat + 0.00001, lng: PEENYA.lng }, MALLESWARAM], 'CAR')).toEqual(first);
    expect(route).toHaveBeenCalledTimes(1);
    await s.road([PEENYA, MALLESWARAM], 'TRUCK');
    expect(route).toHaveBeenCalledTimes(2);
  });

  it('leaves a failing provider alone for a minute, so quotes do not wait on it again', async () => {
    const route = jest.spyOn(test, 'route');
    const s = service({ code: 'test', config: { unreachable: true } });
    expect(await s.road([PEENYA, MALLESWARAM], 'CAR')).toBeNull();
    expect(await s.road([MALLESWARAM, PEENYA], 'CAR')).toBeNull();
    expect(route).toHaveBeenCalledTimes(1);
    const later = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    await s.road([MALLESWARAM, PEENYA], 'CAR');
    expect(route).toHaveBeenCalledTimes(2);
    later.mockRestore();
  });

  it('gives no road, never an error, when the settings cannot be read', async () => {
    const route = jest.spyOn(test, 'route');
    const prisma = { mapProvider: { findFirst: async () => ({ code: 'test', name: 'Test', enabled: true, configEnc: 'damaged', createdAt: new Date(), updatedAt: new Date() }) } };
    const s = new MapsService(prisma as never, null as never, { env: 'development', dataKey: KEY } as never);
    expect(await s.road([PEENYA, MALLESWARAM], 'CAR')).toBeNull();
    expect(route).not.toHaveBeenCalled();
  });
});
