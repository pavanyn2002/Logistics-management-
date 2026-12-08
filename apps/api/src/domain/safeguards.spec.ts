import { LANGUAGES } from './languages';
import { arrivalProblem, mockAlertKey, newPickupCode, proofFileIds, returnChargePaise, supplierReturnPaise } from './safeguards';
import { MESSAGE_SIDES, PRESETS, PRESET_TEXTS, SIDE_NAMES, canSend, driverAudience, messagingOpen } from './trip-messages';
import { TripStatus } from '@prisma/client';
import { ACTIVE_TRIP_STATUSES, ON_ROAD_STATUSES, canTransition, detentionSummary, nextStatuses } from './trip-state';
import { localParams, renderMessage } from '../messaging/templates';

describe('mock-location alert key', () => {
  it('is one key through an India day, across 05:30 when the UTC day turns', () => {
    const before = mockAlertKey('TRIP', 't1', new Date('2026-12-09T23:00:00Z')); // 04:30 on the 10th in India
    const after = mockAlertKey('TRIP', 't1', new Date('2026-12-10T01:00:00Z')); // 06:30 on the 10th
    expect(before).toBe('mock:t1:2026-12-10');
    expect(after).toBe(before);
    expect(mockAlertKey('TRIP', 't1', new Date('2026-12-10T19:00:00Z'))).toBe('mock:t1:2026-12-11');
    expect(mockAlertKey('DRIVER', 'd1', new Date('2026-12-10T01:00:00Z'))).toBe('mock-driver:d1:2026-12-10');
  });
});

describe('proof of delivery files', () => {
  it('counts the receiver signature as a file of the proof, alone or with photos, once', () => {
    expect(proofFileIds({ fileIds: [], signatureFileId: 'sig' })).toEqual(['sig']);
    expect(proofFileIds({ fileIds: ['a', 'b'], signatureFileId: 'sig' })).toEqual(['a', 'b', 'sig']);
    expect(proofFileIds({ fileIds: ['a', 'sig'], signatureFileId: 'sig' })).toEqual(['a', 'sig']);
    expect(proofFileIds({ fileIds: ['a'], signatureFileId: null })).toEqual(['a']);
    expect(proofFileIds({ fileIds: [], signatureFileId: null })).toEqual([]);
  });
});

describe('pickup code (task L21)', () => {
  it('is four digits and not always the same', () => {
    const codes = Array.from({ length: 50 }, newPickupCode);
    expect(codes.every((c) => /^\d{4}$/.test(c))).toBe(true);
    expect(new Set(codes).size).toBeGreaterThan(30);
  });
});

