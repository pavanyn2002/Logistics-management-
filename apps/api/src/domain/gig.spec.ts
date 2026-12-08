import {
  DEACTIVATION_GROUNDS, EXPLAINER_VERSION, automatedDecisions, csvCell,
  deactivationEffectiveAt, deductionLine, deductionNeedsNote, noticeDay, payoutLate, termsEffectiveProblem, termsInForce,
} from './gig';
import { DEFAULT_SETTINGS, settingValueProblem } from './settings';

// The Act's periods, as the settings default them (L46).
const { termsNoticeDays: TERMS_NOTICE_DAYS, noticeDays: DEACTIVATION_NOTICE_DAYS, payoutDays: MAX_PAYOUT_DAYS } = DEFAULT_SETTINGS.gig;

const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);

describe('gig-worker duties (L24)', () => {
  describe('terms', () => {
    const published = at('2026-12-01T00:00:00Z');

    it('lets the first version start at once but not in the past', () => {
      expect(termsEffectiveProblem(published, published, true, TERMS_NOTICE_DAYS)).toBeNull();
      expect(termsEffectiveProblem(published, new Date(published.getTime() - 30_000), true, TERMS_NOTICE_DAYS)).toBeNull();
      expect(termsEffectiveProblem(published, new Date(published.getTime() - 61_000), true, TERMS_NOTICE_DAYS)).toMatch(/past/);
    });

    it('starts a change no sooner than the notice period after publishing', () => {
      expect(termsEffectiveProblem(published, new Date(published.getTime() + TERMS_NOTICE_DAYS * DAY), false, TERMS_NOTICE_DAYS)).toBeNull();
      expect(termsEffectiveProblem(published, new Date(published.getTime() + TERMS_NOTICE_DAYS * DAY - 1), false, TERMS_NOTICE_DAYS)).toMatch(/14 days/);
      // The period is the setting's: a changed law needs no code (L46).
      expect(termsEffectiveProblem(published, new Date(published.getTime() + 21 * DAY - 1), false, 21)).toMatch(/21 days/);
    });

    it('finds the version in force and the next one', () => {
      const v = [
        { version: 'v2', effectiveFrom: at('2026-12-20T00:00:00Z') },
        { version: 'v1', effectiveFrom: at('2026-11-01T00:00:00Z') },
        { version: 'v3', effectiveFrom: at('2027-01-20T00:00:00Z') },
      ];
      expect(termsInForce(v, at('2026-12-10T00:00:00Z'))).toEqual({ current: v[1], upcoming: v[0] });
      expect(termsInForce(v, at('2026-12-20T00:00:00Z'))).toEqual({ current: v[0], upcoming: v[2] });
      expect(termsInForce(v, at('2026-10-01T00:00:00Z'))).toEqual({ current: null, upcoming: v[1] });
      expect(termsInForce([], at('2026-10-01T00:00:00Z'))).toEqual({ current: null, upcoming: null });
    });
  });

  describe('deactivation', () => {
    const notice = at('2026-12-01T10:00:00Z');

    it('takes effect at once only for harm to people', () => {
      expect(deactivationEffectiveAt('HARM_TO_PEOPLE', notice, DEACTIVATION_NOTICE_DAYS)).toEqual(notice);
      expect(deactivationEffectiveAt('FRAUD', notice, DEACTIVATION_NOTICE_DAYS)).toEqual(new Date(notice.getTime() + DEACTIVATION_NOTICE_DAYS * DAY));
      const immediate = Object.entries(DEACTIVATION_GROUNDS).filter(([, g]) => g.immediate).map(([k]) => k);
      expect(immediate).toEqual(['HARM_TO_PEOPLE']);
    });

    it('names the India day in a notice, not the UTC one', () => {
      // Terms that start at midnight India time on 25 December are 18:30 UTC on the 24th.
      expect(noticeDay(at('2026-12-24T18:30:00Z'))).toBe('2026-12-25');
      // A notice given at 02:00 India time takes effect on that India day, some days on.
      expect(noticeDay(deactivationEffectiveAt('FRAUD', at('2026-12-01T20:30:00Z'), 14))).toBe('2026-12-16');
      expect(noticeDay(at('2026-12-01T10:00:00Z'))).toBe('2026-12-01');
    });

    it('never gives less notice than the law, but more if the install chooses', () => {
      expect(deactivationEffectiveAt('FRAUD', notice, 3)).toEqual(new Date(notice.getTime() + 3 * DAY));
      expect(deactivationEffectiveAt('FRAUD', notice, 21)).toEqual(new Date(notice.getTime() + 21 * DAY));
    });


    it('states every ground in English, Hindi and Kannada', () => {
      for (const g of Object.values(DEACTIVATION_GROUNDS)) {
        expect(g.text.en).toBeTruthy();
        expect(g.text.hi).toMatch(/[ऀ-ॿ]/);
        expect(g.text.kn).toMatch(/[ಀ-೿]/);
      }
    });
  });

  describe('payouts and deductions', () => {
    const delivered = at('2026-12-01T00:00:00Z');

    it('marks a payout late after the payout days, at most a week', () => {
      expect(payoutLate(delivered, null, new Date(delivered.getTime() + 3 * DAY), 3)).toBe(false);
      expect(payoutLate(delivered, null, new Date(delivered.getTime() + 3 * DAY + 1), 3)).toBe(true);
      expect(payoutLate(delivered, delivered, new Date(delivered.getTime() + 30 * DAY), 3)).toBe(false);
      expect(payoutLate(delivered, null, new Date(delivered.getTime() + MAX_PAYOUT_DAYS * DAY + 1), MAX_PAYOUT_DAYS)).toBe(true);
      expect(payoutLate(delivered, null, new Date(delivered.getTime() + 30 * DAY), 30)).toBe(false);
    });

    it('gives each deduction its reason', () => {
      expect(deductionLine({ kind: 'SHORTAGE', amountPaise: 100, note: null })).toEqual({ kind: 'SHORTAGE', amountPaise: 100, reason: 'Goods short at delivery' });
      expect(deductionLine({ kind: 'SHORTAGE', amountPaise: 100, note: '  Two boxes short  ' }).reason).toBe('Two boxes short');
      expect(deductionLine({ kind: 'OTHER', amountPaise: 100, note: '' }).reason).toBe('Deduction');
      expect(deductionNeedsNote('OTHER', ' ')).toBe(true);
      expect(deductionNeedsNote('OTHER', 'Fuel card')).toBe(false);
      expect(deductionNeedsNote('DAMAGE_RECOVERY', null)).toBe(false);
    });
  });

  describe('how the automated systems decide (s.13)', () => {
    const facts = {
      radiusStepsKm: [2, 5, 8.5], offerTimeoutSec: 30, payoutDays: 3,
      earnings: [
        { vehicleType: 'TATA_ACE', kind: 'SHARE' as const, shareBps: 8000, fixedPaise: null, perKmPaise: null },
        { vehicleType: 'EICHER', kind: 'FIXED_PLUS_KM' as const, shareBps: null, fixedPaise: 450_00, perKmPaise: 22_50 },
      ],
    };

    it('builds the explainer from the install settings', () => {
      const e = automatedDecisions(facts, 'en');
      expect(e.version).toBe(EXPLAINER_VERSION);
      expect(e.sections.map((s) => s.topic)).toEqual(['DISPATCH', 'REFUSING', 'FARES', 'EARNINGS', 'RATINGS', 'PAYOUTS']);
      const text = Object.fromEntries(e.sections.map((s) => [s.topic, s.text]));
      expect(text.DISPATCH).toContain('2, 5, 8.5 km');
      expect(text.DISPATCH).toContain('30 seconds');
      expect(text.DISPATCH).toContain('more cash than the deposit limit');
      expect(text.EARNINGS).toContain('TATA_ACE: 80% of the fare');
      expect(text.EARNINGS).toContain('EICHER: ₹450 a trip plus ₹22.50 a km');
      expect(text.PAYOUTS).toContain('within 3 days');
    });

    it('says the earning is shown in the offer when there are no rules', () => {
      const text = automatedDecisions({ ...facts, earnings: [] }, 'en').sections.find((s) => s.topic === 'EARNINGS')!.text;
      expect(text).toMatch(/shown in the offer/);
    });

    it('speaks Hindi and Kannada with the same facts', () => {
      for (const lang of ['hi', 'kn'] as const) {
        const e = automatedDecisions(facts, lang);
        expect(e.sections).toHaveLength(6);
        const dispatch = e.sections[0].text;
        expect(dispatch).toContain('30');
        expect(dispatch).toContain('2, 5, 8.5');
        expect(dispatch).toMatch(lang === 'hi' ? /[ऀ-ॿ]/ : /[ಀ-೿]/);
      }
    });
  });

  describe('the State report file and the contact settings', () => {
    it('neutralises text that a spreadsheet would run, but leaves numbers and dates alone', () => {
      expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
      for (const bad of ['+1', '-1', '@SUM(A1)', '\tcmd', '\rcmd']) expect(csvCell(bad).startsWith(`"'`)).toBe(true);
      expect(csvCell(-1234)).toBe('"-1234"');
      expect(csvCell('UTR 1')).toBe('"UTR 1"');
      expect(csvCell(null)).toBe('""');
      expect(csvCell(new Date('2026-12-04T10:00:00Z'))).toBe('"2026-12-04T10:00:00.000Z"');
    });

    it('checks the contact drivers are given', () => {
      expect(settingValueProblem('gig', 'supportPhone', '')).toBeNull();
      expect(settingValueProblem('gig', 'supportPhone', '+91 80 4000-1234')).toBeNull();
      expect(settingValueProblem('gig', 'supportPhone', 'call us')).not.toBeNull();
      expect(settingValueProblem('gig', 'supportEmail', 'desk@example.in')).toBeNull();
      expect(settingValueProblem('gig', 'supportEmail', 'desk@example')).not.toBeNull();
      expect(settingValueProblem('gig', 'supportName', 'x'.repeat(200))).toBeNull();
      expect(settingValueProblem('gig', 'supportName', 'x'.repeat(201))).not.toBeNull();
      expect(settingValueProblem('gig', 'boardContact', 'x'.repeat(501))).not.toBeNull();
    });
  });
});
