/** Maker-checker (task L45): changes to bank details, rate cards, compliance rules, named settings and who can approve that wait for a second person. */

export type ChangeKind = 'PARTY_BANK' | 'LANE_RATE_ADD' | 'LANE_RATE_REMOVE' | 'FARE_RULE_ADD' | 'FARE_RULE_END' | 'EARNING_RULE_ADD' | 'EARNING_RULE_END' | 'SETTING' | 'COMPLIANCE_RULE' | 'USER_ACCESS';
export type ChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';

export interface ChangeRequest {
  id: string;
  kind: ChangeKind;
  status: ChangeStatus;
  targetId: string | null;
  summary: string;
  createdAt: string;
  decidedAt: string | null;
  note: string | null;
  resultId: string | null;
  requestedBy: { id: string; name: string; role: string };
  decidedBy: { id: string; name: string; role: string } | null;
}

export const KIND_TEXT: Record<ChangeKind, string> = {
  PARTY_BANK: 'Bank details',
  LANE_RATE_ADD: 'New lane rate',
  LANE_RATE_REMOVE: 'Lane rate removed',
  FARE_RULE_ADD: 'New fare rule',
  FARE_RULE_END: 'Fare rule ended',
  EARNING_RULE_ADD: 'New earning rule',
  EARNING_RULE_END: 'Earning rule ended',
  SETTING: 'Settings',
  COMPLIANCE_RULE: 'Compliance rule',
  USER_ACCESS: 'Who can approve',
};

/**
 * What to tell the person who saved a change that waits for approval, or null when it was applied: the API answers
 * `{pendingApproval: true}` for a rate, rule or setting, and a party with `pendingChange` for bank details.
 */
export function pendingNote(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  if ((data as { pendingApproval?: unknown }).pendingApproval === true) return 'Sent for approval: it applies once another person approves it (Admin → Approvals)';
  if ((data as { pendingChange?: unknown }).pendingChange) return 'Saved. The bank details apply once another person approves them (Admin → Approvals)';
  return null;
}

/** Whether `user` may approve or reject: an approver role, and not the person who asked. */
export const canDecide = (user: { id: string; role: string }, c: Pick<ChangeRequest, 'status' | 'requestedBy'>, approverRoles: readonly string[]): boolean =>
  c.status === 'PENDING' && approverRoles.includes(user.role) && c.requestedBy.id !== user.id;
