import { needsApproval } from './approvals';
import { DEFAULT_SETTINGS, settingValueProblem } from './settings';

/** Legal periods and business thresholds are settings, not code (task L46). */
describe('settings for laws and thresholds (L46)', () => {
  it('defaults the legal periods to the law as it reads today', () => {
    expect(DEFAULT_SETTINGS.gig).toMatchObject({ payoutDays: 7, noticeDays: 14, termsNoticeDays: 14, disputeReportDays: 14 });
    expect(DEFAULT_SETTINGS.helpdesk).toMatchObject({ ackHours: 48, resolveDays: 30 });
  });

  it('accepts a changed law within sane ranges, and refuses nonsense', () => {
    expect(settingValueProblem('gig', 'payoutDays', 10)).toBeNull();
    expect(settingValueProblem('gig', 'noticeDays', 7)).toBeNull();
    expect(settingValueProblem('gig', 'payoutDays', 0)).not.toBeNull();
    expect(settingValueProblem('gig', 'payoutDays', 91)).not.toBeNull();
    expect(settingValueProblem('helpdesk', 'ackHours', 72)).toBeNull();
    expect(settingValueProblem('helpdesk', 'ackHours', 721)).not.toBeNull();
    expect(settingValueProblem('helpdesk', 'resolveDays', 366)).not.toBeNull();
  });

  it('bounds the new business thresholds', () => {
    const cases: [string, string, number, number][] = [
      ['fares', 'maxHelpers', 20, 21],
      ['fares', 'pastPickupGraceMinutes', 240, 241],
      ['receiver', 'windowMoveMinutes', 1, 0],
      ['routing', 'truckMinPayloadKg', 100, 99],
      ['dispatch', 'staleOrderMinutes', 5, 4],
      ['tracking', 'staleSignalMinutes', 1, 0],
      ['bookingRules', 'duplicateRadiusM', 10, 9],
      ['webhooks', 'etaChangeMinutes', 240, 241],
      ['webhooks', 'retentionDays', 365, 366],
    ];
    for (const [group, key, ok, bad] of cases) {
      expect(settingValueProblem(group, key, ok)).toBeNull();
      expect(settingValueProblem(group, key, bad)).not.toBeNull();
    }
  });

  it('asks a second person for a change to the legal periods by default', () => {
    expect(needsApproval(DEFAULT_SETTINGS.approvals, 'SETTING', 'gig')).toBe(true);
    expect(needsApproval(DEFAULT_SETTINGS.approvals, 'SETTING', 'helpdesk')).toBe(true);
    expect(needsApproval(DEFAULT_SETTINGS.approvals, 'SETTING', 'tracking')).toBe(false);
  });
});
