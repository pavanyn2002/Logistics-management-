import { randomBytes } from 'node:crypto';
import { encryptField } from '../common/crypto';
import { TestMaps } from '../maps/mock';
import { MapsError, MatrixOptions } from '../maps/types';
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

  it('gives a planning matrix, asks only for cells it has not had in the last half hour, and reads only the cache when told', async () => {
    const matrix = jest.spyOn(test, 'matrix');
    const s = service({ code: 'test', config: {} });
    const YARD = { lat: 13.0213, lng: 77.5503 };
    const first = await s.matrix([PEENYA, MALLESWARAM], 'CAR');
    expect(first).toMatchObject({ answered: 2, of: 2, failure: null });
    expect(first.distances[0][0]).toBe(0);
    expect(first.distances[0][1]).toBeGreaterThan(6000);
    expect(await s.matrix([PEENYA, MALLESWARAM], 'CAR')).toEqual(first);
    expect(matrix).toHaveBeenCalledTimes(1);
    // A new point: only the rows with cells missing are asked, and only from the cache inside a transaction.
    const cached = await s.matrix([PEENYA, MALLESWARAM, YARD], 'CAR', { cachedOnly: true });
    expect(matrix).toHaveBeenCalledTimes(1);
    expect(cached).toMatchObject({ answered: 2, of: 6 });
    expect(cached.distances[0][2]).toBeNull();
    const third = await s.matrix([PEENYA, MALLESWARAM, YARD], 'CAR');
    expect(matrix).toHaveBeenCalledTimes(2);
    expect(matrix.mock.calls[1][0]).toHaveLength(3);
    expect(third.answered).toBe(6);
    // Another profile is another matrix.
    await s.matrix([PEENYA, MALLESWARAM], 'TRUCK');
    expect(matrix).toHaveBeenCalledTimes(3);
  });

  it('counts no leg between two stops at one place, so a plan is not called mixed for them (review of L30b)', async () => {
    const m = await service({ code: 'test', config: {} }).matrix([PEENYA, { ...PEENYA }, MALLESWARAM], 'CAR');
    expect(m).toMatchObject({ answered: 4, of: 4, failure: null });
    expect(m.distances[0][1]).toBe(0);
  });

  it('reads the cache inside a transaction even while another maps call has failed (review of L30b)', async () => {
    const s = service({ code: 'test', config: {} });
    await s.matrix([PEENYA, MALLESWARAM], 'CAR');
    (s as unknown as { downUntil: number }).downUntil = Date.now() + 60_000;
    expect(await s.matrix([PEENYA, MALLESWARAM], 'CAR', { cachedOnly: true })).toMatchObject({ answered: 2, failure: null });
    expect(await s.matrix([PEENYA, MALLESWARAM], 'CAR')).toMatchObject({ answered: 0, failure: expect.stringMatching(/a moment ago/) });
  });

  it('keeps the blocks that came before the time limit, stops asking, and estimates the rest (review of L30b)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      let stopped = false;
      jest.spyOn(test, 'matrix').mockImplementation(async (_s, _d, _p, _c, opts?: MatrixOptions) => {
        opts?.onBlock?.(0, 0, { distances: [[0, 7000]], durations: [[0, 900]] });
        await new Promise<void>((_r, reject) => opts?.signal?.addEventListener('abort', () => { stopped = true; reject(new MapsError('aborted', false)); }));
        return { distances: [], durations: [] };
      });
      const s = service({ code: 'test', config: {} });
      const asked = s.matrix([PEENYA, MALLESWARAM], 'CAR');
      await jest.advanceTimersByTimeAsync(25_000);
      const m = await asked;
      expect(stopped).toBe(true);
      expect(m).toMatchObject({ answered: 1, of: 2, failure: expect.stringMatching(/took too long/) });
      expect(m.distances[0][1]).toBe(7000);
      expect(m.distances[1][0]).toBeNull();
      // Not a failure of the provider: the next plan asks only for what is missing.
      expect((s as unknown as { downUntil: number }).downUntil).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('plans with estimates when the provider fails or has no road, saying why', async () => {
    const down = service({ code: 'test', config: { unreachable: true } });
    expect(await down.matrix([PEENYA, MALLESWARAM], 'CAR')).toMatchObject({ answered: 0, failure: expect.stringMatching(/no road times/) });
    expect(await down.matrix([PEENYA, MALLESWARAM], 'CAR')).toMatchObject({ answered: 0, failure: expect.stringMatching(/a moment ago/) });
    const none = await service({ code: 'test', config: { noRoute: true } }).matrix([PEENYA, MALLESWARAM], 'CAR');
    expect(none).toMatchObject({ answered: 0, of: 2, failure: null });
    expect(none.distances[0][1]).toBeNull();
    expect(await service(null).matrix([PEENYA, MALLESWARAM], 'CAR')).toMatchObject({ answered: 0, failure: null });
    expect(await service({ code: 'test', config: {} }).matrix([PEENYA, { lat: 51.5, lng: -0.1 }], 'CAR')).toMatchObject({ answered: 0 });
  });

  it('gives no road, never an error, when the settings cannot be read', async () => {
    const route = jest.spyOn(test, 'route');
    const prisma = { mapProvider: { findFirst: async () => ({ code: 'test', name: 'Test', enabled: true, configEnc: 'damaged', createdAt: new Date(), updatedAt: new Date() }) } };
    const s = new MapsService(prisma as never, null as never, { env: 'development', dataKey: KEY } as never);
    expect(await s.road([PEENYA, MALLESWARAM], 'CAR')).toBeNull();
    expect(route).not.toHaveBeenCalled();
  });
});
