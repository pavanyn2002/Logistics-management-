import type { DocStatus, DocType, RecordStatus, RuleSeverity } from '@prisma/client';
import { localDate } from './slots';

export interface DocLite {
  type: DocType;
  status: DocStatus;
  expiresOn: Date | null;
  meta?: unknown;
}

export interface ComplianceContext {
  vehicle: { gvwKg: number; payloadKg: number; fastagActive: boolean; hasGps: boolean; status: RecordStatus };
  driver: { status: RecordStatus };
  vehicleDocs: DocLite[];
  driverDocs: DocLite[];
  order: { weightKg: number; isHazmat: boolean; isOdc: boolean; pickupState: string; dropState: string };
  /** Documents must stay valid until this moment. */
  tripEnd: Date;
}

export interface RuleLite {
  code: string;
  check: string;
  params: unknown;
  severity: RuleSeverity;
  active: boolean;
}

export interface CheckResult {
  ruleCode: string;
  passed: boolean;
  severity: RuleSeverity;
  message: string;
}

type Params = Record<string, unknown>;
type CheckFn = (ctx: ComplianceContext, params: Params) => { passed: boolean; message: string };

// The India day: a trip ending at 02:00 India time ends on that day, not the UTC day before.
const fmt = (d: Date) => localDate(d);
const metaOf = (d: DocLite | undefined): Record<string, unknown> => (d?.meta && typeof d.meta === 'object' ? (d.meta as Record<string, unknown>) : {});

/** Best usable document of a type: verified first, then the one that expires last. */
function pickDoc(docs: DocLite[], type: string): DocLite | undefined {
  return docs
    .filter((d) => d.type === type && d.status !== 'REJECTED')
    .sort((a, b) => {
      if ((a.status === 'VERIFIED') !== (b.status === 'VERIFIED')) return a.status === 'VERIFIED' ? -1 : 1;
      return (b.expiresOn?.getTime() ?? Infinity) - (a.expiresOn?.getTime() ?? Infinity);
    })[0];
}

const HEAVY_CLASSES = ['TRANS', 'HMV', 'HGMV', 'HTV', 'HPMV'];
const LIGHT_CLASSES = ['LMV', 'LMV-NT', 'LMV-TR', 'LMV-T', ...HEAVY_CLASSES];

export const CHECKS: Record<string, CheckFn> = {
  /** params: { subject: 'VEHICLE' | 'DRIVER', docType, requireVerified?: boolean, exemptBelowGvwKg?: number } */
  DOC_VALID: (ctx, p) => {
    const docType = String(p.docType);
    const exempt = Number(p.exemptBelowGvwKg ?? 0);
    if (exempt && ctx.vehicle.gvwKg < exempt) return { passed: true, message: `${docType} not required below ${exempt} kg` };
    const docs = p.subject === 'DRIVER' ? ctx.driverDocs : ctx.vehicleDocs;
    const doc = pickDoc(docs, docType);
    if (!doc) return { passed: false, message: `${docType} is missing` };
    if (p.requireVerified !== false && doc.status !== 'VERIFIED') return { passed: false, message: `${docType} is not verified` };
    if (doc.expiresOn && doc.expiresOn.getTime() < ctx.tripEnd.getTime()) {
      return { passed: false, message: `${docType} expires on ${fmt(doc.expiresOn)}, before the trip ends on ${fmt(ctx.tripEnd)}` };
    }
    return { passed: true, message: `${docType} valid` };
  },

  /** params: { lightMaxGvwKg?: number } — a light licence covers transport vehicles up to this weight. */
  LICENCE_CLASS: (ctx, p) => {
    const dl = pickDoc(ctx.driverDocs, 'DRIVING_LICENCE');
    const classes = (Array.isArray(metaOf(dl).classes) ? (metaOf(dl).classes as unknown[]) : []).map((c) => String(c).toUpperCase());
    if (!dl || classes.length === 0) return { passed: false, message: 'Driving licence classes are not recorded' };
    const lightMax = Number(p.lightMaxGvwKg ?? 7500);
    const needed = ctx.vehicle.gvwKg <= lightMax ? LIGHT_CLASSES : HEAVY_CLASSES;
    const ok = classes.some((c) => needed.includes(c));
    return ok
      ? { passed: true, message: 'Licence class covers this vehicle' }
      : { passed: false, message: `Licence classes [${classes.join(', ')}] do not cover a ${ctx.vehicle.gvwKg} kg vehicle` };
  },

  HAZMAT_ENDORSEMENT: (ctx) => {
    if (!ctx.order.isHazmat) return { passed: true, message: 'Not hazardous cargo' };
    const dl = pickDoc(ctx.driverDocs, 'DRIVING_LICENCE');
    return metaOf(dl).hazmatEndorsement === true
      ? { passed: true, message: 'Driver holds hazardous-goods endorsement' }
      : { passed: false, message: 'Hazardous cargo needs a driver with a hazardous-goods endorsement' };
  },

  NO_OVERLOAD: (ctx) =>
    ctx.order.weightKg <= ctx.vehicle.payloadKg
      ? { passed: true, message: 'Load within vehicle payload' }
      : { passed: false, message: `Load ${ctx.order.weightKg} kg exceeds vehicle payload ${ctx.vehicle.payloadKg} kg` },

  FASTAG_ACTIVE: (ctx) =>
    ctx.vehicle.fastagActive ? { passed: true, message: 'FASTag active' } : { passed: false, message: 'FASTag is not active' },

  GPS_PRESENT: (ctx) =>
    ctx.vehicle.hasGps ? { passed: true, message: 'Tracking device fitted' } : { passed: false, message: 'No tracking device on the vehicle' },

  SUBJECTS_ACTIVE: (ctx) => {
    if (ctx.vehicle.status !== 'ACTIVE') return { passed: false, message: `Vehicle is ${ctx.vehicle.status}` };
    if (ctx.driver.status !== 'ACTIVE') return { passed: false, message: `Driver is ${ctx.driver.status}` };
    return { passed: true, message: 'Vehicle and driver are active' };
  },

  /** params: { exemptBelowGvwKg?: number }. Checks origin and destination states only; states in between need a route. */
  PERMIT_COVERS_STATES: (ctx, p) => {
    const exempt = Number(p.exemptBelowGvwKg ?? 0);
    if (exempt && ctx.vehicle.gvwKg < exempt) return { passed: true, message: 'Permit not required for this vehicle weight' };
    const permit = pickDoc(ctx.vehicleDocs, 'PERMIT');
    if (!permit) return { passed: false, message: 'PERMIT is missing' };
    const m = metaOf(permit);
    if (m.national === true) return { passed: true, message: 'National permit' };
    const states = (Array.isArray(m.states) ? m.states : []).map(String);
    const missing = [ctx.order.pickupState, ctx.order.dropState].filter((s) => !states.includes(s));
    return missing.length === 0
      ? { passed: true, message: 'Permit covers origin and destination states' }
      : { passed: false, message: `Permit does not cover state(s): ${[...new Set(missing)].join(', ')}` };
  },
};

