import { ApprovalSettings, accessSummary, approvalsOn, bankChange, bankSummary, decisionProblem, needsApproval, touchesApproverAccess } from './approvals';
import { changedSettingFields } from './settings';

const on: ApprovalSettings = { bankDetails: true, rateCards: true, complianceRules: true, approverRoles: ['ADMIN', 'FINANCE'], settingKeys: ['gst'] };
const off: ApprovalSettings = { bankDetails: false, rateCards: false, complianceRules: false, approverRoles: ['ADMIN'], settingKeys: [] };

describe('approvals (L45)', () => {
  it('asks for a second person for each kind only when its setting says so', () => {
    expect(needsApproval(on, 'PARTY_BANK')).toBe(true);
    expect(needsApproval({ ...on, bankDetails: false }, 'PARTY_BANK')).toBe(false);
    for (const k of ['LANE_RATE_ADD', 'LANE_RATE_REMOVE', 'FARE_RULE_ADD', 'FARE_RULE_END', 'EARNING_RULE_ADD', 'EARNING_RULE_END'] as const) {
      expect(needsApproval(on, k)).toBe(true);
      expect(needsApproval({ ...on, rateCards: false }, k)).toBe(false);
    }
    expect(needsApproval(on, 'COMPLIANCE_RULE')).toBe(true);
    expect(needsApproval({ ...on, complianceRules: false }, 'COMPLIANCE_RULE')).toBe(false);
    expect(needsApproval(on, 'SETTING', 'gst')).toBe(true);
    expect(needsApproval(on, 'SETTING', 'cash')).toBe(false);
    expect(needsApproval(on, 'SETTING')).toBe(false);
  });

  it('guards the approvals settings themselves while any check is on, and not once all are off', () => {
    expect(needsApproval(on, 'SETTING', 'approvals')).toBe(true);
    expect(needsApproval({ ...off, settingKeys: ['tds'] }, 'SETTING', 'approvals')).toBe(true);
    expect(needsApproval({ ...off, rateCards: true }, 'SETTING', 'approvals')).toBe(true);
    expect(needsApproval({ ...off, complianceRules: true }, 'SETTING', 'approvals')).toBe(true);
    expect(needsApproval(off, 'SETTING', 'approvals')).toBe(false);
    expect(approvalsOn(off)).toBe(false);
  });

  it('guards changes to who can approve while any check is on (review: an admin acting alone through user accounts)', () => {
    expect(needsApproval(on, 'USER_ACCESS')).toBe(true);
    expect(needsApproval({ ...off, bankDetails: true }, 'USER_ACCESS')).toBe(true);
    expect(needsApproval(off, 'USER_ACCESS')).toBe(false);
  });

  it('tells which user edits change who can approve', () => {
    const roles = ['ADMIN', 'FINANCE'];
    const finance = { role: 'FINANCE', active: true };
    const ops = { role: 'OPS', active: true };
    expect(touchesApproverAccess(roles, null, { role: 'FINANCE' })).toBe(true);
    expect(touchesApproverAccess(roles, null, { role: 'OPS' })).toBe(false);
    expect(touchesApproverAccess(roles, ops, { role: 'ADMIN' })).toBe(true);
    expect(touchesApproverAccess(roles, finance, { role: 'OPS' })).toBe(true);
    expect(touchesApproverAccess(roles, finance, { role: 'FINANCE' })).toBe(false);
    expect(touchesApproverAccess(roles, ops, { role: 'COMPLIANCE' })).toBe(false);
    expect(touchesApproverAccess(roles, finance, { active: false })).toBe(true);
    expect(touchesApproverAccess(roles, { role: 'FINANCE', active: false }, { active: true })).toBe(true);
    expect(touchesApproverAccess(roles, finance, { active: true })).toBe(false);
    expect(touchesApproverAccess(roles, finance, { password: 'a-new-long-password' })).toBe(true);
    expect(touchesApproverAccess(roles, ops, { password: 'a-new-long-password', active: false })).toBe(false);
  });

  it('describes an access change without the password', () => {
    expect(accessSummary('Asha', null, { role: 'FINANCE', email: 'asha@example.in', password: 'secret-password-1' })).toBe('New user Asha (asha@example.in) with role FINANCE');
    const s = accessSummary('Asha', { role: 'FINANCE' }, { role: 'OPS', active: false, password: 'secret-password-1' });
    expect(s).toBe('Access of Asha: role FINANCE to OPS, deactivated, new password');
    expect(s).not.toContain('secret');
  });

  it('lets only another user with an approver role decide a pending request', () => {
    const pending = { status: 'PENDING', requestedById: 'maker' };
    expect(decisionProblem({ id: 'checker', role: 'FINANCE' }, pending, on.approverRoles)).toBeNull();
    expect(decisionProblem({ id: 'checker', role: 'OPS' }, pending, on.approverRoles)).toBe('NOT_AN_APPROVER');
    expect(decisionProblem({ id: 'maker', role: 'ADMIN' }, pending, on.approverRoles)).toBe('SELF_APPROVAL');
    expect(decisionProblem({ id: 'checker', role: 'ADMIN' }, { ...pending, status: 'APPROVED' }, on.approverRoles)).toBe('NOT_PENDING');
  });

  it('counts a bank edit as a change only for what differs; a new account number always counts', () => {
    const existing = { bankIfsc: 'HDFC0001234', upiId: 'ravi@okhdfc' };
    expect(bankChange(existing, {})).toEqual({});
    expect(bankChange(existing, { bankIfsc: 'HDFC0001234', upiId: 'ravi@okhdfc' })).toEqual({});
    expect(bankChange(existing, { bankIfsc: 'SBIN0000001' })).toEqual({ bankIfsc: 'SBIN0000001' });
    expect(bankChange(existing, { bankAccount: '123456789012', bankIfsc: 'HDFC0001234' })).toEqual({ bankAccount: '123456789012' });
    expect(bankChange({ bankIfsc: null, upiId: null }, { upiId: 'a@b' })).toEqual({ upiId: 'a@b' });
  });

  it('describes a bank change with the last four digits of the account only', () => {
    const s = bankSummary('Ravi Transport', { bankAccount: '123456789012', bankIfsc: 'SBIN0000001' });
    expect(s).toBe('Bank details of Ravi Transport: account ending 9012, IFSC SBIN0000001');
    expect(s).not.toContain('12345678');
  });
});

describe('settings changes waiting for approval (L45 review)', () => {
  it('keep only the fields that differ from the group as it stands, and fields it does not have', () => {
    const current = { forwardRateBps: 500, otherBps: 1200, modes: ['RCM', 'FCM'] };
    expect(changedSettingFields(current, { forwardRateBps: 500, otherBps: 1800, modes: ['RCM', 'FCM'] })).toEqual({ otherBps: 1800 });
    expect(changedSettingFields(current, { modes: ['RCM'] })).toEqual({ modes: ['RCM'] });
    expect(changedSettingFields(current, { ...current })).toEqual({});
    expect(changedSettingFields(current, { typo: 1 })).toEqual({ typo: 1 });
  });
});
