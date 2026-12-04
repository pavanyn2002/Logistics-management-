import { AsyncBackend, HydratedStorage } from './storage';

function backend(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const log: string[] = [];
  const b: AsyncBackend = {
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => { log.push(`set ${k}=${v}`); data.set(k, v); },
    remove: async (k) => { log.push(`remove ${k}`); data.delete(k); },
  };
  return { b, data, log };
}

describe('hydrated storage', () => {
  it('reads what the phone holds after hydrating', async () => {
    const { b } = backend({ token: 'abc', other: 'x' });
    const s = new HydratedStorage(b);
    expect(s.getItem('token')).toBeNull();
    await s.hydrate(['token']);
    expect(s.getItem('token')).toBe('abc');
    expect(s.getItem('other')).toBeNull();
  });

  it('answers at once and writes through to the phone in order', async () => {
    const { b, data, log } = backend();
    const s = new HydratedStorage(b);
    s.setItem('k', '1');
    s.removeItem('k');
    s.setItem('k', '2');
    expect(s.getItem('k')).toBe('2');
    await s.flushed();
    expect(log).toEqual(['set k=1', 'remove k', 'set k=2']);
    expect(data.get('k')).toBe('2');
  });

  it('reports a failed write and keeps going', async () => {
    const errors: unknown[] = [];
    const { b, data } = backend();
    let fail = true;
    const flaky: AsyncBackend = { ...b, set: async (k, v) => { if (fail) { fail = false; throw new Error('disk full'); } await b.set(k, v); } };
    const s = new HydratedStorage(flaky, (e) => errors.push(e));
    s.setItem('a', '1');
    s.setItem('b', '2');
    await s.flushed();
    expect(errors).toHaveLength(1);
    expect(data.get('b')).toBe('2');
  });
});
