import { describe, expect, it } from 'vitest';
import i18n from '../i18n/config';
import {
  formatExpectedHarvest,
  formatExpectedHarvestBlockers,
  formatHarvestQuantity,
  formatHarvestTotals,
  formatYieldPerAreaValue,
  getExpectedHarvestSortValue,
} from '../harvests/harvestDisplay';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';

describe('harvest quantities', () => {
  it.each([
    ['de', '1 Stück', '2 Stück', '1 Bund', '2 Bunde'],
    ['en', '1 piece', '2 pieces', '1 bunch', '2 bunches'],
    ['es', '1 pieza', '2 piezas', '1 manojo', '2 manojos'],
    ['fr', '1 pièce', '2 pièces', '1 botte', '2 bottes'],
    ['it', '1 pezzo', '2 pezzi', '1 mazzo', '2 mazzi'],
    ['pt', '1 unidade', '2 unidades', '1 molho', '2 molhos'],
    ['nl', '1 stuk', '2 stuks', '1 bos', '2 bossen'],
  ])('formats count and bundle units in %s', async (language, piece, pieces, bunch, bunches) => {
    await i18n.loadLanguages(language);
    const t = i18n.getFixedT(language, 'harvests');
    const locale = resolveLocaleFromLanguage(language);
    expect(formatHarvestQuantity('1', 'piece', locale, t)).toBe(piece);
    expect(formatHarvestQuantity('2', 'piece', locale, t)).toBe(pieces);
    expect(formatHarvestQuantity('1', 'bunch', locale, t)).toBe(bunch);
    expect(formatHarvestQuantity('2', 'bunch', locale, t)).toBe(bunches);
    expect(formatHarvestQuantity('1.125', 'kg', locale, t)).toMatch(/^1[.,]125\s*kg$/);
    expect(formatHarvestQuantity('125', 'g', locale, t)).toMatch(/^125\s*g$/);
    expect(formatHarvestTotals([
      { unit: 'kg', quantity: '1.125' }, { unit: 'piece', quantity: '2' },
    ], locale, t)).toBe(`${formatHarvestQuantity('1.125', 'kg', locale, t)} + ${pieces}`);
    expect(formatHarvestTotals([], locale, t)).toBe('');
  });
});

describe('expected harvest display helpers', () => {
  it('formats quantities, suppresses values when blockers exist, and sorts by kilograms', async () => {
    await i18n.loadLanguages('de');
    await i18n.loadLanguages('en');
    const tHarvestEn = i18n.getFixedT('en', 'harvests');
    const tYieldDe = i18n.getFixedT('de', 'yieldOverview');

    expect(formatExpectedHarvest(
      { quantity: '100', unit: 'piece', kilograms: '40', blockers: [] }, 'en-US', tHarvestEn,
    )).toBe('100 pieces');
    expect(formatExpectedHarvest(
      { quantity: '40000', unit: 'g', kilograms: '40', blockers: [] }, 'en-US', tHarvestEn,
    )).toBe('40,000 g');
    expect(formatExpectedHarvest(
      { quantity: '0', unit: 'kg', kilograms: '0', blockers: ['missing_yield_rate'] }, 'en-US', tHarvestEn,
    )).toBeNull();
    expect(formatExpectedHarvestBlockers(
      { quantity: null, unit: null, kilograms: null, blockers: ['missing_yield_rate', 'missing_area'] }, tYieldDe,
    )).toBe('Erwarteter Ertrag fehlt oder ist ungültig · Anbaufläche fehlt oder ist ungültig');
    expect(getExpectedHarvestSortValue(
      { quantity: '500', unit: 'g', kilograms: '0.5', blockers: [] },
    )).toBe(0.5);
    expect(getExpectedHarvestSortValue(
      { quantity: null, unit: null, kilograms: null, blockers: ['missing_crop'] },
    )).toBeNull();
  });
});

it.each([
  ['de', ','], ['en', '.'], ['es', ','], ['fr', ','], ['it', ','], ['pt', ','], ['nl', ','],
])('rounds yield per square metre to two places in %s', (language, decimal) => {
  const locale = resolveLocaleFromLanguage(language);
  expect(formatYieldPerAreaValue('11.362988', locale)).toBe(`11${decimal}36`);
  expect(formatYieldPerAreaValue('2.506', locale)).toBe(`2${decimal}51`);
  expect(formatYieldPerAreaValue('2.5', locale)).toBe(`2${decimal}5`);
  expect(formatYieldPerAreaValue(3, locale)).toBe('3');
  expect(formatYieldPerAreaValue('0', locale)).toBe('0');
  expect(formatYieldPerAreaValue('0.005', locale)).toBe(`0${decimal}01`);
  expect(formatYieldPerAreaValue('0.0049', locale)).toBe(`< 0${decimal}01`);
  expect(formatYieldPerAreaValue('0', locale, true)).toBe(`< 0${decimal}01`);
});
