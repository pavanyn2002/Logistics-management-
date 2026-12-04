/**
 * The install CLI's work (PRD INS-1, task L19), apart from the process so it can be tested: reads the profile, signs
 * in as an admin, applies it, and returns the exit code: 0 applied, 1 refused by the API, 2 a bad file or setup.
 */
import { ApiClient, applyProfile, parseProfile } from './profile';

export interface CliDeps {
  env: Record<string, string | undefined>;
  /** Reads a file, or standard input for "-". */
  readFile: (file: string) => string;
  fetch: typeof fetch;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const USAGE = 'Usage: node dist/install/cli.js [--dry-run] <profile.json | ->';
const DEFAULT_API = 'http://127.0.0.1:3000/api/v1';

class SetupError extends Error {}

async function call<T>(deps: CliDeps, base: string, token: string | null, method: string, path: string, body?: object): Promise<T> {
  const res = await deps.fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text.slice(0, 200) };
  }
  if (!res.ok) {
    const d = (data ?? {}) as { code?: string; message?: unknown };
    const message = Array.isArray(d.message) ? d.message.join('; ') : String(d.message ?? res.statusText);
    throw new Error(`${res.status} ${d.code ?? ''} ${message}`.replace(/\s+/g, ' ').trim());
  }
  return data as T;
}

async function signIn(deps: CliDeps, base: string): Promise<string> {
  if (deps.env.LMS_TOKEN) return deps.env.LMS_TOKEN;
  const email = deps.env.LMS_ADMIN_EMAIL;
  const password = deps.env.LMS_ADMIN_PASSWORD;
  if (!email || !password) throw new SetupError('Set LMS_ADMIN_EMAIL and LMS_ADMIN_PASSWORD (an admin login), or LMS_TOKEN');
  let res: { accessToken: string; user: { role: string } };
  try {
    res = await call(deps, base, null, 'POST', '/auth/login', { email, password });
  } catch (err) {
    throw new SetupError(`Could not sign in at ${base}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.user.role !== 'ADMIN') throw new SetupError('That login is not an admin');
  return res.accessToken;
}

function readProfile(deps: CliDeps, file: string): unknown {
  let text: string;
  try {
    text = deps.readFile(file);
  } catch (err) {
    throw new SetupError(`Cannot read ${file === '-' ? 'standard input' : file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SetupError(`The profile is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function apply(argv: string[], deps: CliDeps): Promise<number> {
  const dryRun = argv.includes('--dry-run');
  const unknown = argv.find((a) => a.startsWith('--') && a !== '--dry-run');
  if (unknown) throw new SetupError(`Unknown option ${unknown}. ${USAGE}`);
  const file = argv.find((a) => a === '-' || !a.startsWith('--'));
  if (!file) throw new SetupError(USAGE);
  const parsed = parseProfile(readProfile(deps, file));
  if (!parsed.ok) {
    deps.err(`The profile has ${parsed.errors.length} problem(s); nothing was changed:\n${parsed.errors.map((e) => `  - ${e}`).join('\n')}\n`);
    return 2;
  }
  const base = (deps.env.LMS_API_URL ?? DEFAULT_API).replace(/\/$/, '');
  const token = await signIn(deps, base);
  const api: ApiClient = {
    get: (path) => call(deps, base, token, 'GET', path),
    send: (method, path, body) => call(deps, base, token, method, path, body),
  };
  const result = await applyProfile(parsed.profile, api, (line) => deps.out(`${line}\n`), dryRun);
  deps.out(`${dryRun ? 'Would change' : 'Changed'} ${result.changed.length}; unchanged ${result.unchanged.length}.\n`);
  return 0;
}

export async function runInstall(argv: string[], deps: CliDeps): Promise<number> {
  try {
    return await apply(argv, deps);
  } catch (err) {
    deps.err(`${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof SetupError) return 2;
    deps.err('What came before this line was applied; fix the profile and run it again (it is safe to repeat).\n');
    return 1;
  }
}