export function evaluateRules(rules: RuleLite[], ctx: ComplianceContext): CheckResult[] {
  return rules
    .filter((r) => r.active)
    .map((rule) => {
      const fn = CHECKS[rule.check];
      if (!fn) {
        // An unknown check must never silently pass.
        return { ruleCode: rule.code, passed: false, severity: rule.severity, message: `Unknown check "${rule.check}"` };
      }
      const params = rule.params && typeof rule.params === 'object' ? (rule.params as Params) : {};
      const { passed, message } = fn(ctx, params);
      return { ruleCode: rule.code, passed, severity: rule.severity, message };
    });
}

export const gatePasses = (results: CheckResult[]): boolean => !results.some((r) => !r.passed && r.severity === 'BLOCK');

export const DEFAULT_RULES: Array<{ code: string; description: string; check: string; params: object; severity: RuleSeverity }> = [
  { code: 'ACTIVE', description: 'Vehicle and driver are active on the platform', check: 'SUBJECTS_ACTIVE', params: {}, severity: 'BLOCK' },
  { code: 'RC', description: 'Registration certificate present and verified', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'RC' }, severity: 'BLOCK' },
  { code: 'FITNESS', description: 'Fitness certificate valid for the whole trip', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'FITNESS' }, severity: 'BLOCK' },
  { code: 'INSURANCE', description: 'Insurance valid for the whole trip', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'INSURANCE' }, severity: 'BLOCK' },
  { code: 'PUC', description: 'Pollution certificate valid for the whole trip', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'PUC' }, severity: 'BLOCK' },
  { code: 'ROAD_TAX', description: 'Road tax current', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'ROAD_TAX', requireVerified: false }, severity: 'WARN' },
  { code: 'PERMIT', description: 'Permit valid for the whole trip', check: 'DOC_VALID', params: { subject: 'VEHICLE', docType: 'PERMIT', exemptBelowGvwKg: 3000 }, severity: 'BLOCK' },
  { code: 'PERMIT_STATES', description: 'Permit covers origin and destination states', check: 'PERMIT_COVERS_STATES', params: { exemptBelowGvwKg: 3000 }, severity: 'BLOCK' },
  { code: 'DL', description: 'Driving licence valid for the whole trip', check: 'DOC_VALID', params: { subject: 'DRIVER', docType: 'DRIVING_LICENCE' }, severity: 'BLOCK' },
  { code: 'DL_CLASS', description: 'Licence class matches vehicle weight', check: 'LICENCE_CLASS', params: { lightMaxGvwKg: 7500 }, severity: 'BLOCK' },
  { code: 'HAZMAT', description: 'Hazardous cargo needs an endorsed driver', check: 'HAZMAT_ENDORSEMENT', params: {}, severity: 'BLOCK' },
  { code: 'OVERLOAD', description: 'Load within vehicle payload', check: 'NO_OVERLOAD', params: {}, severity: 'BLOCK' },
  { code: 'FASTAG', description: 'FASTag active', check: 'FASTAG_ACTIVE', params: {}, severity: 'BLOCK' },
  { code: 'GPS', description: 'Tracking device fitted', check: 'GPS_PRESENT', params: {}, severity: 'WARN' },
];
