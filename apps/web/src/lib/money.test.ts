import { describe, expect, it } from 'vitest';
import { MAX_PAISE, bpsToPercent, formatPaise, formatRupees, groupIndian, paiseToInput, parseRupees, percentToBps, rupeesError } from './money';

describe('formatPaise', () => {
  it('uses Indian digit grouping', () => {
    expect(formatPaise(12_500_000)).toBe('₹1,25,000.00');
    expect(formatPaise(1_234_567_890)).toBe('₹1,23,45,678.90');
    expect(formatPaise(100_000_00)).toBe('₹1,00,000.00');
    expect(formatPaise(99_999)).toBe('₹999.99');
    expect(formatPaise(100_000)).toBe('₹1,000.00');
  });

  it('handles small, zero and negative amounts', () => {
    expect(formatPaise(0)).toBe('₹0.00');
    expect(formatPaise(5)).toBe('₹0.05');
    expect(formatPaise(-2_851_000)).toBe('-₹28,510.00');
  });

  it('renders missing values as a dash', () => {
    expect(formatPaise(null)).toBe('—');
    expect(formatPaise(undefined)).toBe('—');
    expect(formatPaise(Number.NaN)).toBe('—');
  });

  it('groups whole rupees', () => {
    expect(groupIndian('1')).toBe('1');
    expect(groupIndian('1000')).toBe('1,000');
    expect(groupIndian('10000000')).toBe('1,00,00,000');
    expect(formatRupees(800_000)).toBe('₹8,00,000');
  });
});

describe('parseRupees', () => {
  it('converts rupees to paise exactly', () => {
    expect(parseRupees('1250')).toBe(125_000);
    expect(parseRupees('1250.5')).toBe(125_050);
    expect(parseRupees('1250.05')).toBe(125_005);
    expect(parseRupees('0.01')).toBe(1);
    expect(parseRupees(' 48000 ')).toBe(4_800_000);
    // Classic floating-point traps must come out exact.
    expect(parseRupees('0.29')).toBe(29);
    expect(parseRupees('1.15')).toBe(115);
    expect(parseRupees('4.35')).toBe(435);
    expect(parseRupees('19.99')).toBe(1999);
  });

  it('accepts grouped input and a rupee sign', () => {
    expect(parseRupees('1,25,000')).toBe(12_500_000);
    expect(parseRupees('1,25,000.50')).toBe(12_500_050);
    expect(parseRupees('125,000')).toBe(12_500_000);
    expect(parseRupees('₹ 60,000')).toBe(6_000_000);
  });

  it('rejects bad input', () => {
    for (const bad of ['', ' ', 'abc', '12abc', '-5', '+5', '1.234', '1.', '.5', '1e5', '1,2', ',100', '100,', '1 000', '12.3.4', '0x10', 'NaN', 'Infinity']) {
      expect(parseRupees(bad), `"${bad}"`).toBeNull();
    }
  });

  it('round-trips with formatPaise and paiseToInput', () => {
    for (const paise of [1, 99, 100, 125_050, 4_800_000, MAX_PAISE]) {
      expect(parseRupees(formatPaise(paise))).toBe(paise);
      expect(parseRupees(paiseToInput(paise))).toBe(paise);
    }
    expect(paiseToInput(125_000)).toBe('1250');
    expect(paiseToInput(125_005)).toBe('1250.05');
  });
});

describe('rupeesError', () => {
  it('mirrors the API limits', () => {
    expect(rupeesError('48000')).toBeNull();
    expect(rupeesError('')).toBe('Enter an amount');
    expect(rupeesError('', { required: false })).toBeNull();
    expect(rupeesError('0')).toMatch(/more than zero/);
    expect(rupeesError('abc')).toMatch(/valid amount/);
    expect(rupeesError('20000000')).toBeNull();
    expect(rupeesError('20000000.01')).toMatch(/cannot exceed/);
  });
});

describe('basis points', () => {
  it('converts both ways', () => {
    expect(bpsToPercent(500)).toBe('5');
    expect(bpsToPercent(250)).toBe('2.5');
    expect(bpsToPercent(1)).toBe('0.01');
    expect(percentToBps('5')).toBe(500);
    expect(percentToBps('2.5')).toBe(250);
    expect(percentToBps('0.01')).toBe(1);
    expect(percentToBps('20%')).toBe(2000);
    expect(percentToBps('100')).toBe(10_000);
  });

  it('rejects bad percentages', () => {
    for (const bad of ['', 'x', '-1', '100.01', '1.234']) expect(percentToBps(bad), `"${bad}"`).toBeNull();
  });
});
