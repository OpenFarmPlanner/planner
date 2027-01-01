import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { YieldComparisonFilterOptions, YieldComparisonFilters, YieldComparisonSeason } from '../api/types';
import i18n from '../i18n';
import { YieldComparisonFilterBar } from '../pages/YieldComparisonFilterBar';
import { YieldComparisonResults } from '../pages/YieldComparisonResults';
import { YieldComparisonSummaryPanel } from '../pages/YieldComparisonSummary';
import { YieldCropMatrix } from '../pages/YieldCropMatrix';
import { YieldSeasonDetails } from '../pages/YieldSeasonDetails';
import { DEFAULT_YIELD_COMPARISON_FILTERS, groupYieldComparisonCrops } from '../pages/yieldComparisonFilters';
import { yieldChartScale, yieldChartSeries, yieldChartUnits } from '../pages/yieldSeasonChartData';

const missing: YieldComparisonSeason = {
  id: 1, label: '24/25', start_date: '2024-09-01', end_date: '2025-08-31',
  forecast_kg: null, forecast_kg_per_sqm: null, forecast_plan_count: 0, expected_plan_count: 0,
  recorded: { quantities: [], measured_kg: null, estimated_kg: null, has_unconvertible_quantity: false },
  unassigned: [], assigned_plan_count: 0, assigned_forecast_plan_count: 0,
  recorded_kg_per_plan_sqm: null, recorded_kg_per_plan_sqm_estimated: false, comparable: false,
  harvested_areas: [], losses: [], plan_dates: [],
};

it('groups yield filters by species and falls back to the name for unlinked crops', () => {
  const group = (id: number, culture: string, species: number | null, variety = '') => ({
    id, culture, name: culture, crop_species: species, culture_label: null, variety, search_names: [],
  });
  const groups = groupYieldComparisonCrops([
    group(1, 'General squash', 10),
    group(2, 'Squash', 10, 'Delicata'),
    group(3, 'Squash', 12),
    group(4, 'Leek', null),
    group(5, 'leek', null, 'Winter'),
  ], 'en');
  expect(groups).toHaveLength(3);
  expect(groups.find(option => option.cropIds.includes(1))?.cropIds).toEqual([1, 2]);
  expect(groups.find(option => option.cropIds.includes(3))?.cropIds).toEqual([3]);
  expect(groups.find(option => option.cropIds.includes(4))?.cropIds).toEqual([4, 5]);
});

it('distinguishes a missing harvest from an explicit recorded zero in the table', () => {
  const zero: YieldComparisonSeason = {
    ...missing, id: 2, label: '25/26', start_date: '2025-09-01', end_date: '2026-08-31',
    recorded: { ...missing.recorded, quantities: [{ quantity: '0', unit: 'kg' }], measured_kg: '0' },
  };
  render(<MemoryRouter><YieldComparisonResults cropName="Lauch" preferredUnit="kg" onChartUnitChange={() => undefined}
    groups={[]} loadCropComparison={() => Promise.reject(new Error('Unexpected detail load'))} comparison={{
    crop_timing: {}, seasons: [zero, missing], crop_yields: [], summary: {
      planned_area_sqm: null, plans_without_area_count: 0,
      recorded_quantities: [{ quantity: '0', unit: 'kg' }],
      excluded_unassigned_records: 0, crop_count: 1, recorded_crop_count: 1,
    },
  }} /></MemoryRouter>);

  const table = screen.getByRole('table', { name: 'Lauch' });
  const rows = within(table).getAllByRole('row');
  expect(within(rows[1]).getByText('0 kg')).toBeVisible();
  expect(within(rows[1]).getByText('Null erfasst')).toBeVisible();
  expect(within(rows[2]).getByText('Nicht erfasst')).toBeVisible();
  expect(within(rows[2]).queryByText('0 kg')).not.toBeInTheDocument();
  expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', '1 von 1');
  expect(screen.getAllByText('Null erfasst')).toHaveLength(2);
  const chart = screen.getByRole('figure', { name: 'Erntemengen nach Saison' });
  expect(within(chart).getByRole('button', { name: /^Ertrag für 25\/26/ })).toHaveTextContent('0');
  expect(within(chart).getByRole('button', { name: /^Ertrag für 24\/25/ })).not.toHaveTextContent('0');
});

