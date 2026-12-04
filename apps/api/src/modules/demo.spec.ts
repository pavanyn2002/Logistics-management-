import { DemoService } from './demo';

describe('DemoService', () => {
  it('is refused unless the install has DEMO_MODE on, whatever NODE_ENV is, and says so', async () => {
    for (const env of ['production', 'development', 'test']) {
      const off = new DemoService(null as never, null as never, null as never, null as never, { env, demoMode: false } as never);
      await expect(off.start({}, { id: 'a' } as never)).rejects.toMatchObject({ code: 'DEMO_NOT_ALLOWED', status: 403 });
      await expect(off.stop()).rejects.toMatchObject({ code: 'DEMO_NOT_ALLOWED' });
      expect(await off.status()).toEqual({ allowed: false, running: false, drivers: [] });
      // Never running, its beat does nothing.
      await expect(off.tick()).resolves.toBeUndefined();
    }
  });
});
