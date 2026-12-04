import { describe, expect, it } from 'vitest';
import {
  type EarningRuleForm, type FareRuleForm, amountError, earningRuleBody, earningText, fareRuleBody, hhmmToMinutes, minutesToHhmm, nightText, nightWindowErrors,
  percentError, ruleState, validateEarningRule, validateFareRule, validityErrors, wholeError,
} from './fares';
import { localInputToIso } from './format';

const fareForm = (over: Partial<FareRuleForm> = {}): FareRuleForm => ({
  cityId: 'c1', vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFare: '150', includedKm: '', perKm: '12.50', perMin: '', minFare: '',
  helper: '', waitingFreeMin: '', waitingPerMin: '', nightStart: '', nightEnd: '', nightSurcharge: '', returnCharge: '', validFrom: '2026-12-10T09:00', validTo: '',
  ...over,
});

const earningForm = (over: Partial<EarningRuleForm> = {}): EarningRuleForm => ({ vehicleType: 'TATA_ACE', kind: 'SHARE', share: '75', fixed: '', perKm: '', validFrom: '2026-12-10T09:00', validTo: '', ...over });

describe('hhmmToMinutes', () => {
  it('converts a time of day to minutes after midnight', () => {
    expect(hhmmToMinutes('00:00')).toBe(0);
    expect(hhmmToMinutes('22:30')).toBe(1350);
    expect(hhmmToMinutes('23:59')).toBe(1439);
    expect(hhmmToMinutes(' 6:05 ')).toBe(365);
  });

  it('refuses times that are not on the clock', () => {
    for (const bad of ['24:00', '12:60', '1230', '12:3', 'ab:cd', '', '-1:00', '12:30:00']) expect(hhmmToMinutes(bad)).toBeNull();
  });

  it('round-trips through minutesToHhmm', () => {
    expect(minutesToHhmm(1350)).toBe('22:30');
    expect(minutesToHhmm(5)).toBe('00:05');
    expect(hhmmToMinutes(minutesToHhmm(1439))).toBe(1439);
  });
});

describe('amountError and percentError', () => {
  it('allows zero rupees, as the rule DTOs do', () => {
    expect(amountError('0')).toBeNull();
    expect(amountError('12.5')).toBeNull();
  });

  it('refuses rupees with more than two decimals or below zero', () => {
    expect(amountError('12.505')).toMatch(/two decimals/);
    expect(amountError('-5')).toMatch(/two decimals/);
  });

  it('refuses amounts above the paise cap', () => {
    expect(amountError('20000001')).toMatch(/Cannot exceed/);
  });

  it('treats blank as missing only when required', () => {
    expect(amountError('')).toMatch(/Enter an amount/);
    expect(amountError('', false)).toBeNull();
  });

  it('checks percentages and a minimum in basis points', () => {
    expect(percentError('25')).toBeNull();
    expect(percentError('100.01')).toMatch(/0 to 100/);
    expect(percentError('2.555')).toMatch(/two decimals/);
    expect(percentError('0', { minBps: 1 })).toMatch(/at least 0.01%/);
    expect(percentError('', { required: true })).toMatch(/Enter a percentage/);
  });

  it('checks whole numbers within a range', () => {
    expect(wholeError('500', 0, 500)).toBeNull();
    expect(wholeError('501', 0, 500)).toMatch(/0 to 500/);
    expect(wholeError('2.5', 0, 500)).toMatch(/whole number/);
    expect(wholeError('', 0, 500)).toBeNull();
  });
});

describe('nightWindowErrors', () => {
  it('accepts no window at all', () => {
    expect(nightWindowErrors('', '', '')).toEqual({});
  });

  it('accepts a window that crosses midnight with a surcharge', () => {
    expect(nightWindowErrors('22:00', '06:00', '25')).toEqual({});
  });

  it('refuses a bad HH:MM', () => {
    expect(nightWindowErrors('25:00', '06:00', '')).toEqual({ nightStart: expect.stringMatching(/HH:MM/) });
  });

  it('needs both ends or neither', () => {
    expect(nightWindowErrors('22:00', '', '')).toEqual({ nightEnd: expect.stringMatching(/both/) });
    expect(nightWindowErrors('', '06:00', '')).toEqual({ nightStart: expect.stringMatching(/both/) });
  });

  it('refuses a window that starts and ends at the same minute', () => {
    expect(nightWindowErrors('22:00', '22:00', '')).toEqual({ nightEnd: expect.stringMatching(/same minute/) });
  });

  it('refuses a surcharge without a window', () => {
    expect(nightWindowErrors('', '', '10')).toEqual({ nightSurcharge: expect.stringMatching(/needs a night window/) });
    expect(nightWindowErrors('', '', '0')).toEqual({});
  });
});

describe('validityErrors', () => {
  it('needs a start and an end after it', () => {
    expect(validityErrors('', '')).toEqual({ validFrom: expect.any(String) });
    expect(validityErrors('2026-12-10T09:00', '2026-12-10T09:00')).toEqual({ validTo: expect.stringMatching(/after the start/) });
    expect(validityErrors('2026-12-10T09:00', '2026-12-11T09:00')).toEqual({});
  });
});

