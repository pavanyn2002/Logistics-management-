import { describe, expect, it } from 'vitest';
import { headlineStatus, receiverCanMessage, trackSteps } from './trackView';

/** The tracking page after a failed delivery (task L21). */
describe('tracking page view', () => {
  it('never shows a returned trip as delivered', () => {
    for (const status of ['RETURNED', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED'] as const) {
      expect(headlineStatus({ status, returned: true })).toBe('RETURNED');
    }
    expect(headlineStatus({ status: 'RETURNING', returned: true })).toBe('RETURNING');
    expect(headlineStatus({ status: 'POD_VERIFIED', returned: false })).toBe('POD_VERIFIED');
    expect(headlineStatus({ status: 'POD_VERIFIED' })).toBe('POD_VERIFIED');
  });

  it('drops the unloading and delivery steps for a return', () => {
    expect(trackSteps(false)).toEqual(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'UNLOADED', 'POD_VERIFIED']);
    expect(trackSteps(true)).toEqual(['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP']);
  });

  it('lets the receiver message the driver only while the goods are on the way or held', () => {
    expect(['ASSIGNED', 'AT_PICKUP', 'UNLOADED', 'RETURNING', 'CANCELLED'].some((s) => receiverCanMessage(s as never))).toBe(false);
    expect(['LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD'].every((s) => receiverCanMessage(s as never))).toBe(true);
  });
});
