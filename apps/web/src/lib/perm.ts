import type { Role } from './types';

/**
 * What each role may do, copied from the @Roles decorators in apps/api. This only decides what to show;
 * the API is the authority and rejects anything not allowed.
 */
const RULES = {
  'party.create': ['ADMIN', 'OPS', 'SUPPLY'],
  'party.update': ['ADMIN', 'OPS', 'SUPPLY', 'FINANCE'],
  'party.status': ['ADMIN', 'SUPPLY', 'COMPLIANCE'],
  'party.consent.add': ['ADMIN', 'OPS', 'SUPPLY', 'COMPLIANCE'],
  'party.consent.withdraw': ['ADMIN', 'COMPLIANCE', 'SUPPLY'],
  'party.privacy': ['ADMIN', 'COMPLIANCE'],
  'vehicle.create': ['ADMIN', 'OPS', 'SUPPLY'],
  'vehicle.status': ['ADMIN', 'SUPPLY', 'COMPLIANCE'],
  'document.create': ['ADMIN', 'OPS', 'SUPPLY', 'COMPLIANCE'],
  'document.verify': ['ADMIN', 'SUPPLY', 'COMPLIANCE'],
  'laneRate.create': ['ADMIN', 'OPS', 'FINANCE'],
  'laneRate.delete': ['ADMIN', 'FINANCE'],
  'order.create': ['ADMIN', 'OPS'],
  'order.cancel': ['ADMIN', 'OPS'],
  'order.assign': ['ADMIN', 'OPS', 'COMPLIANCE'],
  'order.override': ['ADMIN', 'COMPLIANCE'],
  'offer.create': ['ADMIN', 'OPS'],
  'offer.confirm': ['ADMIN', 'OPS', 'COMPLIANCE'],
  'offer.withdraw': ['ADMIN', 'OPS'],
  'trip.transition': ['ADMIN', 'OPS'],
  'trip.eway': ['ADMIN', 'OPS'],
  'trip.pod.verify': ['ADMIN', 'OPS'],
  'trip.money.edit': ['ADMIN', 'OPS', 'FINANCE'],
  'trip.pnl': ['ADMIN', 'OPS', 'FINANCE'],
  'settlement.prepare': ['ADMIN', 'OPS', 'FINANCE'],
  'settlement.approve': ['ADMIN', 'FINANCE'],
  'invoice.manage': ['ADMIN', 'FINANCE'],
  'invoice.list': ['ADMIN', 'OPS', 'FINANCE'],
  'ledger.view': ['ADMIN', 'FINANCE'],
  'alert.scan': ['ADMIN', 'OPS', 'COMPLIANCE'],
  'compliance.edit': ['ADMIN', 'COMPLIANCE'],
  'compliance.overrides': ['ADMIN', 'COMPLIANCE'],
  'audit.view': ['ADMIN', 'COMPLIANCE'],
  'users.manage': ['ADMIN'],
  'settings.edit': ['ADMIN'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof RULES;

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && (RULES[permission] as readonly Role[]).includes(role);
}
