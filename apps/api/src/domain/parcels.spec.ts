import { MAX_PARCELS, missingAt, normaliseCode, parcelCode, parcelProgress, seqsToAdd } from './parcels';
import { failNeedsWait, failReasonProblem } from './safeguards';

const at = new Date('2026-12-07T04:00:00Z');
const p = (seq: number, loaded = false, dropped = false) => ({ seq, code: `X-${seq}`, loadedAt: loaded ? at : null, droppedAt: dropped ? at : null });

describe('parcel labels', () => {
  it('codes a parcel by its order number and its number, in what a barcode prints and a keyboard types', () => {
    expect(parcelCode('ORD/2026-27/000123', 2)).toBe('ORD-2026-27-000123-2');
    expect(parcelCode('ord 9', 1)).toBe('ORD-9-1');
  });

  it('reads a scanned or typed code the same way', () => {
    expect(normaliseCode(' ord-2026-27-000123-2\n')).toBe('ORD-2026-27-000123-2');
    expect(normaliseCode('ORD-1 -1')).toBe('ORD-1-1');
  });

  it('adds one label per package, never taking any away', () => {
    expect(seqsToAdd(3, [])).toEqual([1, 2, 3]);
    expect(seqsToAdd(3, [1, 3])).toEqual([2]);
    expect(seqsToAdd(2, [1, 2, 3])).toEqual([]);
    expect(seqsToAdd(0, [])).toEqual([]);
    expect(MAX_PARCELS).toBe(500);
  });

  it('finds the parcels not scanned at loading or at the drop, in order', () => {
    const parcels = [p(3, true, false), p(1, true, true), p(2, false, false)];
    expect(missingAt(parcels, 'LOAD').map((x) => x.seq)).toEqual([2]);
    expect(missingAt(parcels, 'DROP').map((x) => x.seq)).toEqual([2, 3]);
    expect(missingAt([], 'LOAD')).toEqual([]);
  });

  it("counts an order's parcels loaded and dropped, and none without labels", () => {
    expect(parcelProgress([p(1, true, true), p(2, true), p(3)])).toEqual({ of: 3, loaded: 2, dropped: 1 });
    expect(parcelProgress([])).toBeNull();
  });
});

describe('failed delivery reasons', () => {
  it('makes the driver wait only when someone may still come', () => {
    expect(failNeedsWait('RECEIVER_ABSENT')).toBe(true);
    expect(failNeedsWait('PREMISES_CLOSED')).toBe(true);
    for (const r of ['REFUSED', 'WRONG_ADDRESS', 'NO_ACCESS', 'OTHER'] as const) expect(failNeedsWait(r)).toBe(false);
  });

  it('asks what happened when the reason is "other"', () => {
    expect(failReasonProblem('OTHER', undefined)).toMatch(/what happened/);
    expect(failReasonProblem('OTHER', '  ')).toMatch(/what happened/);
    expect(failReasonProblem('OTHER', 'Gate locked, guard refused entry')).toBeNull();
    // Reported without waiting: the driver says what happened (review of L31).
    expect(failReasonProblem('REFUSED', undefined)).toMatch(/who refused/);
    expect(failReasonProblem('WRONG_ADDRESS', 'x')).toMatch(/what happened/);
    expect(failReasonProblem('REFUSED', 'Receiver said the order was cancelled')).toBeNull();
    expect(failReasonProblem('RECEIVER_ABSENT', undefined)).toBeNull();
  });
});
