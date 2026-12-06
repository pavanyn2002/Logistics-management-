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
  // L11: fares.ts, cities.ts, platform.ts, dispatch.ts, gig.ts
  'fareRule.manage': ['ADMIN', 'FINANCE'],
  'earningRule.list': ['ADMIN', 'FINANCE', 'OPS'],
  'city.manage': ['ADMIN'],
  'hub.manage': ['ADMIN', 'OPS'],
  'slot.move': ['ADMIN', 'OPS'],
  'route.manage': ['ADMIN', 'OPS'],
  // L32: fleet.ts
  'fleet.manage': ['ADMIN', 'OPS', 'SUPPLY'],
  'cost.manage': ['ADMIN', 'OPS', 'FINANCE'],
  'store.manage': ['ADMIN'],
  'apiClient.manage': ['ADMIN'],
  'dispatch.view': ['ADMIN', 'OPS'],
  'deactivation.list': ['ADMIN', 'COMPLIANCE', 'OPS'],
  'deactivation.manage': ['ADMIN', 'COMPLIANCE'],
  'driverTerms.list': ['ADMIN', 'COMPLIANCE'],
  'driverTerms.publish': ['ADMIN'],
  'gig.report': ['ADMIN', 'FINANCE', 'COMPLIANCE'],
  // L11: helpdesk.ts (staff desk and claims)
  'ticket.list': ['ADMIN', 'OPS', 'FINANCE'],
  // L11: vehicle-types.ts, carriers.ts, drop-change.ts, booking-rules.ts
  'vehicleType.manage': ['ADMIN'],
  'carrier.list': ['ADMIN', 'OPS'],
  'carrier.manage': ['ADMIN'],
  'carrier.book': ['ADMIN', 'OPS'],
  'dropChange.manage': ['ADMIN', 'OPS'],
  'bookingAccount.view': ['ADMIN', 'OPS', 'FINANCE'],
  // L16: payments.ts
  'maps.manage': ['ADMIN'],
  // L26: demo.ts
  'demo.manage': ['ADMIN'],
  'trips.live': ['ADMIN', 'OPS'],
  'paymentGateway.list': ['ADMIN', 'FINANCE'],
  'paymentGateway.manage': ['ADMIN'],
  'payment.list': ['ADMIN', 'FINANCE', 'OPS'],
  'payment.refund': ['ADMIN', 'FINANCE'],
  'payment.reconcile': ['ADMIN', 'FINANCE'],
  // L35: cod.ts
  'cod.cashUp': ['ADMIN', 'OPS', 'FINANCE'],
  'cod.remit': ['ADMIN', 'FINANCE'],
  // L37: delivery-reports.ts
  'report.deliveries': ['ADMIN', 'OPS', 'FINANCE'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof RULES;

export function can(role: Role | null | undefined, permission: Permission): boolean {
  return !!role && (RULES[permission] as readonly Role[]).includes(role);
}
