import { describe, expect, it } from 'vitest';

import { fitAllocations, readAmount, type AmountKind } from '../harvests/harvestAmounts';
import type { Measurements } from '../utils/measurements';
import { testMeasurements } from './helpers/measurements';

const metric = testMeasurements('metric', 'en-US');
const us = testMeasurements('us_customary', 'en-US');
const MAX = 999999999.999;

const amount = (text: string, kind: AmountKind, measurements: Measurements) => {
  const entered = readAmount(text, MAX, kind, measurements);
  expect(entered.valid).toBe(true);
  return entered.value!;
};
/** Fits entered shares into an entered harvest. */
const fitEntered = (total: string, shares: string[], kind: AmountKind, measurements: Measurements) => (
  fitAllocations(amount(total, kind, measurements), shares.map(share => (
    { value: amount(share, kind, measurements), edited: true }
  )), kind, measurements)
);

describe('entered harvest amounts', () => {
  it('converts lb and oz and leaves pieces and metric numbers as typed', () => {
    expect(readAmount('3', MAX, 'weight', us)).toEqual({ value: 1.36077711, valid: true });
    expect(readAmount('0.125', MAX, 'smallHarvestWeight', us)).toEqual({ value: 3.543690390625, valid: true });
    expect(readAmount('3', MAX, null, us)).toEqual({ value: 3, valid: true });
    expect(readAmount('3', MAX, 'weight', metric)).toEqual({ value: 3, valid: true });
    expect(readAmount('1.234', MAX, 'weight', metric)).toEqual({ value: 1.234, valid: true });
  });

  it.each([
    ['', 'weight', us], ['x', 'weight', us], ['0', 'weight', us], ['-1', 'weight', us],
    ['1.234', 'weight', us], ['0.126', 'smallHarvestWeight', us], ['1.2345', null, us],
    ['1.2345', 'weight', metric], ['1000000000', 'weight', metric],
  ] as const)('refuses %j as %s', (text, kind, measurements) => {
    expect(readAmount(text, MAX, kind, measurements).valid).toBe(false);
  });

  it('keeps a known amount that reads like the text', () => {
    expect(readAmount('3.31', MAX, 'weight', us, ['1.500'])).toEqual({ value: 1.5, valid: true });
    expect(readAmount('3.310', MAX, 'weight', us, ['1.500'])).toEqual({ value: 1.5, valid: true });
    expect(readAmount('3.32', MAX, 'weight', us, ['1.500']).value).toBe(1.5059266684);
    expect(readAmount('107.64', MAX, 'area', us, [null, 10])).toEqual({ value: 10, valid: true });
    // Entered as 1 lb while the project had US units.
    expect(readAmount('0.453592', MAX, 'weight', metric, ['0.45359237'])).toEqual({ value: 0.45359237, valid: true });
  });
});

describe('shares of a harvest', () => {
  it.each([
    ['3', ['1', '1', '1'], 'weight', us],
    ['3', ['1', '1', '1'], 'smallHarvestWeight', us],
    ['0.3', ['0.1', '0.1', '0.1'], 'weight', us],
    ['0.375', ['0.125', '0.125', '0.125'], 'smallHarvestWeight', us],
    ['0.3', ['0.1', '0.1', '0.1'], 'weight', metric],
    ['3', ['1', '1', '1'], null, us],
  ] as const)('%s is exactly filled by %j', (total, shares, kind, measurements) => {
    const fit = fitEntered(total, [...shares], kind, measurements);
    expect(fit).toMatchObject({ remaining: 0, overAllocated: false });
    expect(fit.amounts).toEqual(shares.map(share => String(amount(share, kind, measurements))));
  });

  it('never exceeds the harvest for hundredths of a pound', () => {
    for (let cents = 3; cents <= 1500; cents += 7) {
      const first = Math.floor(cents / 3);
      const shares = [first, first, cents - 2 * first].map(share => String(share / 100));
      expect(fitEntered(String(cents / 100), shares, 'weight', us)).toMatchObject({ remaining: 0, overAllocated: false });
    }
  });

  it('reports a difference the user can read', () => {
    expect(fitEntered('3', ['1', '1.01', '1'], 'weight', us).overAllocated).toBe(true);
    expect(fitEntered('3', ['1', '1'], 'weight', us)).toMatchObject({ overAllocated: false, remaining: 0.45359237 });
    expect(fitEntered('1', ['1.001'], 'weight', metric)).toMatchObject({ overAllocated: true, remaining: -0.001 });
    expect(fitEntered('1', ['0.999'], 'weight', metric)).toMatchObject({ overAllocated: false, remaining: 0.001 });
  });

  it('puts the rounding of a metric harvest on an entered share', () => {
    // 1.5 kg reads 3.31 lb, which is 1.5014 kg.
    const share = { value: amount('3.31', 'weight', us), edited: true };
    expect(fitAllocations(1.5, [share], 'weight', us)).toEqual({
      amounts: ['1.5'], assigned: 1.5, remaining: 0, overAllocated: false,
    });
    const part = { value: amount('2', 'weight', us), edited: true };
    const rest = { value: amount('1.31', 'weight', us), edited: true };
    const fit = fitAllocations(1.5, [part, rest], 'weight', us);
    expect(fit).toMatchObject({ remaining: 0, overAllocated: false });
    expect(fit.amounts.map(value => us.toDisplay(Number(value), 'weight'))).toEqual([2, 1.31]);
  });

  it('leaves stored shares alone when they already fit', () => {
    const stored = [0.5, 0.5, 0.5].map(value => ({ value, edited: false }));
    expect(fitAllocations(1.5, stored, 'weight', us)).toMatchObject({ amounts: ['0.5', '0.5', '0.5'], remaining: 0 });
    expect(fitAllocations(1.6, stored, 'weight', us)).toMatchObject({ amounts: ['0.5', '0.5', '0.5'], remaining: 0.1 });
  });

  it('fits stored shares into an edited total that reads the same', () => {
    // Shares of 1 lb each that were stored in kg with three decimals.
    const stored = [0.454, 0.454, 0.454].map(value => ({ value, edited: false }));
    const fit = fitAllocations(amount('3', 'weight', us), stored, 'weight', us);
    expect(fit).toMatchObject({ remaining: 0, overAllocated: false });
    expect(fit.amounts.map(value => us.toDisplay(Number(value), 'weight'))).toEqual([1, 1, 1]);
  });

  it('has room for the largest amounts', () => {
    expect(fitAllocations(MAX, [{ value: MAX, edited: true }], 'weight', metric)).toMatchObject({
      amounts: [String(MAX)], remaining: 0, overAllocated: false,
    });
    expect(fitAllocations(0, [], 'weight', metric)).toMatchObject({ assigned: 0, remaining: 0, overAllocated: false });
  });
});
