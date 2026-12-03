import { milestoneFor } from './service-area';

describe('platform milestones', () => {
  it('maps trip statuses to carrier-neutral milestones', () => {
    expect(milestoneFor('LOADED')).toBe('picked_up');
    expect(milestoneFor('IN_TRANSIT')).toBe('in_transit');
    expect(milestoneFor('POD_VERIFIED')).toBe('delivered');
    expect(milestoneFor('CANCELLED')).toBe('cancelled');
  });

  it('names a failed delivery and never calls a returned trip delivered (L21)', () => {
    expect(milestoneFor('HELD')).toBe('held');
    expect(milestoneFor('RETURNING')).toBe('returning');
    expect(milestoneFor('RETURNED', true)).toBe('returned');
    expect(milestoneFor('POD_SUBMITTED', true)).toBe('info');
    expect(milestoneFor('POD_VERIFIED', true)).toBe('info');
    expect(milestoneFor('POD_VERIFIED', false)).toBe('delivered');
  });

  it('treats statuses a platform does not need as info', () => {
    expect(milestoneFor('SETTLED')).toBe('info');
    expect(milestoneFor(null)).toBe('info');
  });
});
