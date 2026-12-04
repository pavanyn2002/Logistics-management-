import { compareWithProvider, refundDue, refundedSoFar } from './payments';

describe('refund of a cancelled prepaid booking', () => {
  it('gives back everything paid that was not refunded yet, never below zero', () => {
    expect(refundDue(500_00, 0)).toBe(500_00);
    expect(refundDue(500_00, 100_00)).toBe(400_00);
    expect(refundDue(500_00, 500_00)).toBe(0);
    expect(refundDue(500_00, 600_00)).toBe(0);
  });

  it('counts pending and processed refunds, not failed ones', () => {
    expect(refundedSoFar([{ amountPaise: 100, status: 'PENDING' }, { amountPaise: 200, status: 'PROCESSED' }, { amountPaise: 400, status: 'FAILED' }])).toBe(300);
    expect(refundedSoFar([])).toBe(0);
  });
});

describe('reconciliation with the aggregator', () => {
  const paid = { status: 'PAID' as const, amountPaise: 500_00, refunds: [] };
  const theirsPaid = { state: 'PAID' as const, amountPaise: 500_00, refunds: [] };

  it('finds nothing when both agree', () => {
    expect(compareWithProvider(paid, theirsPaid)).toEqual([]);
    expect(compareWithProvider({ ...paid, status: 'CREATED' }, { ...theirsPaid, state: 'PENDING' })).toEqual([]);
    expect(compareWithProvider({ ...paid, status: 'FAILED' }, { ...theirsPaid, state: 'FAILED' })).toEqual([]);
  });

  it('marks a payment paid at the aggregator but not here as fixable, unless the amount differs', () => {
    expect(compareWithProvider({ ...paid, status: 'CREATED' }, theirsPaid)).toEqual([{ code: 'PAID_NOT_RECORDED', fixable: true, detail: 'ours CREATED, theirs PAID' }]);
    expect(compareWithProvider({ ...paid, status: 'EXPIRED' }, { ...theirsPaid, amountPaise: 400_00 }).map((m) => [m.code, m.fixable])).toEqual([
      ['AMOUNT_DIFFERS', false],
      ['PAID_NOT_RECORDED', false],
    ]);
  });

  it('needs a person for a payment paid here but not there', () => {
    expect(compareWithProvider(paid, { ...theirsPaid, state: 'FAILED' })).toEqual([{ code: 'PAID_NOT_AT_PROVIDER', fixable: false, detail: 'ours PAID, theirs FAILED' }]);
  });

  it('applies a finished refund we missed, and flags refunds that do not match', () => {
    const local = { ...paid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, status: 'PENDING' as const }] };
    expect(compareWithProvider(local, { ...theirsPaid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, state: 'PROCESSED' }] })).toEqual([
      { code: 'REFUND_NOT_RECORDED', fixable: true, detail: 'refund r1: ours PENDING, theirs PROCESSED' },
    ]);
    expect(compareWithProvider(local, { ...theirsPaid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, state: 'PENDING' }] })).toEqual([]);
    expect(compareWithProvider(local, theirsPaid)[0]).toMatchObject({ code: 'REFUND_DIFFERS', fixable: false });
    expect(compareWithProvider(local, { ...theirsPaid, refunds: [{ providerRefundId: 'r1', amountPaise: 90_00, state: 'PENDING' }] })[0]).toMatchObject({ code: 'REFUND_DIFFERS' });
    const done = { ...paid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, status: 'PROCESSED' as const }] };
    expect(compareWithProvider(done, { ...theirsPaid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, state: 'FAILED' }] })[0]).toMatchObject({ code: 'REFUND_DIFFERS', fixable: false });
  });

  it('leaves out a refund refused before it reached the aggregator, but not one it failed', () => {
    const refused = { ...paid, refunds: [{ providerRefundId: null, amountPaise: 100_00, status: 'FAILED' as const }] };
    expect(compareWithProvider(refused, theirsPaid)).toEqual([]);
    const unsent = { ...paid, refunds: [{ providerRefundId: null, amountPaise: 100_00, status: 'PENDING' as const }] };
    expect(compareWithProvider(unsent, theirsPaid)).toEqual([{ code: 'REFUND_DIFFERS', fixable: false, detail: 'refund (not sent) of 10000: unknown to them' }]);
    const failedThere = { ...paid, refunds: [{ providerRefundId: 'r1', amountPaise: 100_00, status: 'FAILED' as const }] };
    expect(compareWithProvider(failedThere, theirsPaid)[0]).toMatchObject({ code: 'REFUND_DIFFERS', detail: 'refund r1 of 10000: unknown to them' });
  });

  it('flags a refund made in the aggregator dashboard', () => {
    expect(compareWithProvider(paid, { ...theirsPaid, refunds: [{ providerRefundId: 'r9', amountPaise: 50_00, state: 'PROCESSED' }] })).toEqual([
      { code: 'REFUND_DIFFERS', fixable: false, detail: 'refund r9 of 5000 was made outside the platform' },
    ]);
  });
});
