import { describe, expect, it } from 'vitest';
import { canDecide, pendingNote } from './approvals';

describe('approvals (L45)', () => {
  it('tells the person who saved a change that it waits, and says nothing for one applied', () => {
    expect(pendingNote({ pendingApproval: true, changeRequest: { id: 'x' } })).toMatch(/Sent for approval/);
    expect(pendingNote({ id: 'p', name: 'Ravi', pendingChange: { id: 'c' } })).toMatch(/bank details apply once/);
    expect(pendingNote({ id: 'p', name: 'Ravi', pendingChange: null })).toBeNull();
    expect(pendingNote({ id: 'r', ratePaise: 100 })).toBeNull();
    expect(pendingNote(undefined)).toBeNull();
  });

  it('lets only another user with an approver role decide a pending change', () => {
    const c = { status: 'PENDING' as const, requestedBy: { id: 'maker', name: 'M', role: 'OPS' } };
    expect(canDecide({ id: 'checker', role: 'FINANCE' }, c, ['ADMIN', 'FINANCE'])).toBe(true);
    expect(canDecide({ id: 'maker', role: 'ADMIN' }, c, ['ADMIN', 'FINANCE'])).toBe(false);
    expect(canDecide({ id: 'checker', role: 'OPS' }, c, ['ADMIN', 'FINANCE'])).toBe(false);
    expect(canDecide({ id: 'checker', role: 'ADMIN' }, { ...c, status: 'APPROVED' }, ['ADMIN'])).toBe(false);
  });
});
