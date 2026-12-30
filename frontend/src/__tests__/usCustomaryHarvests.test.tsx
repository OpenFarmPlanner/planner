import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Crop, HarvestPlanSuggestion, HarvestRecord, IndividualMoveAssessment, YieldComparisonSeason } from '../api/types';
import { BedCapacityBand } from '../components/gantt/BedCapacityBand';
import PageHelp from '../components/help/PageHelp';
import { HarvestDialog } from '../harvests/HarvestDialog';
import { HarvestRecords } from '../harvests/HarvestRecords';
import type { BedCapacityTimeline } from '../pages/bedCapacityIntervals';
import { IndividualMoveDialog } from '../pages/IndividualMoveDialog';
import { YieldComparisonSummaryPanel } from '../pages/YieldComparisonSummary';
import { YieldCropMatrix } from '../pages/YieldCropMatrix';
import { YieldSeasonChart } from '../pages/YieldSeasonChart';
import { YieldSeasonDetails } from '../pages/YieldSeasonDetails';
import { UsCustomaryProject } from './helpers/unitSystem';

const mocks = vi.hoisted(() => ({ list: vi.fn(), summary: vi.fn(), suggestions: vi.fn(), create: vi.fn(), patch: vi.fn() }));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return { ...actual, harvestAPI: { ...actual.harvestAPI, ...mocks } };
});

const crop = { id: 3, name: 'Karotte', default_harvest_unit: 'kg', average_harvest_piece_weight_g: 250 } as Crop;
const planSuggestion = (id: number): HarvestPlanSuggestion => ({
  id, bed_name: `Beet ${id}`, field_name: 'Feld', season_label: '2026', planting_date: null,
  harvest_start: null, harvest_end: null, area_sqm: '10.00',
});
const record = (changes: Partial<HarvestRecord> = {}): HarvestRecord => ({
  id: 1, crop: 3, crop_label: 'Karotte', date: '2026-06-08', quantity: '1.500', unit: 'kg', note: '',
  grams_per_unit: null, conversion_source: null, measured_kg: '1.5', estimated_kg: null,
  unallocated_quantity: '0', allocations: [{
    id: 2, planting_plan: 7, quantity: '1.500', bed_name: 'Beet 7', season_label: '2026',
    planting_date: '2026-04-09', harvested_area_sqm: '10.000', kilograms_per_harvested_sqm: '0.15',
  }], ...changes,
});

const renderUs = (ui: ReactElement) => render(<UsCustomaryProject><MemoryRouter>{ui}</MemoryRouter></UsCustomaryProject>);
const field = (name: string | RegExp) => screen.getByRole('textbox', { name });
const openDialog = (value: HarvestRecord | null = null) => renderUs(
  <HarvestDialog record={value} initialCrops={[crop]} initialDate="2026-06-08" onClose={() => undefined} onSaved={() => undefined}
    plan={value ? undefined : { id: 7, crop: 3, cropLabel: 'Karotte', label: 'Beet 7' }} />,
);
const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Speichern' }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue({ results: [] });
  mocks.summary.mockResolvedValue({ data: { quantities: [], measured_kg: null, estimated_kg: null, has_unconvertible_quantity: false } });
  mocks.suggestions.mockResolvedValue({ data: [7, 8, 9].map(planSuggestion) });
  mocks.create.mockResolvedValue({ data: { id: 99 } });
  mocks.patch.mockResolvedValue({ data: { id: 1 } });
});

