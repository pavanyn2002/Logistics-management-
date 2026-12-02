import { milestoneFor, servesPincode } from './service-area';

const blr = { city: 'Bengaluru', stateCode: '29', pincodePrefixes: [560, 5621], transitDays: 1 };

describe('service area by PIN code', () => {
  it('serves PIN codes that start with a configured prefix', () => {
    expect(servesPincode(blr, '560001')).toBe(true);
    expect(servesPincode(blr, '562123')).toBe(true);
  });

  it('does not serve other PIN codes', () => {
    expect(servesPincode(blr, '400001')).toBe(false);
    expect(servesPincode(blr, '562200')).toBe(false);
  });

  it('fails closed when the area is not set up', () => {
    expect(servesPincode({ ...blr, city: '' }, '560001')).toBe(false);
    expect(servesPincode({ ...blr, pincodePrefixes: [] }, '560001')).toBe(false);
  });

  it('rejects malformed PIN codes and prefixes', () => {
    for (const bad of ['56000', '5600011', '060001', '56000a', '']) expect(servesPincode(blr, bad)).toBe(false);
    expect(servesPincode({ ...blr, pincodePrefixes: [56.5, 0, -560, 5600011] }, '560001')).toBe(false);
  });
});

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
