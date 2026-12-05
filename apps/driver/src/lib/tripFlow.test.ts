import { arrivalBody, arrivalProblem, canAddPassThrough, canReportFailedDelivery, FAIL_REASONS, failNeedsNote, failNeedsWait, failReasonKey, isLive, needsPickupCode, nextStep, statusReached, waitMinutesLeft } from './tripFlow';

describe('trip steps', () => {
  it('walks a delivery from assignment to proof of delivery', () => {
    expect(nextStep('ASSIGNED')).toMatchObject({ kind: 'ARRIVE', to: 'AT_PICKUP', offline: false });
    expect(nextStep('AT_PICKUP')).toMatchObject({ kind: 'LOAD', to: 'LOADED', offline: true });
    expect(nextStep('LOADED')).toMatchObject({ kind: 'MOVE', to: 'IN_TRANSIT' });
    expect(nextStep('IN_TRANSIT')).toMatchObject({ kind: 'ARRIVE', to: 'AT_DROP' });
    expect(nextStep('AT_DROP')).toMatchObject({ kind: 'MOVE', to: 'UNLOADED' });
    expect(nextStep('UNLOADED')).toMatchObject({ kind: 'POD', to: null });
  });

  it('brings goods back to the sender', () => {
    expect(nextStep('RETURNING')).toMatchObject({ kind: 'ARRIVE', to: 'RETURNED' });
    expect(nextStep('RETURNED')).toMatchObject({ kind: 'POD' });
  });

  it('leaves held, finished and cancelled trips to the office', () => {
    for (const s of ['HELD', 'POD_SUBMITTED', 'POD_VERIFIED', 'SETTLED', 'CLOSED', 'CANCELLED'] as const) expect(nextStep(s)).toBeNull();
    expect(isLive('HELD')).toBe(true);
    expect(isLive('CANCELLED')).toBe(false);
    expect(isLive('POD_SUBMITTED')).toBe(false);
  });

  it('asks for the pickup code only when the trip needs it', () => {
    expect(needsPickupCode('AT_PICKUP', { required: true }, '')).toBe(true);
    expect(needsPickupCode('AT_PICKUP', { required: true }, '12a4')).toBe(true);
    expect(needsPickupCode('AT_PICKUP', { required: true }, '1234')).toBe(false);
    expect(needsPickupCode('AT_PICKUP', { required: false }, '')).toBe(false);
    expect(needsPickupCode('LOADED', { required: true }, '')).toBe(false);
  });

  it('offers the side actions at the right time', () => {
    expect(canReportFailedDelivery('AT_DROP')).toBe(true);
    expect(canReportFailedDelivery('IN_TRANSIT')).toBe(false);
    expect(canAddPassThrough('IN_TRANSIT')).toBe(true);
    expect(canAddPassThrough('ASSIGNED')).toBe(false);
    expect(canAddPassThrough('POD_SUBMITTED')).toBe(false);
  });

  it('sends an arrival with the fix and when it was taken', () => {
    const at = Date.parse('2026-12-04T10:00:00Z');
    expect(arrivalBody('AT_PICKUP', { lat: 12.9, lng: 77.6, at })).toEqual({ to: 'AT_PICKUP', lat: 12.9, lng: 77.6, positionAt: '2026-12-04T10:00:00.000Z' });
    expect(arrivalBody('AT_DROP', { lat: 1, lng: 2, at, mocked: true }).mock).toBe(true);
    expect(arrivalProblem('TOO_FAR_FROM_SITE')).toBe('error.tooFar');
    expect(arrivalProblem('POSITION_STALE')).toBe('error.stale');
    expect(arrivalProblem('MOCK_LOCATION')).toBe('error.mock');
    expect(arrivalProblem('CAMERA_DENIED')).toBe('error.camera');
    expect(arrivalProblem('NO_FIX')).toBe('error.noFix');
    expect(arrivalProblem('QUEUE_FULL')).toBe('error.queueFull');
    expect(arrivalProblem('SOMETHING_ELSE')).toBeNull();
  });

  it('knows when a trip has already been through a step', () => {
    expect(statusReached('LOADED', 'LOADED')).toBe(true);
    expect(statusReached('IN_TRANSIT', 'LOADED')).toBe(true);
    expect(statusReached('POD_SUBMITTED', 'UNLOADED')).toBe(true);
    expect(statusReached('AT_PICKUP', 'LOADED')).toBe(false);
    expect(statusReached('HELD', 'AT_DROP')).toBe(true);
    expect(statusReached('HELD', 'UNLOADED')).toBe(false);
    expect(statusReached('RETURNING', 'IN_TRANSIT')).toBe(true);
    expect(statusReached('CANCELLED', 'LOADED')).toBe(false);
  });

  it('asks the waiting time only for nobody there or a shut place, and a note for something else', () => {
    expect(FAIL_REASONS).toHaveLength(6);
    expect(FAIL_REASONS.filter(failNeedsWait)).toEqual(['RECEIVER_ABSENT', 'PREMISES_CLOSED']);
    expect(failNeedsNote('OTHER', '  ')).toBe(true);
    expect(failNeedsNote('OTHER', 'Gate locked by society')).toBe(false);
    expect(failNeedsNote('REFUSED', '')).toBe(true);
    expect(failNeedsNote('WRONG_ADDRESS', 'x')).toBe(true);
    expect(failNeedsNote('REFUSED', 'Said the order was cancelled')).toBe(false);
    expect(failNeedsNote('RECEIVER_ABSENT', '')).toBe(false);
  });

  it('names failure reasons and reads the minutes still to wait', () => {
    expect(failReasonKey('WRONG_ADDRESS')).toBe('fail.WRONG_ADDRESS');
    expect(failReasonKey('SOMETHING_NEW')).toBeNull();
    expect(failReasonKey(null)).toBeNull();
    expect(waitMinutesLeft({ minutesLeft: 4 })).toBe(4);
    expect(waitMinutesLeft({ minutesLeft: 2.2 })).toBe(3);
    expect(waitMinutesLeft({ minutesLeft: 'x' })).toBeNull();
    expect(waitMinutesLeft(undefined)).toBeNull();
  });
});