describe('fare rule form', () => {
  it('accepts a minimal rule and builds the body in paise', () => {
    // Arrange
    const form = fareForm();
    // Act
    const errors = validateFareRule(form);
    const body = fareRuleBody(form);
    // Assert
    expect(errors).toEqual({});
    expect(body).toEqual({
      cityId: 'c1', vehicleType: 'TATA_ACE', serviceType: 'CITY_ON_DEMAND', baseFarePaise: 15_000, perKmPaise: 1250, validFrom: localInputToIso('2026-12-10T09:00'),
    });
  });

  it('converts every optional field: minutes, basis points and paise', () => {
    const form = fareForm({
      includedKm: '3', perMin: '1.5', minFare: '200', helper: '300', waitingFreeMin: '15', waitingPerMin: '2', nightStart: '22:00', nightEnd: '06:00',
      nightSurcharge: '25', returnCharge: '50', validTo: '2027-01-01T00:00',
    });
    expect(validateFareRule(form)).toEqual({});
    expect(fareRuleBody(form)).toMatchObject({
      includedKm: 3, perMinPaise: 150, minFarePaise: 20_000, helperPaise: 30_000, waitingFreeMin: 15, waitingPerMinPaise: 200,
      nightStartMin: 1320, nightEndMin: 360, nightSurchargeBps: 2500, returnChargeBps: 5000, validTo: localInputToIso('2027-01-01T00:00'),
    });
  });

  it('refuses intercity service and missing choices', () => {
    const errors = validateFareRule(fareForm({ cityId: '', vehicleType: '', serviceType: 'INTERCITY_FTL', baseFare: '' }));
    expect(Object.keys(errors).sort()).toEqual(['baseFare', 'cityId', 'serviceType', 'vehicleType']);
  });

  it('refuses free waiting over a day and included km over 500', () => {
    expect(validateFareRule(fareForm({ waitingFreeMin: '1441', includedKm: '501' }))).toEqual({ waitingFreeMin: expect.any(String), includedKm: expect.any(String) });
  });
});

describe('earning rule form', () => {
  it('builds a share rule in basis points', () => {
    expect(validateEarningRule(earningForm())).toEqual({});
    expect(earningRuleBody(earningForm({ share: '72.5' }))).toEqual({ vehicleType: 'TATA_ACE', kind: 'SHARE', shareBps: 7250, validFrom: localInputToIso('2026-12-10T09:00') });
  });

  it('refuses a zero share', () => {
    expect(validateEarningRule(earningForm({ share: '0' }))).toEqual({ share: expect.stringMatching(/at least/) });
  });

  it('needs a fixed amount or a per-km rate above zero for fixed-plus-km', () => {
    expect(validateEarningRule(earningForm({ kind: 'FIXED_PLUS_KM', fixed: '0', perKm: '' }))).toEqual({ fixed: expect.stringMatching(/above zero/) });
    expect(validateEarningRule(earningForm({ kind: 'FIXED_PLUS_KM', fixed: '', perKm: '9' }))).toEqual({});
  });

  it('sends only the fields of the chosen kind', () => {
    const body = earningRuleBody(earningForm({ kind: 'FIXED_PLUS_KM', share: '75', fixed: '200', perKm: '12' }));
    expect(body).toMatchObject({ kind: 'FIXED_PLUS_KM', fixedPaise: 20_000, perKmPaise: 1200 });
    expect(body).not.toHaveProperty('shareBps');
  });
});

describe('showing rules', () => {
  const now = new Date('2026-12-04T12:00:00Z').getTime();

  it('tells current, upcoming and ended rules apart, validTo being exclusive', () => {
    expect(ruleState({ validFrom: '2026-12-01T00:00:00Z', validTo: null }, now)).toBe('CURRENT');
    expect(ruleState({ validFrom: '2026-12-05T00:00:00Z', validTo: null }, now)).toBe('UPCOMING');
    expect(ruleState({ validFrom: '2026-12-01T00:00:00Z', validTo: '2026-12-04T12:00:00Z' }, now)).toBe('ENDED');
    // Withdrawn before it started: the API sets validTo to validFrom, and never uses it.
    expect(ruleState({ validFrom: '2026-12-10T00:00:00Z', validTo: '2026-12-10T00:00:00Z' }, now)).toBe('ENDED');
    expect(ruleState({ validFrom: '2026-12-10T00:00:00Z', validTo: '2026-12-20T00:00:00Z' }, now)).toBe('UPCOMING');
  });

  it('describes night windows and earnings', () => {
    expect(nightText({ nightStartMin: 1320, nightEndMin: 360, nightSurchargeBps: 2500 })).toBe('22:00–06:00 +25%');
    expect(nightText({ nightStartMin: null, nightEndMin: null, nightSurchargeBps: 0 })).toBe('—');
    expect(earningText({ kind: 'SHARE', shareBps: 7000, fixedPaise: null, perKmPaise: null })).toBe('70% of the fare');
    expect(earningText({ kind: 'FIXED_PLUS_KM', shareBps: null, fixedPaise: 20_000, perKmPaise: 1200 })).toBe('₹200.00 + ₹12.00/km');
  });
});
