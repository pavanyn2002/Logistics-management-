/**
 * An install profile (PRD INS-1, task L19): a new client's settings, vehicle types, cities with their zones and fare
 * rules, driver earning rules and carriers, in one JSON file applied through the API, so every value passes the same
 * checks as the console. Applying it again is safe: settings are merged, cities, zones and vehicle types updated,
 * carriers saved again, and a fare or earning rule that already exists with the same start is left as it is (rules
 * are never edited; withdraw one in the console and add a new one).
 */

type Obj = Record<string, unknown>;

export interface InstallProfile {
  version: 1;
  settings?: Record<string, Obj>;
  vehicleTypes?: Obj[];
  cities?: Obj[];
  earningRules?: Obj[];
  carriers?: Obj[];
}

/** The API, signed in as an admin. Errors carry the server's code and message. */
export interface ApiClient {
  get<T>(path: string): Promise<T>;
  send<T>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: object): Promise<T>;
}

export interface ApplyResult {
  changed: string[];
  unchanged: string[];
}

const TOP_KEYS = ['version', 'settings', 'vehicleTypes', 'cities', 'earningRules', 'carriers'];

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): boolean => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));

/** Keys starting with "_" are notes for the person editing the file; they are never sent. */
export function withoutNotes<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutNotes(v)) as T;
  if (!isObj(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, withoutNotes(v)])) as T;
}

function list(raw: Obj, key: string, errors: string[]): Obj[] {
  const v = raw[key];
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every(isObj)) {
    errors.push(`${key} must be a list of objects`);
    return [];
  }
  return v;
}

function required(item: Obj, at: string, keys: string[], errors: string[]): void {
  for (const k of keys) if (typeof item[k] !== 'string' || !(item[k] as string).trim()) errors.push(`${at}.${k} is required`);
}

const ruleKey = (r: Obj, extra: string): string => `${String(r.vehicleType)} ${String(r[extra])} ${Date.parse(String(r.validFrom))}`;

/** The shape of the file; the values themselves are checked by the API when they are applied. */
export function parseProfile(input: unknown): { ok: true; profile: InstallProfile } | { ok: false; errors: string[] } {
  if (!isObj(input)) return { ok: false, errors: ['The profile must be a JSON object'] };
  const raw = withoutNotes(input);
  const errors: string[] = [];
  if (raw.version !== 1) errors.push('version must be 1');
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) errors.push(`Unknown key "${k}"`);
  if (raw.settings !== undefined) {
    if (!isObj(raw.settings)) errors.push('settings must be an object of settings groups');
    else for (const [group, v] of Object.entries(raw.settings)) if (!isObj(v)) errors.push(`settings.${group} must be an object of settings`);
  }
  const seen = (set: Set<string>, value: string) => (set.has(value) ? true : (set.add(value), false));

  const types = new Set<string>();
  list(raw, 'vehicleTypes', errors).forEach((t, i) => {
    required(t, `vehicleTypes[${i}]`, ['code'], errors);
    if (typeof t.code === 'string' && seen(types, t.code)) errors.push(`vehicleTypes[${i}] repeats the code "${t.code}"`);
  });

  const cities = new Set<string>();
  list(raw, 'cities', errors).forEach((c, i) => {
    const at = `cities[${i}]`;
    required(c, at, ['code', 'name', 'stateCode'], errors);
    if (typeof c.code === 'string' && seen(cities, c.code)) errors.push(`${at} repeats the city code "${c.code}"`);
    const zones = new Set<string>();
    list(c, 'zones', errors).forEach((z, j) => {
      required(z, `${at}.zones[${j}]`, ['name'], errors);
      if (typeof z.name === 'string' && seen(zones, z.name)) errors.push(`${at}.zones[${j}] repeats the zone "${z.name}"`);
    });
    const rules = new Set<string>();
    list(c, 'fareRules', errors).forEach((r, j) => {
      const rat = `${at}.fareRules[${j}]`;
      required(r, rat, ['vehicleType', 'serviceType'], errors);
      if (!isTime(r.validFrom)) errors.push(`${rat}.validFrom must be a date and time`);
      else if (seen(rules, ruleKey(r, 'serviceType'))) errors.push(`${rat} repeats a rule for ${String(r.vehicleType)} ${String(r.serviceType)} from the same time`);
    });
  });

  const earning = new Set<string>();
  list(raw, 'earningRules', errors).forEach((r, i) => {
    const at = `earningRules[${i}]`;
    required(r, at, ['vehicleType', 'kind'], errors);
    if (!isTime(r.validFrom)) errors.push(`${at}.validFrom must be a date and time`);
    else if (typeof r.kind === 'string' && seen(earning, ruleKey(r, 'kind'))) errors.push(`${at} repeats a rule for ${String(r.vehicleType)} ${r.kind} from the same time`);
  });

  const carriers = new Set<string>();
  list(raw, 'carriers', errors).forEach((c, i) => {
    const at = `carriers[${i}]`;
    required(c, at, ['code'], errors);
    if (typeof c.code === 'string' && seen(carriers, c.code)) errors.push(`${at} repeats the carrier "${c.code}"`);
    if (typeof c.enabled !== 'boolean') errors.push(`${at}.enabled must be true or false`);
    if (!isObj(c.config)) errors.push(`${at}.config must be an object`);
  });

  return errors.length ? { ok: false, errors } : { ok: true, profile: raw as unknown as InstallProfile };
}

