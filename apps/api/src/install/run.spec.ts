import { CliDeps, USAGE, runInstall } from './run';

type Route = (method: string, path: string, body: unknown, auth: string | null) => { status: number; body?: unknown } | undefined;

/** A fake API: each request goes to `route`; anything it does not answer is a 404. */
function deps(route: Route, over: Partial<CliDeps> = {}, files: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[] = [];
  const d: CliDeps = {
    env: { LMS_ADMIN_EMAIL: 'admin@example.com', LMS_ADMIN_PASSWORD: 'pw', LMS_API_URL: 'http://api.test/api/v1/' },
    readFile: (file) => {
      if (!(file in files)) throw new Error('ENOENT: no such file');
      return files[file];
    },
    fetch: (async (input: string, init?: RequestInit) => {
      const path = String(input).replace('http://api.test/api/v1', '');
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${path}`);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
      const r = route(method, path, init?.body ? JSON.parse(String(init.body)) : undefined, auth) ?? { status: 404, body: { code: 'NOT_FOUND', message: 'Not found' } };
      return new Response(r.body === undefined ? '' : JSON.stringify(r.body), { status: r.status });
    }) as typeof fetch,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...over,
  };
  return { d, out, err, calls };
}

const admin: Route = (method, path) => {
  if (method === 'POST' && path === '/auth/login') return { status: 200, body: { accessToken: 'tok', user: { role: 'ADMIN' } } };
  if (method === 'GET' && path === '/settings') return { status: 200, body: { branding: { appName: 'Old name' } } };
  // Before changing a setting, the kit checks no change to it already waits for approval (L45).
  if (method === 'GET' && path === '/approvals?status=PENDING') return { status: 200, body: [] };
  return undefined;
};
const PROFILE = JSON.stringify({ version: 1, _readme: 'notes', settings: { branding: { appName: 'Ravi Move' } } });

describe('install CLI', () => {
  it('signs in, applies the profile with the token and reports what changed (exit 0)', async () => {
    const sent: unknown[] = [];
    const t = deps((m, p, body, auth) => {
      if (m === 'PUT' && p === '/settings/branding') {
        expect(auth).toBe('Bearer tok');
        sent.push(body);
        return { status: 200, body: {} };
      }
      return admin(m, p, body, auth);
    }, {}, { 'install.json': PROFILE });
    expect(await runInstall(['install.json'], t.d)).toBe(0);
    expect(t.calls).toEqual(['POST /auth/login', 'GET /settings', 'GET /approvals?status=PENDING', 'PUT /settings/branding']);
    expect(sent).toEqual([{ value: { appName: 'Ravi Move' } }]);
    expect(t.out.join('')).toContain('Changed 1; unchanged 0.');
  });

  it('changes nothing on a dry run', async () => {
    const t = deps(admin, {}, { '-': PROFILE });
    expect(await runInstall(['--dry-run', '-'], t.d)).toBe(0);
    expect(t.calls).toEqual(['POST /auth/login', 'GET /settings', 'GET /approvals?status=PENDING']);
    expect(t.out.join('')).toContain('would save settings "branding" (appName)');
    expect(t.out.join('')).toContain('Would change 1');
  });

  it('exits 1 when the API refuses a step, naming the step and its reason', async () => {
    const t = deps((m, p, b, a) => (m === 'PUT' ? { status: 422, body: { code: 'BAD_SETTING', message: ['appName too long', 'colour'] } } : admin(m, p, b, a)), {}, { '-': PROFILE });
    expect(await runInstall(['-'], t.d)).toBe(1);
    expect(t.err.join('')).toContain('save settings "branding" (appName): 422 BAD_SETTING appName too long; colour');
    expect(t.err.join('')).toContain('safe to repeat');
  });

  it('exits 2 without calling the API on a bad file', async () => {
    const cases: [string[], Record<string, string>, RegExp][] = [
      [[], {}, new RegExp(USAGE.replace(/[[\]|.]/g, '\\$&'))],
      [['--force', 'install.json'], { 'install.json': PROFILE }, /Unknown option --force/],
      [['missing.json'], {}, /Cannot read missing.json/],
      [['-'], { '-': '{ not json' }, /not valid JSON/],
      [['-'], { '-': JSON.stringify({ version: 2 }) }, /1 problem\(s\); nothing was changed:\n {2}- version must be 1/],
    ];
    for (const [argv, files, message] of cases) {
      const t = deps(admin, {}, files);
      expect(await runInstall(argv, t.d)).toBe(2);
      expect(t.err.join('')).toMatch(message);
      expect(t.calls).toEqual([]);
    }
  });

  it('exits 2 when the login is missing, wrong or not an admin', async () => {
    const noLogin = deps(admin, { env: {} }, { '-': PROFILE });
    expect(await runInstall(['-'], noLogin.d)).toBe(2);
    expect(noLogin.err.join('')).toContain('Set LMS_ADMIN_EMAIL and LMS_ADMIN_PASSWORD');

    const wrong = deps(() => ({ status: 401, body: { code: 'UNAUTHORIZED', message: 'Wrong email or password' } }), {}, { '-': PROFILE });
    expect(await runInstall(['-'], wrong.d)).toBe(2);
    expect(wrong.err.join('')).toContain('Could not sign in at http://api.test/api/v1: 401 UNAUTHORIZED Wrong email or password');

    const ops = deps(() => ({ status: 200, body: { accessToken: 't', user: { role: 'OPS' } } }), {}, { '-': PROFILE });
    expect(await runInstall(['-'], ops.d)).toBe(2);
    expect(ops.err.join('')).toContain('not an admin');
    expect(ops.calls).toEqual(['POST /auth/login']);
  });

  it('uses a given token without signing in', async () => {
    const t = deps((m, p, _b, auth) => (auth !== 'Bearer given' ? undefined : p === '/approvals?status=PENDING' ? { status: 200, body: [] } : m === 'PUT' || p === '/settings' ? { status: 200, body: {} } : undefined), { env: { LMS_TOKEN: 'given', LMS_API_URL: 'http://api.test/api/v1' } }, { '-': PROFILE });
    expect(await runInstall(['-'], t.d)).toBe(0);
    expect(t.calls).toEqual(['GET /settings', 'GET /approvals?status=PENDING', 'PUT /settings/branding']);
  });
});