describe('arrival check (task L21)', () => {
  const site = { lat: 13.0285, lng: 77.5197 };
  const rules = { arrivalRadiusM: 200, positionMaxAgeSec: 90 };
  const now = new Date('2026-12-05T10:00:00Z');
  const at = (sec: number) => new Date(now.getTime() - sec * 1000);
  const nearby = { lat: site.lat + 0.001, lng: site.lng }; // about 111 m

  it('accepts a fresh, real position within the radius', () => {
    expect(arrivalProblem({ ...nearby, positionAt: at(89) }, site, rules, now)).toBeNull();
    expect(arrivalProblem({ ...nearby, positionAt: at(90) }, site, rules, now)).toBeNull();
    // A phone clock a little ahead is still current.
    expect(arrivalProblem({ ...nearby, positionAt: at(-60) }, site, rules, now)).toBeNull();
  });

  it('refuses a mock location before anything else', () => {
    expect(arrivalProblem({ mock: true }, site, rules, now)?.code).toBe('MOCK_LOCATION');
    expect(arrivalProblem({ ...nearby, positionAt: at(1), mock: true }, site, rules, now)?.code).toBe('MOCK_LOCATION');
  });

  it('needs a position with its time', () => {
    expect(arrivalProblem({}, site, rules, now)?.code).toBe('POSITION_REQUIRED');
    expect(arrivalProblem({ ...nearby }, site, rules, now)?.code).toBe('POSITION_REQUIRED');
    expect(arrivalProblem({ lat: nearby.lat, positionAt: at(1) }, site, rules, now)?.code).toBe('POSITION_REQUIRED');
    expect(arrivalProblem({ lng: nearby.lng, positionAt: at(1) }, site, rules, now)?.code).toBe('POSITION_REQUIRED');
  });

  it('refuses a position that is too old, or too far in the future', () => {
    expect(arrivalProblem({ ...nearby, positionAt: at(91) }, site, rules, now)?.code).toBe('POSITION_STALE');
    expect(arrivalProblem({ ...nearby, positionAt: at(-61) }, site, rules, now)?.code).toBe('POSITION_STALE');
    expect(arrivalProblem({ ...nearby, positionAt: at(30) }, site, { ...rules, positionMaxAgeSec: 20 }, now)?.code).toBe('POSITION_STALE');
  });

  it('refuses a position outside the radius and says how far it is', () => {
    const far = arrivalProblem({ lat: site.lat + 0.0045, lng: site.lng, positionAt: at(1) }, site, rules, now);
    expect(far).toMatchObject({ code: 'TOO_FAR_FROM_SITE' });
    expect(far!.distanceM).toBeGreaterThan(480);
    expect(far!.distanceM).toBeLessThan(520);
    expect(far!.message).toContain(`${far!.distanceM} m`);
    expect(arrivalProblem({ lat: site.lat + 0.0045, lng: site.lng, positionAt: at(1) }, site, { ...rules, arrivalRadiusM: 600 }, now)).toBeNull();
    expect(arrivalProblem({ ...nearby, positionAt: at(1) }, site, { ...rules, arrivalRadiusM: 100 }, now)?.code).toBe('TOO_FAR_FROM_SITE');
  });

  it('checks only freshness where the site has no coordinates', () => {
    expect(arrivalProblem({ lat: 19, lng: 72, positionAt: at(1) }, { lat: null, lng: null }, rules, now)).toBeNull();
    expect(arrivalProblem({ lat: 19, lng: 72, positionAt: at(1) }, { lat: site.lat, lng: null }, rules, now)).toBeNull();
    expect(arrivalProblem({ lat: 19, lng: 72, positionAt: at(100) }, { lat: null, lng: null }, rules, now)?.code).toBe('POSITION_STALE');
  });
});

describe('return charge (task L21)', () => {
  it('is the rule share of the fare, rounded to the paisa', () => {
    expect(returnChargePaise(450_00, 5000)).toBe(225_00);
    expect(returnChargePaise(455_55, 5000)).toBe(227_78);
    expect(returnChargePaise(450_00, 0)).toBe(0);
    expect(returnChargePaise(450_00, 10_000)).toBe(450_00);
  });

  it("gives the driver the same share of it as of the fare", () => {
    expect(supplierReturnPaise(200_00, 400_00, 500_00)).toBe(160_00);
    expect(supplierReturnPaise(100_00, 333_33, 1000_00)).toBe(33_33);
    expect(supplierReturnPaise(100_00, 400_00, 0)).toBe(0);
  });
});