const omit = (o: Obj, keys: string[]): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const sameTime = (a: unknown, b: unknown): boolean => Date.parse(String(a)) === Date.parse(String(b));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** The keys of `want` whose values differ from what is stored. */
const changedKeys = (want: Obj, have: Obj | undefined): string[] => Object.keys(want).filter((k) => !same(want[k], have?.[k]));
const only = (o: Obj, keys: string[]): Obj => Object.fromEntries(keys.map((k) => [k, o[k]]));
const listed = (keys: string[]) => ` (${keys.join(', ')})`;

/** Settings groups applied after everything else: opening the booking app waits until its cities and fares are in. */
const LAST_SETTINGS = ['channels'];

type Step = <T>(label: string, method: 'POST' | 'PUT' | 'PATCH', path: string, body: object) => Promise<T | null>;
type Keep = (label: string) => void;
/** Whether a change of this kind already waits for a second approver (task L45), so a re-run does not ask twice. */
type Waiting = (kind: string, match: (payload: Obj, targetId: string | null) => boolean) => Promise<boolean>;

/**
 * Applies a parsed profile in order: settings, vehicle types, cities (each with its zones and fare rules), earning
 * rules, carriers, then the order channels. Each item is compared with what is stored and only what differs is sent:
 * the file wins for the values it lists, and values it leaves out are not touched. Stops at the first refusal, naming
 * the step; what was applied before it stays, and applying the profile again carries on from there. A dry run reads
 * what exists and lists the changes without sending them (the API checks the values only when they are applied).
 */
