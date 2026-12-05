import { ApiError } from './api';
import { isNewRead, isScanned, missingCodes, missingFromError, normaliseCode, Parcel, scanStage } from './parcels';

const parcel = (seq: number, loadedAt: string | null = null, droppedAt: string | null = null): Parcel => ({ id: `p${seq}`, seq, code: `ORD-1-${seq}`, loadedAt, droppedAt });

describe('parcel scanning', () => {
  it('scans onto the vehicle at the pickup and off it at the drop', () => {
    expect(scanStage('AT_PICKUP')).toBe('LOAD');
    expect(scanStage('AT_DROP')).toBe('DROP');
    expect(scanStage('UNLOADED')).toBe('DROP');
    expect(scanStage('IN_TRANSIT')).toBeNull();
    expect(scanStage('LOADED')).toBeNull();
  });

  it('cleans a code as a scanner or keyboard gives it, and refuses one the server would not take', () => {
    expect(normaliseCode('  ord-1-2\n')).toBe('ORD-1-2');
    expect(normaliseCode('ord 1 2')).toBe('ORD12');
    expect(normaliseCode('ab')).toBeNull();
    expect(normaliseCode('A'.repeat(81))).toBeNull();
  });

  it('treats the same label seen again at once as one read', () => {
    expect(isNewRead(null, 'A-1', 1000)).toBe(true);
    expect(isNewRead({ code: 'A-1', at: 1000 }, 'A-1', 2000)).toBe(false);
    expect(isNewRead({ code: 'A-1', at: 1000 }, 'A-2', 1100)).toBe(true);
    expect(isNewRead({ code: 'A-1', at: 1000 }, 'A-1', 3500)).toBe(true);
  });

  it('lists what is still to scan, in label order, counting scans waiting for signal', () => {
    const items = [parcel(3), parcel(1, 'x'), parcel(2, 'x', 'y')];
    expect(isScanned(items[1], 'LOAD')).toBe(true);
    expect(isScanned(items[1], 'DROP')).toBe(false);
    expect(missingCodes(items, 'LOAD')).toEqual(['ORD-1-3']);
    expect(missingCodes(items, 'DROP')).toEqual(['ORD-1-1', 'ORD-1-3']);
    expect(missingCodes(items, 'DROP', ['ORD-1-3'])).toEqual(['ORD-1-1']);
  });

  it('reads the missing codes of a PARCELS_MISSING refusal', () => {
    expect(missingFromError(new ApiError(422, 'PARCELS_MISSING', 'Missing', { missing: ['ORD-1-2', 7] }))).toEqual(['ORD-1-2']);
    expect(missingFromError(new ApiError(422, 'PARCELS_MISSING', 'Missing'))).toEqual([]);
    expect(missingFromError(new ApiError(422, 'WRONG_PARCEL', 'Wrong'))).toBeNull();
    expect(missingFromError(null)).toBeNull();
  });
});
