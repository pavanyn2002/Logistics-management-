import { describe, expect, it } from 'vitest';
import { CODE128_PATTERNS, code128Bars, code128Values, code128Widths } from './barcode';

describe('Code 128 labels', () => {
  it('has the 107 symbols of the standard: 11 modules each (the stop 13), all different, bars even and spaces odd', () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, v) => {
      const w = [...p].map(Number);
      expect([v, w.reduce((a, b) => a + b, 0)]).toEqual([v, v === 106 ? 13 : 11]);
      if (v < 106) {
        // The standard's self-check: a symbol's bars add up to an even width, its spaces to an odd one.
        expect([v, (w[0] + w[2] + w[4]) % 2, (w[1] + w[3] + w[5]) % 2]).toEqual([v, 0, 1]);
      }
    });
  });

  it('starts in set B, checks with the weighted sum, and stops', () => {
    // The published example: PJJ123C checks to 54 in set A (start 103), so 55 in set B (start 104).
    expect(code128Values('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
    expect(code128Values('A')).toEqual([104, 33, 34, 106]);
    expect(() => code128Values('é')).toThrow(/cannot print/);
  });

  it('draws bars from the widths, between quiet zones', () => {
    const widths = code128Widths('ORD-9-1');
    // Start, 7 characters, check: 6 widths each; the stop: 7.
    expect(widths).toHaveLength(9 * 6 + 7);
    const { bars, width } = code128Bars('ORD-9-1');
    expect(bars[0]).toEqual({ x: 10, w: 2 });
    expect(width).toBe(10 + widths.reduce((a, b) => a + b, 0) + 10);
    expect(bars).toHaveLength(Math.ceil(widths.length / 2));
  });
});