describe('preset trip messages (task L21)', () => {
  it('lets each side send only its own presets', () => {
    expect(canSend('DRIVER', 'OUTSIDE')).toBe(true);
    expect(canSend('DRIVER', 'COMING')).toBe(false);
    expect(canSend('CUSTOMER', 'COMING')).toBe(true);
    expect(canSend('CONSIGNEE', 'USE_SIDE_GATE')).toBe(true);
    expect(canSend('CUSTOMER', 'OUTSIDE')).toBe(false);
    expect(canSend('DRIVER', 'toString')).toBe(false);
  });

  it('has every preset and side named in every language, with no digits that could carry a number', () => {
    for (const lang of LANGUAGES) {
      for (const side of MESSAGE_SIDES) {
        expect([lang, side, !!SIDE_NAMES[lang][side]]).toEqual([lang, side, true]);
        for (const p of PRESETS[side]) expect([lang, p, (PRESET_TEXTS[lang][p] ?? '').length > 3]).toEqual([lang, p, true]);
      }
      for (const text of Object.values(PRESET_TEXTS[lang])) expect(text.replace('10', '')).not.toMatch(/\d/);
    }
  });

  it('opens the thread while the trip is live, the consignee only once the goods are on board', () => {
    for (const s of ['ASSIGNED', 'AT_PICKUP', 'LOADED', 'IN_TRANSIT', 'AT_DROP', 'HELD', 'RETURNING']) expect([s, messagingOpen('DRIVER', s)]).toEqual([s, true]);
    for (const s of ['UNLOADED', 'RETURNED', 'POD_SUBMITTED', 'CANCELLED']) expect([s, messagingOpen('CUSTOMER', s)]).toEqual([s, false]);
    expect(messagingOpen('CONSIGNEE', 'AT_PICKUP')).toBe(false);
    expect(messagingOpen('CONSIGNEE', 'IN_TRANSIT')).toBe(true);
    expect(messagingOpen('CONSIGNEE', 'HELD')).toBe(true);
    expect(messagingOpen('CONSIGNEE', 'RETURNING')).toBe(false);
  });

  it("sends the driver's message to the sender until loading, then to the consignee if there is one", () => {
    expect(driverAudience('AT_PICKUP', true)).toBe('CUSTOMER');
    expect(driverAudience('IN_TRANSIT', true)).toBe('CONSIGNEE');
    expect(driverAudience('IN_TRANSIT', false)).toBe('CUSTOMER');
    expect(driverAudience('RETURNING', true)).toBe('CUSTOMER');
  });

  it('reads in the reader language through the message template', () => {
    const params = { side: 'DRIVER', preset: 'OUTSIDE', tripNo: 'TRP/1' };
    expect(renderMessage('TRIP_MESSAGE', localParams(params, 'en'), 'en')).toBe("Your driver (trip TRP/1): I'm outside.");
    expect(renderMessage('TRIP_MESSAGE', localParams(params, 'hi'), 'hi')).toBe('आपका ड्राइवर (ट्रिप TRP/1): मैं बाहर हूँ।');
    expect(renderMessage('TRIP_MESSAGE', localParams(params, 'kn'), 'kn')).toBe('ನಿಮ್ಮ ಚಾಲಕ (ಟ್ರಿಪ್ TRP/1): ನಾನು ಹೊರಗೆ ಇದ್ದೇನೆ.');
    // Unknown values are left alone.
    expect(localParams({ preset: 'constructor', side: 'toString' }, 'hi')).toEqual({ preset: 'constructor', side: 'toString' });
  });
});