describe('harvest dialog in a project with US units', () => {
  it('names lb and oz, saves lb in kg and the plan area unchanged', async () => {
    const user = userEvent.setup();
    openDialog();
    await user.click(screen.getByRole('combobox', { name: 'Einheit' }));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      'Pfund (lb)', 'Unzen (oz)', expect.any(String), expect.any(String),
    ]);
    await user.keyboard('{Escape}');
    await user.type(field('Erntemenge'), '3');
    await user.click(screen.getByRole('button', { name: 'Optionale Angaben ergänzen' }));
    await user.type(field('Beerntete Fläche (ft²)'), '107,64');
    await save(user);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      unit: 'kg', quantity: '1.36077711',
      allocations: [{ planting_plan: 7, quantity: '1.36077711', harvested_area_sqm: '10' }],
    })));
  });

  it('refuses a finer entry instead of rounding it', async () => {
    const user = userEvent.setup();
    openDialog();
    await user.type(field('Erntemenge'), '1,234');
    await save(user);
    expect(screen.getByText('Gib eine positive Menge mit bis zu zwei Nachkommastellen ein.')).toBeVisible();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('converts the average piece weight to oz and keeps the count', async () => {
    const user = userEvent.setup();
    openDialog();
    await user.click(screen.getByRole('combobox', { name: 'Einheit' }));
    await user.click(screen.getByRole('option', { name: /Stück/ }));
    await user.type(field('Erntemenge'), '4');
    await user.click(screen.getByRole('button', { name: 'Optionale Angaben ergänzen' }));
    const weight = field('Durchschnittsgewicht (oz je Stück)');
    expect(weight).toHaveValue('8,82');
    await user.clear(weight);
    await user.type(weight, '8');
    expect(screen.getByText(/2\slb/)).toBeVisible();
    await save(user);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      unit: 'piece', quantity: '4', grams_per_unit: '226.796',
    })));
  });

  it('keeps stored values whose shown number did not change', async () => {
    const user = userEvent.setup();
    openDialog(record());
    expect(field('Erntemenge')).toHaveValue('3,31');
    expect(field('Zugeordnete Menge')).toHaveValue('3,31');
    expect(field('Beerntete Fläche (ft²)')).toHaveValue('107,64');
    await user.type(field('Notiz (optional)'), 'x');
    await save(user);
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    expect(mocks.patch.mock.calls[0][1]).toEqual({ crop: 3, unit: 'kg', date: '2026-06-08', quantity: '1.5', note: 'x' });
  });

  it('shares 1.5 kg as 2 lb and 1.31 lb without a rounding error', async () => {
    const user = userEvent.setup();
    openDialog(record({ allocations: [
      { ...record().allocations[0], quantity: '0.500' }, { ...record().allocations[0], id: 3, planting_plan: 8, quantity: '0.500' },
    ] }));
    const [first, second] = screen.getAllByRole('textbox', { name: 'Zugeordnete Menge' });
    await user.clear(first);
    await user.type(first, '2');
    await user.clear(second);
    await user.type(second, '1,31');
    await save(user);
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const quantities = (mocks.patch.mock.calls[0][1].allocations as { quantity: string }[]).map(row => Number(row.quantity));
    expect(quantities[0]).toBe(0.90718474);
    expect(quantities[0] + quantities[1]).toBeCloseTo(1.5, 12);
  });
});

it('lists harvests in lb and oz and leaves pieces', async () => {
  mocks.list.mockResolvedValue({ results: [
    record(), record({ id: 2, quantity: '125', unit: 'g', allocations: [] }), record({ id: 3, quantity: '2', unit: 'piece', allocations: [] }),
  ] });
  mocks.summary.mockResolvedValue({ data: {
    quantities: [{ unit: 'kg', quantity: '1.36077711' }, { unit: 'piece', quantity: '2' }],
    measured_kg: '1.5', estimated_kg: null, has_unconvertible_quantity: false,
  } });
  renderUs(<HarvestRecords scope="overview" initialDate="2026-06-08" />);
  const items = await screen.findAllByRole('listitem');
  expect(items[0]).toHaveTextContent(/3,31\slb/);
  expect(items[1]).toHaveTextContent(/4,41\soz/);
  expect(items[2]).toHaveTextContent('2 Stück');
  expect(document.body).toHaveTextContent(/3\slb \+ 2 Stück/);
  expect(document.body.textContent).not.toMatch(/\bkg\b|m²/);
});

it('shows the yields of a plan in lb/ft²', async () => {
  mocks.list.mockResolvedValue({ results: [record()] });
  renderUs(<HarvestRecords scope="plan-7" planId={7} initialDate="2026-06-08" planTotals={{
    quantities: [{ unit: 'kg', quantity: '1.5' }], measured_kg: '1.5', estimated_kg: null,
    has_unconvertible_quantity: false, forecast_kg: null, forecast_percentage: null, actual_kg_per_sqm: '4.882',
  }} />);
  expect(await screen.findByRole('listitem')).toHaveTextContent('0,03 lb/ft²');
  expect(screen.getByText(/· 1 lb\/ft²/)).toBeVisible();
});

