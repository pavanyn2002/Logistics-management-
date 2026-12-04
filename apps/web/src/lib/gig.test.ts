import { describe, expect, it } from 'vitest';
import {
  deactivationActions, earliestTermsStart, eshramError, groundText, isImmediate, issuedBy, reasonsError, reportQuery, reportRangeError, stateWorkerIdError,
  termsPhase, termsStartError,
} from './gig';

const DAY = 86_400_000;

describe('deactivationActions', () => {
  it('offers recording an appeal and withdrawing on a NOTICE without an appeal', () => {
    expect(deactivationActions({ status: 'NOTICE', appealAt: null, appealDecidedAt: null })).toEqual({ recordAppeal: true, decideAppeal: false, withdraw: true });
  });

  it('offers deciding the appeal once the driver has appealed', () => {
    expect(deactivationActions({ status: 'IN_EFFECT', appealAt: '2026-12-01T00:00:00Z', appealDecidedAt: null })).toEqual({ recordAppeal: false, decideAppeal: true, withdraw: true });
  });

  it('offers only withdrawing after an upheld appeal', () => {
    expect(deactivationActions({ status: 'IN_EFFECT', appealAt: '2026-12-01T00:00:00Z', appealDecidedAt: '2026-12-02T00:00:00Z' })).toEqual({ recordAppeal: false, decideAppeal: false, withdraw: true });
  });

  it('offers nothing on a WITHDRAWN or REVERSED one', () => {
    const none = { recordAppeal: false, decideAppeal: false, withdraw: false };
    expect(deactivationActions({ status: 'WITHDRAWN', appealAt: null, appealDecidedAt: null })).toEqual(none);
    expect(deactivationActions({ status: 'REVERSED', appealAt: '2026-12-01T00:00:00Z', appealDecidedAt: '2026-12-02T00:00:00Z' })).toEqual(none);
  });

  it('knows who issued the notice', () => {
    expect(issuedBy({ createdById: 'u1' }, 'u1')).toBe(true);
    expect(issuedBy({ createdById: 'u1' }, 'u2')).toBe(false);
  });
});

describe('grounds and reasons', () => {
  it('suspends at once only for harm to people', () => {
    expect(isImmediate('HARM_TO_PEOPLE')).toBe(true);
    expect(isImmediate('FRAUD')).toBe(false);
    expect(isImmediate('UNKNOWN')).toBe(false);
    expect(groundText('LEGAL_ORDER')).toMatch(/court/);
    expect(groundText('UNKNOWN')).toBe('UNKNOWN');
  });

  it('needs 20 to 3000 characters of reasons, ignoring surrounding spaces', () => {
    expect(reasonsError('x'.repeat(20))).toBeNull();
    expect(reasonsError(`  ${'x'.repeat(19)}   `)).toMatch(/at least 20 characters \(19 so far\)/);
    expect(reasonsError('x'.repeat(3001))).toMatch(/at most 3000/);
  });
});

describe('worker IDs', () => {
  it('checks the 12-digit e-Shram UAN, allowing spaces as typed from the card', () => {
    expect(eshramError('1234 5678 9012')).toBeNull();
    expect(eshramError('12345678901')).toMatch(/12 digits/);
    expect(eshramError('')).toBeNull();
  });

  it('checks the State worker ID', () => {
    expect(stateWorkerIdError('KA/GIG-0042')).toBeNull();
    expect(stateWorkerIdError('ab')).toMatch(/3 to 40/);
    expect(stateWorkerIdError('KA 42')).toMatch(/3 to 40/);
  });
});

describe('driver terms', () => {
  const now = new Date('2026-12-04T10:00:00Z');
  const published = [{ effectiveFrom: '2026-11-01T00:00:00Z' }];

  it('lets the first version start now but not in the past', () => {
    expect(termsStartError(now, now, [])).toBeNull();
    expect(termsStartError(new Date(now.getTime() - DAY), now, [])).toMatch(/past/);
    expect(earliestTermsStart(now, true)).toEqual(now);
  });

  it('needs 14 days of notice for a later version (NOTICE_TOO_SHORT)', () => {
    expect(termsStartError(new Date(now.getTime() + 13 * DAY), now, published)).toMatch(/at least 14 days/);
    expect(termsStartError(earliestTermsStart(now, false), now, published)).toBeNull();
  });

  it('needs the new version to start after every published one (TERMS_ORDER)', () => {
    const later = [{ effectiveFrom: new Date(now.getTime() + 30 * DAY).toISOString() }];
    expect(termsStartError(new Date(now.getTime() + 20 * DAY), now, later)).toMatch(/already published/);
  });

  it('refuses a missing date', () => {
    expect(termsStartError(null, now, [])).toMatch(/Enter the date/);
    expect(termsStartError(new Date('nope'), now, [])).toMatch(/Enter the date/);
  });

  it('tells the version in force from past and upcoming ones', () => {
    const all = [{ effectiveFrom: '2026-01-01T00:00:00Z' }, { effectiveFrom: '2026-06-01T00:00:00Z' }, { effectiveFrom: '2027-01-01T00:00:00Z' }];
    const t = now.getTime();
    expect(termsPhase(all[0]!, all, t)).toBe('PAST');
    expect(termsPhase(all[1]!, all, t)).toBe('CURRENT');
    expect(termsPhase(all[2]!, all, t)).toBe('UPCOMING');
    const more = [...all, { effectiveFrom: '2027-03-01T00:00:00Z' }];
    expect(termsPhase(more[2]!, more, t)).toBe('UPCOMING');
    expect(termsPhase(more[3]!, more, t)).toBe('SCHEDULED');
  });
});

describe('report range', () => {
  it('accepts a single day and a full leap year (366 days, both ends included)', () => {
    expect(reportRangeError('2026-12-04', '2026-12-04')).toBeNull();
    expect(reportRangeError('2028-01-01', '2028-12-31')).toBeNull();
  });

  it('refuses ranges over 366 days', () => {
    expect(reportRangeError('2026-01-01', '2027-01-02')).toMatch(/up to 366 days/);
    expect(reportRangeError('2025-01-01', '2026-12-31')).toMatch(/up to 366 days/);
  });

  it('refuses an end before the start and missing dates', () => {
    expect(reportRangeError('2026-12-05', '2026-12-04')).toMatch(/before the start/);
    expect(reportRangeError('', '2026-12-04')).toMatch(/both dates/);
  });

  it('sends the end as the midnight after the last day', () => {
    const q = reportQuery('2026-12-01', '2026-12-31');
    expect(new Date(q.to).getTime() - new Date(q.from).getTime()).toBe(31 * DAY);
    // Midnight in India, whatever the browser's time zone.
    expect(q).toEqual({ from: '2026-11-30T18:30:00.000Z', to: '2026-12-31T18:30:00.000Z' });
  });
});