describe('failed delivery states (task L21)', () => {
  it('leaves the drop for hold or return only through the failed-delivery step', () => {
    for (const actor of ['DRIVER', 'OPS'] as const) {
      expect(canTransition('AT_DROP', 'HELD', actor)).toBe(false);
      expect(canTransition('AT_DROP', 'RETURNING', actor)).toBe(false);
      expect(canTransition('HELD', 'RETURNING', actor)).toBe(false);
    }
    expect(canTransition('AT_DROP', 'HELD', 'SYSTEM')).toBe(true);
    expect(canTransition('AT_DROP', 'RETURNING', 'SYSTEM')).toBe(true);
    expect(canTransition('HELD', 'RETURNING', 'SYSTEM')).toBe(true);
  });

  it('lets only staff send held goods out again, and either side mark the return', () => {
    expect(canTransition('HELD', 'IN_TRANSIT', 'OPS')).toBe(true);
    expect(canTransition('HELD', 'IN_TRANSIT', 'DRIVER')).toBe(false);
    expect(nextStatuses('HELD', 'DRIVER')).toEqual([]);
    // Booking a missed delivery in another slot (L36) is only done by its endpoints, and ends the attempt.
    expect(canTransition('HELD', 'REBOOKED', 'SYSTEM')).toBe(true);
    for (const actor of ['DRIVER', 'OPS'] as const) expect(canTransition('HELD', 'REBOOKED', actor)).toBe(false);
    for (const s of ['ASSIGNED', 'AT_DROP', 'RETURNING', 'UNLOADED'] as const) expect(canTransition(s, 'REBOOKED', 'SYSTEM')).toBe(false);
    for (const actor of ['DRIVER', 'OPS', 'SYSTEM'] as const) expect(nextStatuses('REBOOKED', actor)).toEqual([]);
    expect(ACTIVE_TRIP_STATUSES).not.toContain('REBOOKED');
    expect(canTransition('RETURNING', 'RETURNED', 'DRIVER')).toBe(true);
    expect(canTransition('RETURNING', 'RETURNED', 'OPS')).toBe(true);
    expect(canTransition('RETURNED', 'POD_SUBMITTED', 'DRIVER')).toBe(false);
    expect(canTransition('RETURNED', 'POD_SUBMITTED', 'SYSTEM')).toBe(true);
    expect(canTransition('POD_SUBMITTED', 'RETURNED', 'SYSTEM')).toBe(true);
    expect(canTransition('POD_SUBMITTED', 'RETURNED', 'OPS')).toBe(false);
  });

  it('keeps returning trips active and on the road', () => {
    for (const s of ['HELD', 'RETURNING', 'RETURNED'] as const) expect(ACTIVE_TRIP_STATUSES).toContain(s);
    expect(ON_ROAD_STATUSES).toEqual(expect.arrayContaining(['HELD', 'RETURNING']));
    expect(ON_ROAD_STATUSES).not.toContain('RETURNED');
  });

  it('ends the wait at the drop when a failed delivery is reported', () => {
    const t0 = Date.parse('2026-12-05T10:00:00Z');
    const ev = (toStatus: 'AT_DROP' | 'HELD' | 'RETURNING' | 'UNLOADED', min: number) => ({ toStatus, createdAt: new Date(t0 + min * 60_000) });
    const free = { freeHoursPickup: 0, freeHoursDrop: 0 };
    const later = new Date(t0 + 10 * 3_600_000);
    expect(detentionSummary([ev('AT_DROP', 0), ev('HELD', 30)], free, later).dropWaitHours).toBe(0.5);
    expect(detentionSummary([ev('AT_DROP', 0), ev('RETURNING', 60)], free, later).dropWaitHours).toBe(1);
    expect(detentionSummary([ev('AT_DROP', 0), ev('UNLOADED', 90), ev('RETURNING', 120)], free, later).dropWaitHours).toBe(1.5);
  });

  it('keeps the pickup wait and adds the second drop wait when held goods go out again', () => {
    const t0 = Date.parse('2026-12-05T09:00:00Z');
    const ev = (toStatus: TripStatus, min: number) => ({ toStatus, createdAt: new Date(t0 + min * 60_000) });
    const free = { freeHoursPickup: 0, freeHoursDrop: 0 };
    const events = [ev('AT_PICKUP', 0), ev('LOADED', 20), ev('IN_TRANSIT', 30), ev('AT_DROP', 180), ev('HELD', 210), ev('IN_TRANSIT', 540), ev('AT_DROP', 600)];
    // Waiting at the drop again, an hour in.
    const waiting = detentionSummary(events, free, new Date(t0 + 660 * 60_000));
    expect(waiting.pickupWaitHours).toBe(0.5);
    expect(waiting.dropWaitHours).toBe(1.5);
    const done = detentionSummary([...events, ev('UNLOADED', 630)], free, new Date(t0 + 900 * 60_000));
    expect(done).toMatchObject({ pickupWaitHours: 0.5, dropWaitHours: 1, billableDropHours: 1 });
  });
});