describe('yield comparison in a project with US units', () => {
  const season: YieldComparisonSeason = {
    id: 1, label: '2025', start_date: '2025-01-01', end_date: '2025-12-31',
    forecast_kg: '4.535924', forecast_kg_per_sqm: '4.882', forecast_plan_count: 1, expected_plan_count: 1,
    recorded: { quantities: [{ quantity: '1.36077711', unit: 'kg' }], measured_kg: '1.36077711', estimated_kg: null, has_unconvertible_quantity: false },
    unassigned: [], assigned_plan_count: 1, assigned_forecast_plan_count: 1,
    recorded_kg_per_plan_sqm: '0.004', recorded_kg_per_plan_sqm_estimated: false, comparable: true, losses: [], plan_dates: [],
    harvested_areas: [{ id: 1, date: '2025-06-12', plan_id: 3, bed_name: 'Beet 1', area_sqm: '23.22576', kg_per_sqm: '9.764', estimated: false }],
  };
  const summary = {
    planned_area_sqm: '23.22576', plans_without_area_count: 0, recorded_quantities: season.recorded.quantities,
    excluded_unassigned_records: 0, crop_count: 1, recorded_crop_count: 1,
  };

  it('ends the axis of the season chart at a round number of pounds', async () => {
    const user = userEvent.setup();
    renderUs(<YieldSeasonChart seasons={[season]} locale="de-DE" preferredUnit="kg" onUnitChange={() => undefined} />);
    // 4.535924 kg is 10.0000006 lb, which is still a 10 lb bar.
    const chart = screen.getByRole('figure', { name: 'Erntemengen nach Saison' });
    expect(chart).toHaveTextContent(/lb/);
    expect(within(chart).getAllByText(/^(10|5|0)$/).map(tick => tick.textContent)).toEqual(expect.arrayContaining(['10', '5', '0']));
    await user.hover(within(chart).getByRole('button', { name: /^Ertrag für 2025/ }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/10\slb.*3\slb/);
    expect(chart.textContent).not.toMatch(/\bkg\b/);
  });

  it('shows totals, rates and details in lb, ft² and lb/ft²', async () => {
    const user = userEvent.setup();
    renderUs(<>
      <YieldComparisonSummaryPanel seasonCount={1} locale="de-DE" summary={summary} />
      <YieldCropMatrix seasons={[season]} groups={[]} locale="de-DE" onOpen={() => undefined} crops={[{
        key: 'name:lauch', name: 'Lauch', crop_ids: [1], trend: null,
        rates: [{ season_id: 1, status: 'measured', value: '4.882', partial: false, below_resolution: false }],
      }]} />
      <YieldSeasonDetails cropName="Lauch" comparison={{ seasons: [season], crop_timing: {}, crop_yields: [], summary }} />
    </>);
    expect(screen.getByText('250 ft²')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Ertrag pro ft² nach Kultur' })).toBeVisible();
    expect(screen.getAllByText('1 lb/ft²').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/^< 0,01 lb\/ft²/)).toBeVisible();
    await user.click(screen.getByLabelText('Termine und Beobachtungen · 2025'));
    expect(screen.getByText(/Beet 1 · 250 ft² · 2 lb\/ft²/)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/\bkg\b|(?<!f)m²/);
  });
});

it('describes the capacity of a bed in ft²', async () => {
  const user = userEvent.setup();
  const timeline = {
    bedId: 1, name: 'Beet 1', intervals: [{
      startDay: 20600, endDayExclusive: 20630, status: 'partial', totalArea: 23.22576, freeArea: 18.580608,
      knownUsedArea: 4.645152, hasUnknownUsage: false, contributors: [], plans: [],
    }],
  } as unknown as BedCapacityTimeline;
  renderUs(<BedCapacityBand timeline={timeline} positionDate={date => date.getTime() / 86_400_000} onOpenDetails={() => undefined} />);
  await user.hover(document.querySelector('[data-capacity-start]')!);
  expect(await screen.findByText(/200 ft² frei von 250 ft² · 50 ft² belegt/)).toBeInTheDocument();
});

it('names harvests and losses that stop a move of plants in US units', () => {
  const fact = { id: 1, date: '2026-06-08', plan: 7, action: 'blocked' };
  renderUs(<IndividualMoveDialog onClose={() => undefined} assessment={{
    plan: 7, crop: 'Lauch', source: 'Beet 1', destinations: ['Beet 2'], moved: 1, total: 4, records: [
      { ...fact, key: 'h', kind: 'harvest', quantity: '1.36077711', unit: 'kg', area_sqm: '4.645152' },
      { ...fact, key: 'l', kind: 'loss', loss_type: 'partial', cause: 'frost', quantity: '0.9290304', unit: 'sqm' },
    ],
  } as unknown as IndividualMoveAssessment} />);
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent(/3\slb · Beerntete Fläche \(ft²\) · 50/);
  expect(dialog).toHaveTextContent(/10\sft²/);
});

it('names the units of the project in the page help of the yield overview', async () => {
  const user = userEvent.setup();
  renderUs(<PageHelp pageKey="yieldOverview" />);
  await user.click(screen.getByRole('button'));
  expect(document.body).toHaveTextContent(/ft²/);
  expect(document.body.textContent).not.toMatch(/\{\{|\bkg\b|(?<!f)m²/);
});
