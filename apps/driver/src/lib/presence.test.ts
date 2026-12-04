import { Fix, PresencePinger, firstFix, newestFix, rejoinIfLive } from './presence';

const fix = (at: number, extra: Partial<Fix> = {}): Fix => ({ lat: 12.97, lng: 77.59, at, speed: 10, ...extra });

function setup(answer: (body: unknown) => unknown) {
  let clock = 100_000;
  const sent: unknown[] = [];
  const api = { post: async <T,>(_p: string, body: unknown) => { sent.push(body); return answer(body) as T; } };
  const pinger = new PresencePinger(api, 10_000, () => clock);
  return { pinger, sent, tick: (ms: number) => (clock += ms) };
}

describe('presence pings', () => {
  it('sends the newest fix with speed in km/h, at most once per interval', async () => {
    const { pinger, sent, tick } = setup(() => ({ inServiceArea: true, tripId: 't1' }));
    expect(await pinger.onFixes([fix(1), fix(3), fix(2)])).toEqual({ kind: 'SENT', inServiceArea: true, tripId: 't1' });
    expect(sent).toEqual([{ lat: 12.97, lng: 77.59, speedKmph: 36 }]);
    tick(5_000);
    expect(await pinger.onFixes([fix(4)])).toEqual({ kind: 'SKIPPED' });
    tick(4_000); // 9 s: within the 20 % allowance
    expect((await pinger.onFixes([fix(5)])).kind).toBe('SENT');
    tick(20_000);
    expect(await pinger.onFixes([fix(5)])).toEqual({ kind: 'SKIPPED' }); // nothing newer than the last fix
  });

  it('reports being taken offline and simulated positions', async () => {
    const off = setup(() => { throw { code: 'NOT_ONLINE' }; });
    expect(await off.pinger.onFixes([fix(1)])).toEqual({ kind: 'OFFLINE' });
    const mock = setup(() => { throw { code: 'MOCK_LOCATION' }; });
    expect(await mock.pinger.onFixes([fix(1, { mocked: true })])).toEqual({ kind: 'MOCK' });
    expect(mock.sent).toEqual([{ lat: 12.97, lng: 77.59, speedKmph: 36, mock: true }]);
  });

  it('tries again with the next fix after a failure', async () => {
    let fail = true;
    const { pinger, sent } = setup(() => { if (fail) { fail = false; throw { code: 'NETWORK' }; } return { inServiceArea: false, tripId: null }; });
    expect(await pinger.onFixes([fix(1)])).toEqual({ kind: 'FAILED', code: 'NETWORK' });
    expect(await pinger.onFixes([fix(2, { speed: null })])).toEqual({ kind: 'SENT', inServiceArea: false, tripId: null });
    expect(sent[1]).toEqual({ lat: 12.97, lng: 77.59 });
  });

  it('follows the server interval, never below 3 seconds', async () => {
    const { pinger, tick } = setup(() => ({ inServiceArea: true, tripId: null }));
    pinger.setInterval(1);
    await pinger.onFixes([fix(1)]);
    tick(2_000);
    expect((await pinger.onFixes([fix(2)])).kind).toBe('SKIPPED');
    tick(500);
    expect((await pinger.onFixes([fix(3)])).kind).toBe('SENT');
  });

  it('stops for good when the session is over or the account barred', async () => {
    for (const err of [{ status: 401, code: 'SESSION_EXPIRED' }, { status: 403, code: 'DRIVER_INACTIVE' }]) {
      const { pinger } = setup(() => { throw err; });
      expect(await pinger.onFixes([fix(5)])).toEqual({ kind: 'ENDED' });
    }
    const { pinger } = setup(() => { throw { status: 0, code: 'NETWORK' }; });
    expect(await pinger.onFixes([fix(5)])).toEqual({ kind: 'FAILED', code: 'NETWORK' });
  });

  it('ignores broken fixes', () => {
    expect(newestFix([fix(5, { lat: NaN })], 0)).toBeNull();
    expect(newestFix([fix(5)], 5)).toBeNull();
    expect(newestFix([], 0)).toBeNull();
  });

  it('uses the last known position when GPS does not answer in time, and says when there is none', async () => {
    const never = () => new Promise<Fix>(() => undefined);
    expect(await firstFix(async () => fix(9), async () => fix(1), 50)).toMatchObject({ at: 9 });
    expect(await firstFix(never, async () => fix(1), 20)).toMatchObject({ at: 1 });
    expect(await firstFix(async () => { throw new Error('off'); }, async () => fix(2), 1_000)).toMatchObject({ at: 2 });
    await expect(firstFix(never, async () => null, 20)).rejects.toMatchObject({ code: 'NO_FIX' });
  });

  it('goes back online when taken offline during a trip, and only then', async () => {
    const calls: Array<[string, unknown]> = [];
    const api = (statuses: string[], fail = false) => ({
      get: async <T,>(path: string) => { calls.push([path, null]); return { items: statuses.map((status) => ({ status })) } as T; },
      post: async <T,>(path: string, body: unknown) => { calls.push([path, body]); if (fail) throw { code: 'DRIVER_INACTIVE' }; return {} as T; },
    });
    expect(await rejoinIfLive(api(['IN_TRANSIT']), [fix(5), fix(7)], 'v1')).toBe(true);
    expect(calls.at(-1)).toEqual(['/presence/online', { vehicleId: 'v1', lat: 12.97, lng: 77.59 }]);
    calls.length = 0;
    expect(await rejoinIfLive(api(['CLOSED', 'CANCELLED']), [fix(5)], 'v1')).toBe(false);
    expect(calls.map((c) => c[0])).toEqual(['/trips']);
    expect(await rejoinIfLive(api(['LOADED'], true), [fix(5)], 'v1')).toBe(false);
    calls.length = 0;
    expect(await rejoinIfLive(api(['LOADED']), [fix(5)], null)).toBe(false);
    expect(await rejoinIfLive(api(['LOADED']), [fix(5, { mocked: true })], 'v1')).toBe(false);
    expect(await rejoinIfLive(api(['LOADED']), [], 'v1')).toBe(false);
    expect(calls).toEqual([]);
  });
});
