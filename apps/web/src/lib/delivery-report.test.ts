import { describe, expect, it } from 'vitest';
import { failReasonList, onTimeTone, pctText, rangeError, rateText } from './delivery-report';

describe('the delivery report (PRD FLT-5)', () => {
  it('checks the range as the API does', () => {
    expect(rangeError('2026-12-01', '2026-12-31')).toBeNull();
    expect(rangeError('2026-12-01', '2027-01-01')).toMatch(/31 days/);
    expect(rangeError('2026-12-09', '2026-12-08')).toMatch(/on or before/);
    expect(rangeError('', '2026-12-08')).toMatch(/both days/);
  });

  it('reads rates and reasons', () => {
    expect(pctText(8333)).toBe('83.3%');
    expect(pctText(10000)).toBe('100.0%');
    expect(pctText(null)).toBe('—');
    expect(rateText(2.6)).toBe('2.6');
    expect(rateText(null)).toBe('—');
    expect(failReasonList({ REFUSED: 1, RECEIVER_ABSENT: 3, UNKNOWN: 1 })).toEqual([
      { reason: 'RECEIVER_ABSENT', text: 'Receiver not there', count: 3 },
      { reason: 'UNKNOWN', text: 'No reason given', count: 1 },
      { reason: 'REFUSED', text: 'Refused', count: 1 },
    ]);
    expect([onTimeTone(9600), onTimeTone(9000), onTimeTone(7000), onTimeTone(null)]).toEqual(['ok', 'warn', 'bad', 'muted']);
  });
});
