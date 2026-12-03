import { milestoneFor } from './service-area';

describe('platform milestones', () => {
  it('maps trip statuses to carrier-neutral milestones', () => {
    expect(milestoneFor('LOADED')).toBe('picked_up');
    expect(milestoneFor('IN_TRANSIT')).toBe('in_transit');
    expect(milestoneFor('POD_VERIFIED')).toBe('delivered');
    expect(milestoneFor('CANCELLED')).toBe('cancelled');
  });

  it('treats statuses a platform does not need as info', () => {
    expect(milestoneFor('SETTLED')).toBe('info');
    expect(milestoneFor(null)).toBe('info');
  });
});
