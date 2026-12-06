/**
 * Maker-checker for changes that move money or loosen a legal check (task L45): bank details where payouts go, the
 * rates customers are charged and drivers earn, the dispatch compliance rules, the settings an admin names (tax
 * rates by default), and who can approve (an approver's account: made, its role, access or password). A change made by one user waits until another user holding an approver role approves it. Pure
 * rules; ApprovalsService applies them.
 */

export type ChangeKindCode =
  | 'PARTY_BANK'
  | 'LANE_RATE_ADD'
  | 'LANE_RATE_REMOVE'
  | 'FARE_RULE_ADD'
  | 'FARE_RULE_END'
  | 'EARNING_RULE_ADD'
  | 'EARNING_RULE_END'
  | 'SETTING'
  | 'COMPLIANCE_RULE'
  | 'USER_ACCESS';

export interface ApprovalSettings {
  bankDetails: boolean;
  rateCards: boolean;
  complianceRules: boolean;
  approverRoles: string[];
  settingKeys: string[];
}

/** Roles that may approve: staff roles only (a driver, supplier or customer never approves). */
export const APPROVER_ROLE_CHOICES = ['ADMIN', 'FINANCE', 'OPS', 'COMPLIANCE', 'SUPPLY'] as const;

const RATE_KINDS: readonly ChangeKindCode[] = ['LANE_RATE_ADD', 'LANE_RATE_REMOVE', 'FARE_RULE_ADD', 'FARE_RULE_END', 'EARNING_RULE_ADD', 'EARNING_RULE_END'];

/** Whether the approvals settings guard anything at all. */
export const approvalsOn = (a: ApprovalSettings): boolean => a.bankDetails || a.rateCards || a.complianceRules || a.settingKeys.length > 0;

/**
 * Whether a change of this kind needs a second person. A settings group needs one when it is named in `settingKeys`;
 * the approvals group itself always does while any approval is on, so one admin cannot switch the checks off alone.
 */
export function needsApproval(a: ApprovalSettings, kind: ChangeKindCode, settingKey?: string): boolean {
  if (kind === 'PARTY_BANK') return a.bankDetails;
  if (RATE_KINDS.includes(kind)) return a.rateCards;
  if (kind === 'COMPLIANCE_RULE') return a.complianceRules;
  if (kind === 'SETTING') return settingKey === 'approvals' ? approvalsOn(a) : !!settingKey && a.settingKeys.includes(settingKey);
  // Who can approve is guarded like the approvals settings: else one admin makes a second approver, resets one's
  // password, or deactivates the others, and approves their own change.
  if (kind === 'USER_ACCESS') return approvalsOn(a);
  return false;
}

export interface AccessEdit {
  role?: string;
  active?: boolean;
  password?: string;
}

/**
 * Whether a user edit changes who can approve: a new user with an approver role, a role into or out of one, or an
 * approver deactivated, reactivated or given a new password. `before` is null for a new user.
 */
export function touchesApproverAccess(approverRoles: readonly string[], before: { role: string; active: boolean } | null, edit: AccessEdit): boolean {
  const approver = (role?: string) => !!role && approverRoles.includes(role);
  if (!before) return approver(edit.role);
  if (edit.role !== undefined && edit.role !== before.role && (approver(before.role) || approver(edit.role))) return true;
  if (!approver(before.role)) return false;
  return (edit.active !== undefined && edit.active !== before.active) || !!edit.password;
}

/** The line staff read for a change to a user's access; never the password. */
export function accessSummary(name: string, before: { role: string } | null, edit: AccessEdit & { email?: string }): string {
  if (!before) return `New user ${name}${edit.email ? ` (${edit.email})` : ''} with role ${edit.role}`;
  const parts = [
    edit.role !== undefined && edit.role !== before.role ? `role ${before.role} to ${edit.role}` : null,
    edit.active === false ? 'deactivated' : edit.active === true ? 'reactivated' : null,
    edit.password ? 'new password' : null,
  ].filter(Boolean);
  return `Access of ${name}: ${parts.join(', ') || 'no change'}`;
}

export type DecisionProblem = 'NOT_AN_APPROVER' | 'SELF_APPROVAL' | 'NOT_PENDING';

/** Why `user` cannot approve or reject the request, or null. The person who asked never decides their own change. */
export function decisionProblem(
  user: { id: string; role: string },
  request: { status: string; requestedById: string },
  approverRoles: readonly string[],
): DecisionProblem | null {
  if (!approverRoles.includes(user.role)) return 'NOT_AN_APPROVER';
  if (request.requestedById === user.id) return 'SELF_APPROVAL';
  if (request.status !== 'PENDING') return 'NOT_PENDING';
  return null;
}

export interface BankFields {
  bankAccount?: string;
  bankIfsc?: string;
  upiId?: string;
}

/**
 * The bank fields of a party edit that change something: a new account number always does (only its last four
 * digits are kept in clear, so it cannot be compared), an IFSC or UPI id when it differs. Empty when nothing changes.
 */
export function bankChange(existing: { bankIfsc: string | null; upiId: string | null }, dto: BankFields): BankFields {
  const out: BankFields = {};
  if (dto.bankAccount) out.bankAccount = dto.bankAccount;
  if (dto.bankIfsc !== undefined && dto.bankIfsc !== existing.bankIfsc) out.bankIfsc = dto.bankIfsc;
  if (dto.upiId !== undefined && dto.upiId !== existing.upiId) out.upiId = dto.upiId;
  return out;
}

/** A line staff read in the approvals list for a bank change; the account number shows its last four digits only. */
export function bankSummary(partyName: string, c: BankFields): string {
  const parts = [
    c.bankAccount ? `account ending ${c.bankAccount.slice(-4)}` : null,
    c.bankIfsc !== undefined ? `IFSC ${c.bankIfsc || '(none)'}` : null,
    c.upiId !== undefined ? `UPI ${c.upiId || '(none)'}` : null,
  ].filter(Boolean);
  return `Bank details of ${partyName}: ${parts.join(', ')}`;
}