it('separates kg, pieces, and bunches and retains partial, missing, and measured-zero values', () => {
  const mixed: YieldComparisonSeason = {
    ...missing, id: 2, label: '25/26', start_date: '2025-09-01', end_date: '2026-08-31',
    forecast_kg: '12', forecast_plan_count: 1, expected_plan_count: 2, assigned_forecast_plan_count: 1,
    excluded_unassigned_records: 1,
    recorded: {
      ...missing.recorded, measured_kg: '0', estimated_kg: '1.5',
      quantities: [{ quantity: '0', unit: 'kg' }, { quantity: '8', unit: 'piece' }, { quantity: '2', unit: 'bunch' }],
    },
  };
  const countOnly: YieldComparisonSeason = {
    ...missing, id: 3, label: '26/27', start_date: '2026-09-01', end_date: '2027-08-31',
    recorded: { ...missing.recorded, estimated_kg: '10', quantities: [{ quantity: '9', unit: 'piece' }] },
  };
  expect(yieldChartUnits([missing])).toEqual([]);
  expect(yieldChartUnits([countOnly])).toEqual(['piece']);
  expect(yieldChartUnits([mixed, missing, countOnly])).toEqual(['kg', 'piece', 'bunch']);
  expect(yieldChartSeries(mixed, 'kg')).toEqual([
    { kind: 'forecast', value: '12', partial: true }, { kind: 'recorded', value: '0', partial: true },
  ]);
  expect(yieldChartSeries(countOnly, 'kg')[1].value).toBeNull();
  expect(yieldChartSeries(mixed, 'bunch')).toEqual([{ kind: 'recorded', value: '2', partial: true }]);
  const pieces = [mixed, missing, countOnly].map(row => yieldChartSeries(row, 'piece'));
  expect(pieces.flat().map(series => series.value)).toEqual(['8', null, '9']);
  expect(yieldChartScale(pieces)).toBe(10);
});

it('shows a measured zero and a missing matrix cell without inventing a trend', () => {
  const current = { ...missing, id: 2, label: '25/26' };
  render(<YieldCropMatrix crops={[{
    key: 'name:lauch', name: 'Lauch', crop_ids: [1], trend: null,
    rates: [
      { season_id: 1, status: 'missing', value: null, partial: false, below_resolution: false },
      { season_id: 2, status: 'measured', value: '0', partial: false, below_resolution: false },
    ],
  }]} seasons={[missing, current]} groups={[]} locale="de-DE" onOpen={() => undefined} />);
  const cells = within(screen.getByRole('row', { name: /^Lauch/ })).getAllByRole('cell');
  expect(within(cells[0]).getByText('Nicht erfasst')).toBeInTheDocument();
  expect(within(cells[1]).getByText('0 kg/m²')).toBeVisible();
  expect(within(cells[2]).getByText('Keine vergleichbare Entwicklung')).toBeInTheDocument();
});

it.each([
  ['de-DE', '11,37', '< 0,01'], ['en-US', '11.37', '< 0.01'],
])('formats rate cells without equating small yields with zero in %s', (locale, rounded, small) => {
  const seasons = [missing, { ...missing, id: 2, label: '25/26' }, { ...missing, id: 3, label: '26/27' }];
  render(<YieldCropMatrix crops={[{
    key: 'name:lauch', name: 'Lauch', crop_ids: [1], trend: null,
    rates: [
      { season_id: 1, status: 'measured', value: '11.3691', partial: false, below_resolution: false },
      { season_id: 2, status: 'measured', value: '0.004', partial: false, below_resolution: false },
      { season_id: 3, status: 'measured', value: '0', partial: false, below_resolution: true },
    ],
  }]} seasons={seasons} groups={[]} locale={locale} onOpen={() => undefined} />);

  const cells = within(screen.getByRole('row', { name: /^Lauch/ })).getAllByRole('cell');
  expect(cells[0]).toHaveTextContent(`${rounded} kg/m²`);
  expect(cells[1]).toHaveTextContent(`${small} kg/m²`);
  expect(cells[2]).toHaveTextContent(`${small} kg/m²`);
});