export async function applyProfile(profile: InstallProfile, api: ApiClient, log: (line: string) => void, dryRun = false): Promise<ApplyResult> {
  const result: ApplyResult = { changed: [], unchanged: [] };
  const step: Step = async <T>(label: string, method: 'POST' | 'PUT' | 'PATCH', path: string, body: object): Promise<T | null> => {
    log(`${dryRun ? 'would ' : ''}${label}`);
    result.changed.push(label);
    if (dryRun) return null;
    try {
      const out = await api.send<T>(method, path, body);
      if (out && typeof out === 'object' && (out as Obj).pendingApproval === true) log(`  waits for a second approver (Admin → Approvals)`);
      return out;
    } catch (err) {
      throw new Error(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const keep: Keep = (label) => {
    log(`unchanged: ${label}`);
    result.unchanged.push(label);
  };
  let pending: { kind: string; targetId: string | null; payload: Obj }[] | null = null;
  const waiting: Waiting = async (kind, match) => {
    pending ??= await api.get<{ kind: string; targetId: string | null; payload: Obj }[]>('/approvals?status=PENDING');
    return pending.some((c) => c.kind === kind && match(c.payload ?? {}, c.targetId));
  };

  const groups = Object.entries(profile.settings ?? {});
  const stored = groups.length ? await api.get<Record<string, Obj>>('/settings') : {};
  const applySettings = async (entries: [string, Obj][]) => {
    for (const [group, value] of entries) {
      const keys = changedKeys(value, stored[group]);
      const asked = (p: Obj, target: string | null) => target === group && changedKeys(only(value, keys), p.value as Obj | undefined).length === 0;
      if (!keys.length) keep(`settings "${group}"`);
      else if (await waiting('SETTING', asked)) keep(`settings "${group}" (waiting for approval)`);
      else await step(`save settings "${group}"${listed(keys)}`, 'PUT', `/settings/${encodeURIComponent(group)}`, { value: only(value, keys) });
    }
  };
  await applySettings(groups.filter(([g]) => !LAST_SETTINGS.includes(g)));
  await applyVehicleTypes(profile.vehicleTypes ?? [], api, step, keep);
  if (profile.cities?.length) {
    const cities = await api.get<(Obj & { id: string; code: string })[]>('/cities');
    for (const c of profile.cities) await applyCity(c, cities, api, step, keep, waiting);
  }

  for (const r of profile.earningRules ?? []) {
    const label = `earning rule ${String(r.vehicleType)} ${String(r.kind)} from ${String(r.validFrom)}`;
    const existing = await api.get<{ kind: string; validFrom: string }[]>(`/earning-rules?vehicleType=${encodeURIComponent(String(r.vehicleType))}`);
    const asked = (x: Obj) => x.vehicleType === r.vehicleType && x.kind === r.kind && sameTime(x.validFrom, r.validFrom);
    if (existing.some((x) => x.kind === r.kind && sameTime(x.validFrom, r.validFrom))) keep(label);
    else if (await waiting('EARNING_RULE_ADD', asked)) keep(`${label} (waiting for approval)`);
    else await step(`add ${label}`, 'POST', '/earning-rules', r);
  }

  // Carriers are saved each time: their stored credentials are masked, so they cannot be compared.
  for (const c of profile.carriers ?? []) await step(`save carrier ${String(c.code)}`, 'PUT', `/carriers/${encodeURIComponent(String(c.code))}`, omit(c, ['code']));
  await applySettings(groups.filter(([g]) => LAST_SETTINGS.includes(g)));
  return result;
}

async function applyVehicleTypes(types: Obj[], api: ApiClient, step: Step, keep: Keep): Promise<void> {
  if (!types.length) return;
  const existing = await api.get<(Obj & { code: string })[]>('/vehicle-types');
  for (const t of types) {
    const code = String(t.code);
    const found = existing.find((x) => x.code === code);
    if (!found) {
      // A new type is always active; one listed as withdrawn is withdrawn right after.
      const { active, ...fields } = t;
      await step(`add vehicle type ${code}`, 'POST', '/vehicle-types', fields);
      if (active === false) await step(`withdraw vehicle type ${code}`, 'PATCH', `/vehicle-types/${encodeURIComponent(code)}`, { active: false });
      continue;
    }
    const keys = changedKeys(omit(t, ['code']), found);
    if (!keys.length) keep(`vehicle type ${code}`);
    else await step(`update vehicle type ${code}${listed(keys)}`, 'PATCH', `/vehicle-types/${encodeURIComponent(code)}`, only(t, keys));
  }
}

async function applyCity(c: Obj, cities: (Obj & { id: string; code: string })[], api: ApiClient, step: Step, keep: Keep, waiting: Waiting): Promise<void> {
  const code = String(c.code);
  const fields = omit(c, ['zones', 'fareRules']);
  const found = cities.find((x) => x.code === code);
  let cityId = found?.id;
  if (!found) cityId = (await step<{ id: string }>(`add city ${code}`, 'POST', '/cities', fields))?.id;
  else {
    const keys = changedKeys(omit(fields, ['code']), found);
    if (!keys.length) keep(`city ${code}`);
    else await step(`update city ${code}${listed(keys)}`, 'PATCH', `/cities/${found.id}`, only(fields, keys));
  }
  await applyZones(c, code, cityId, api, step, keep);
  await applyFareRules(c, code, cityId, api, step, keep, waiting);
}

async function applyZones(c: Obj, code: string, cityId: string | undefined, api: ApiClient, step: Step, keep: Keep): Promise<void> {
  const zones = (c.zones as Obj[] | undefined) ?? [];
  if (!zones.length) return;
  // A city that is not there yet (a dry run) has no zones.
  const existing = cityId ? await api.get<(Obj & { id: string; name: string })[]>(`/cities/${cityId}/zones`) : [];
  for (const z of zones) {
    // The API keeps the name trimmed; it is matched the same way.
    const name = String(z.name).trim();
    const found = existing.find((x) => x.name === name);
    if (!found) {
      await step(`add zone "${name}" to ${code}`, 'POST', `/cities/${cityId ?? 'new'}/zones`, { ...z, name });
      continue;
    }
    const keys = changedKeys(omit(z, ['name']), found);
    if (!keys.length) keep(`zone "${name}" of ${code}`);
    else await step(`update zone "${name}" of ${code}${listed(keys)}`, 'PATCH', `/zones/${found.id}`, only(z, keys));
  }
}

async function applyFareRules(c: Obj, code: string, cityId: string | undefined, api: ApiClient, step: Step, keep: Keep, waiting: Waiting): Promise<void> {
  for (const r of (c.fareRules as Obj[] | undefined) ?? []) {
    const label = `fare rule ${code} ${String(r.vehicleType)} ${String(r.serviceType)} from ${String(r.validFrom)}`;
    const query = `/fare-rules?cityId=${cityId}&vehicleType=${encodeURIComponent(String(r.vehicleType))}&serviceType=${encodeURIComponent(String(r.serviceType))}`;
    const existing = cityId ? await api.get<{ validFrom: string }[]>(query) : [];
    const asked = (x: Obj) => x.cityId === cityId && x.vehicleType === r.vehicleType && x.serviceType === r.serviceType && sameTime(x.validFrom, r.validFrom);
    if (existing.some((x) => sameTime(x.validFrom, r.validFrom))) keep(label);
    else if (cityId && (await waiting('FARE_RULE_ADD', asked))) keep(`${label} (waiting for approval)`);
    else await step(`add ${label}`, 'POST', '/fare-rules', { ...r, cityId: cityId ?? 'new' });
  }
}
