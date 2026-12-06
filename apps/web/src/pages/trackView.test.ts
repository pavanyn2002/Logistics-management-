import { describe, expect, it } from 'vitest';
import { headlineStatus, nearness, noteReady, receiverCanMessage, slotLabel, trackSteps } from './trackView';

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

/** The receiver's day on the tracking page (task L36). */
describe('the receiver on the tracking page', () => {
  it('says they are next or how many deliveries are before theirs, only while the goods are on the way', () => {
    expect(nearness({ status: 'IN_TRANSIT', dropsBefore: 0 })).toEqual({ key: 'trNextUp' });
    expect(nearness({ status: 'LOADED', dropsBefore: 3 })).toEqual({ key: 'trAhead', n: 3 });
    expect(nearness({ status: 'AT_DROP', dropsBefore: 0 })).toBeNull();
    expect(nearness({ status: 'IN_TRANSIT', dropsBefore: null })).toBeNull();
    // A reverse pickup is near while the driver comes to collect it, not after (L43).
    expect(nearness({ status: 'ASSIGNED', dropsBefore: 0, reversePickup: true })).toEqual({ key: 'trNextUp' });
    expect(nearness({ status: 'ASSIGNED', dropsBefore: 2, reversePickup: true })).toEqual({ key: 'trAhead', n: 2 });
    expect(nearness({ status: 'IN_TRANSIT', dropsBefore: 0, reversePickup: true })).toBeNull();
    expect(nearness({ status: 'ASSIGNED', dropsBefore: 0 })).toBeNull();
  });

  it('names a slot by its day in India time and its hours', () => {
    expect(slotLabel({ date: '2026-12-08', from: '10:00', to: '12:00' }, 'en')).toBe('Tue, 8 Dec, 10:00–12:00');
  });

  it('sends a note of 2 to 300 characters', () => {
    expect(noteReady(' x ')).toBe(false);
    expect(noteReady('By the gate')).toBe(true);
    expect(noteReady('x'.repeat(301))).toBe(false);
  });
});