it('formats forecast, recorded and harvested-area rates in the season details', async () => {
  const user = userEvent.setup();
  const row: YieldComparisonSeason = {
    ...missing,
    forecast_kg: '43.123456',
    forecast_kg_per_sqm: '11.362988',
    recorded_kg_per_plan_sqm: '0.004',
    recorded_kg_per_plan_sqm_estimated: true,
    recorded: { ...missing.recorded, quantities: [{ quantity: '12', unit: 'piece' }] },
    harvested_areas: [
      { id: 1, date: '2025-01-12', plan_id: 3, bed_name: 'Beet 1', area_sqm: '12.34567', kg_per_sqm: '2.506', estimated: true },
      { id: 2, date: '2025-01-13', plan_id: 4, bed_name: 'Beet 2', area_sqm: '3', kg_per_sqm: null, estimated: false },
    ],
  };
  render(<MemoryRouter><YieldSeasonDetails cropName="Lauch" comparison={{
    seasons: [row], crop_timing: {}, crop_yields: [], summary: {
      planned_area_sqm: null, plans_without_area_count: 0, recorded_quantities: row.recorded.quantities,
      excluded_unassigned_records: 0, crop_count: 1, recorded_crop_count: 1,
    },
  }} /></MemoryRouter>);

  expect(screen.getByText('11,36 kg/m²')).toBeVisible();
  expect(screen.getByText(/^< 0,01 kg\/m² geschätzt/)).toBeVisible();
  expect(screen.getByText(/^43,123456\s+kg$/)).toBeVisible();
  expect(screen.getByText('12 Stück')).toBeVisible();

  await user.click(screen.getByLabelText('Termine und Beobachtungen · 24/25'));
  expect(screen.getByText(/Beet 1 · 12,34567 m² · 2,51 kg\/m² geschätzt/)).toBeVisible();
  expect(screen.getByText(/Beet 2 · 3 m² · Kein Gewicht verfügbar/)).toBeVisible();
});

it('shows partial scope, keeps harvest units separate, and reports an empty selection', () => {
  const { rerender } = render(<YieldComparisonSummaryPanel seasonCount={2} locale="de-DE" summary={{
    planned_area_sqm: '19.5', plans_without_area_count: 1,
    recorded_quantities: [{ quantity: '4.8', unit: 'kg' }, { quantity: '5', unit: 'piece' }],
    excluded_unassigned_records: 2, crop_count: 3, recorded_crop_count: 2,
  }} />);

  expect(screen.getByText('19,5 m²')).toBeVisible();
  expect(screen.getByText('Summe aus 2 Saisonen')).toBeVisible();
  expect(screen.getByText('1 Anbauplan ohne Flächenangabe')).toBeVisible();
  expect(screen.getByText('4,8 kg + 5 Stück')).toBeVisible();
  expect(screen.getByText('Anteile ohne Flächenzuordnung ausgeblendet (2 Ernten)')).toBeVisible();
  expect(screen.getByText('2 von 3')).toBeVisible();
  expect(screen.getByRole('meter', { name: 'Kulturen mit erfasster Ernte' })).toHaveAttribute('aria-valuetext', '2 von 3');

  rerender(<YieldComparisonSummaryPanel seasonCount={1} locale="de-DE" summary={{
    planned_area_sqm: null, plans_without_area_count: 0, recorded_quantities: [],
    excluded_unassigned_records: 2, crop_count: 0, recorded_crop_count: 0,
  }} />);
  expect(screen.getByText('Nicht verfügbar')).toBeVisible();
  expect(screen.getByText('Nicht erfasst')).toBeVisible();
  expect(screen.getByText('Keine Kulturen im Filterbereich')).toBeVisible();
  expect(screen.queryByRole('meter')).not.toBeInTheDocument();
});

describe('YieldComparisonFilterBar mobile sheet (#2215)', () => {
  const originalMatchMedia = window.matchMedia;

  const setCompactViewport = (compact: boolean): void => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: compact && (query.includes('max-width:599.95px') || query.includes('max-width: 599.95px')),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  };

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it('keeps Seasons directly accessible, tracks only data filters in the badge, and preserves Seasons on reset', async () => {
    setCompactViewport(true);
    const user = userEvent.setup();
    const options: YieldComparisonFilterOptions = {
      crops: [
        { id: 1, culture: 'Tomate', name: 'Tomate', crop_species: 10, culture_label: null, variety: '', search_names: ['Tomate'] },
        { id: 2, culture: 'Tomate', name: 'Tomate (Roma)', crop_species: 10, culture_label: null, variety: 'Roma', search_names: ['Tomate', 'Roma'] },
      ],
      locations: [{ id: 10, name: 'Hofgarten' }],
      fields: [{ id: 20, name: 'Feld A', location_id: 10 }],
      beds: [{ id: 30, name: 'Beet 1', field_id: 20 }],
    };
    const groups = groupYieldComparisonCrops(options.crops, 'de');

    function Harness() {
      const [filters, setFilters] = useState<YieldComparisonFilters>(DEFAULT_YIELD_COMPARISON_FILTERS);
      const selected = groups.filter(group => filters.cropKeys.includes(group.key));
      return (
        <YieldComparisonFilterBar
          options={options}
          groups={groups}
          selected={selected}
          filters={filters}
          onChange={setFilters}
        />
      );
    }

    render(<Harness />);

    const filterButton = screen.getByRole('button', { name: 'Filter' });
    const seasonSelect = screen.getByRole('combobox', { name: 'Saisonen' });
    expect(seasonSelect).toHaveTextContent('Letzte 3 Saisonen');
    expect(screen.queryByRole('combobox', { name: 'Standort' })).not.toBeInTheDocument();

    // Changing the timeframe selector must not count as an active data filter.
    await user.click(seasonSelect);
    await user.click(await screen.findByRole('option', { name: 'Alle Saisonen', exact: true }));
    expect(seasonSelect).toHaveTextContent('Alle Saisonen');
    expect(filterButton).toHaveAccessibleName('Filter');

    // Open filter sheet and select Location + Variety.
    await user.click(filterButton);
    const dialog = await screen.findByRole('dialog', { name: 'Filter' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Standort' }));
    await user.click(await screen.findByRole('option', { name: 'Hofgarten', exact: true }));
    expect(filterButton).toHaveAccessibleName('Filter (1)');

    await user.click(within(dialog).getByRole('combobox', { name: 'Sorte' }));
    await user.click(await screen.findByRole('option', { name: 'Tomate (Roma)', exact: true }));
    expect(filterButton).toHaveAccessibleName('Filter (2)');

    // Resetting clears data filters while preserving the Seasons selector.
    await user.click(within(dialog).getByRole('button', { name: 'Filter zurücksetzen' }));
    expect(filterButton).toHaveAccessibleName('Filter');
    expect(seasonSelect).toHaveTextContent('Alle Saisonen');

    // Browser Back closes the filter sheet.
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('clears all data filters from the desktop filter row and keeps the season window', async () => {
    setCompactViewport(false);
    const user = userEvent.setup();
    const options: YieldComparisonFilterOptions = {
      crops: [{ id: 2, culture: 'Tomate', name: 'Tomate (Roma)', crop_species: 10, culture_label: null, variety: 'Roma', search_names: ['Tomate'] }],
      locations: [{ id: 10, name: 'Hofgarten' }],
      fields: [{ id: 20, name: 'Feld A', location_id: 10 }],
      beds: [{ id: 30, name: 'Beet 1', field_id: 20 }],
    };
    const groups = groupYieldComparisonCrops(options.crops, 'de');
    let current = DEFAULT_YIELD_COMPARISON_FILTERS;

    function Harness() {
      const [filters, setFilters] = useState<YieldComparisonFilters>({
        cropKeys: [groups[0].key], varietyId: 2, locationId: 10, fieldId: 20, bedId: 30, seasonWindow: '5',
      });
      current = filters;
      return (
        <YieldComparisonFilterBar options={options} groups={groups}
          selected={groups.filter(group => filters.cropKeys.includes(group.key))}
          filters={filters} onChange={setFilters} />
      );
    }

    render(<Harness />);

    // "More filters" starts open here and has no partial reset of its own any more.
    expect(screen.queryByRole('button', { name: 'Zurücksetzen' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));

    expect(current).toEqual({ ...DEFAULT_YIELD_COMPARISON_FILTERS, seasonWindow: '5' });
    // The season window alone is not a filter to reset.
    expect(screen.queryByRole('button', { name: 'Filter zurücksetzen' })).not.toBeInTheDocument();
  });

  it('keeps comparison crop chips single-line with +N across focus and blur on desktop and mobile (#2953)', async () => {
    const user = userEvent.setup();
    const options: YieldComparisonFilterOptions = {
      crops: [
        { id: 1, culture: 'Kohlrabi', name: 'Kohlrabi', crop_species: 1, culture_label: null, variety: '', search_names: ['Kohlrabi'] },
        { id: 2, culture: 'Pflücksalat', name: 'Pflücksalat', crop_species: 2, culture_label: null, variety: '', search_names: ['Pflücksalat'] },
        { id: 3, culture: 'Zucchini', name: 'Zucchini', crop_species: 3, culture_label: null, variety: '', search_names: ['Zucchini'] },
      ],
      locations: [],
      fields: [],
      beds: [],
    };
    const groups = groupYieldComparisonCrops(options.crops, 'de');

    function Harness() {
      const [filters, setFilters] = useState<YieldComparisonFilters>(DEFAULT_YIELD_COMPARISON_FILTERS);
      const selected = groups.filter(group => filters.cropKeys.includes(group.key));
      return (
        <YieldComparisonFilterBar
          options={options}
          groups={groups}
          selected={selected}
          filters={filters}
          onChange={setFilters}
        />
      );
    }

    setCompactViewport(false);
    const { unmount } = render(<Harness />);
    const desktopCrops = screen.getByRole('combobox', { name: 'Kultur', exact: true });
    await user.click(desktopCrops);
    await user.click(await screen.findByRole('option', { name: 'Kohlrabi', exact: true }));
    await user.click(await screen.findByRole('option', { name: 'Pflücksalat', exact: true }));
    await user.keyboard('{Escape}');

    const desktopRoot = desktopCrops.closest('.MuiAutocomplete-root') as HTMLElement;
    const desktopInputRoot = desktopRoot.querySelector('.MuiAutocomplete-inputRoot') as HTMLElement;
    expect(desktopCrops).toHaveFocus();
    expect(desktopRoot.querySelectorAll('.MuiChip-root')).toHaveLength(1);
    expect(desktopRoot).toHaveTextContent('+1');
    expect(desktopInputRoot).toHaveStyle({ flexWrap: 'nowrap' });

    await user.tab();
    expect(desktopCrops).not.toHaveFocus();
    expect(desktopRoot.querySelectorAll('.MuiChip-root')).toHaveLength(1);
    expect(desktopRoot).toHaveTextContent('+1');
    expect(desktopInputRoot).toHaveStyle({ flexWrap: 'nowrap' });
    unmount();

    setCompactViewport(true);
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Filter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filter' });
    const mobileCrops = within(dialog).getByRole('combobox', { name: 'Kultur', exact: true });
    await user.click(mobileCrops);
    await user.click(await screen.findByRole('option', { name: 'Kohlrabi', exact: true }));
    await user.click(await screen.findByRole('option', { name: 'Pflücksalat', exact: true }));
    await user.click(await screen.findByRole('option', { name: 'Zucchini', exact: true }));
    await user.keyboard('{Escape}');

    const mobileRoot = mobileCrops.closest('.MuiAutocomplete-root') as HTMLElement;
    const mobileInputRoot = mobileRoot.querySelector('.MuiAutocomplete-inputRoot') as HTMLElement;
    expect(mobileCrops).toHaveFocus();
    expect(mobileRoot.querySelectorAll('.MuiChip-root')).toHaveLength(2);
    expect(mobileRoot).toHaveTextContent('+1');
    expect(mobileInputRoot).toHaveStyle({ flexWrap: 'nowrap' });

    await user.tab();
    expect(mobileCrops).not.toHaveFocus();
    expect(mobileRoot.querySelectorAll('.MuiChip-root')).toHaveLength(2);
    expect(mobileRoot).toHaveTextContent('+1');
    expect(mobileInputRoot).toHaveStyle({ flexWrap: 'nowrap' });
  });
});

describe('YieldSeasonDetails mobile header wrapping (#2181)', () => {
  const originalLanguage = i18n.resolvedLanguage ?? i18n.language;

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage(originalLanguage);
  });

  const collectCss = () => Array.from(document.styleSheets)
    .flatMap(sheet => {
      try {
        return Array.from(sheet.cssRules, rule => rule.cssText);
      } catch {
        return [];
      }
    });

  it.each([
    ['de', 'Saison', 'Ertragsprognose', 'Erntemenge'],
    ['en', 'Season', 'Forecast yield', 'Harvested quantity'],
    ['es', 'Temporada', 'Rendimiento previsto', 'Cantidad cosechada'],
    ['fr', 'Saison', 'Rendement prévisionnel', 'Quantité récoltée'],
    ['it', 'Stagione', 'Resa prevista', 'Quantità raccolta'],
    ['nl', 'Seizoen', 'Opbrengstprognose', 'Geoogste hoeveelheid'],
    ['pt', 'Época', 'Rendimento previsto', 'Quantidade colhida'],
    ['sv', 'Säsong', 'Beräknad avkastning', 'Skördad mängd'],
  ])('keeps whole-word header wrapping and responsive phone column widths in %s', async (lang, season, forecast, recorded) => {
    await i18n.changeLanguage(lang);
    render(<MemoryRouter><YieldSeasonDetails cropName="All" comparison={{
      seasons: [missing], crop_timing: {}, crop_yields: [], summary: {
        planned_area_sqm: null, plans_without_area_count: 0, recorded_quantities: [],
        excluded_unassigned_records: 0, crop_count: 1, recorded_crop_count: 0,
      },
    }} /></MemoryRouter>);

    const headers = screen.getAllByRole('columnheader');
    expect(headers.map(th => th.textContent)).toEqual([season, forecast, recorded]);
    for (const th of headers) {
      const style = getComputedStyle(th);
      expect(style.overflowWrap).toBe('break-word');
      expect(style.hyphens).toBe('auto');
    }

    const css = collectCss().join('\n');
    expect(css).toContain('width: 26%');
    expect(css).toContain('width: 42%');
    expect(css).toMatch(/@media \(max-width:\s*599\.95px\)[\s\S]*font-size:\s*0\.75rem/);
    expect(css).toMatch(/@media \(min-width:\s*600px\)[\s\S]*width:\s*24%/);
    expect(css).toMatch(/@media \(min-width:\s*600px\)[\s\S]*width:\s*33%/);
  });
});

