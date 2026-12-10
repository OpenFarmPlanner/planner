import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Crop, HarvestRecord, PlanActualHarvest } from '../api/types';
import { HarvestRecords } from '../harvests/HarvestRecords';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  summary: vi.fn(),
  suggestions: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  listAllCrops: vi.fn(),
}));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, listAll: mocks.listAllCrops },
    harvestAPI: {
      ...actual.harvestAPI,
      list: mocks.list,
      summary: mocks.summary,
      suggestions: mocks.suggestions,
      create: mocks.create,
      patch: mocks.patch,
    },
  };
});

const kgCrop = {
  id: 3,
  name: 'Karotte',
  default_harvest_unit: 'kg',
} as Crop;

const pieceCrop = {
  id: 4,
  name: 'Zucchini',
  default_harvest_unit: 'piece',
  average_harvest_piece_weight_g: 250,
} as Crop;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.summary.mockResolvedValue({ data: { quantities: [], measured_kg: null, estimated_kg: null, has_unconvertible_quantity: false } });
  mocks.suggestions.mockResolvedValue({ data: [] });
  mocks.create.mockResolvedValue({ data: { id: 99 } });
  mocks.patch.mockResolvedValue({ data: { id: 1 } });
  mocks.listAllCrops.mockResolvedValue({ results: [kgCrop, pieceCrop] });
});

it('rounds plan and allocation yields while keeping missing area yields and recorded units distinct', async () => {
  const harvest: HarvestRecord = {
    id: 1, crop: 3, crop_label: 'Lauch', date: '2026-06-08', quantity: '2', unit: 'piece', note: '',
    grams_per_unit: '20', conversion_source: 'manual', measured_kg: null, estimated_kg: '0.04',
    unallocated_quantity: '0', allocations: [{
      id: 2, planting_plan: 7, quantity: '2', bed_name: 'Beet 1', season_label: '2026',
      planting_date: '2026-04-09', harvested_area_sqm: '10', kilograms_per_harvested_sqm: '0.004',
    }],
  };
  mocks.list.mockResolvedValue({ results: [harvest, {
    ...harvest, id: 2, grams_per_unit: null, estimated_kg: null,
    allocations: [{ ...harvest.allocations[0], id: 3, kilograms_per_harvested_sqm: null }],
  }] });
  const planTotals: PlanActualHarvest = {
    quantities: [{ unit: 'piece', quantity: '4' }], measured_kg: null, estimated_kg: '0.04',
    has_unconvertible_quantity: true, forecast_kg: null, forecast_percentage: null,
    actual_kg_per_sqm: '11.3691',
  };

  render(<HarvestRecords scope="plan-7" planId={7} planTotals={planTotals} initialDate="2026-06-08" />);
  expect(screen.getByText(/Geschätzter Ertrag je Anbaufläche · 11,37 kg\/m²/)).toBeVisible();

  const [estimated, missing] = await screen.findAllByRole('listitem');
  expect(within(estimated).getByText(/Geschätzter Ertrag je beernteter Fläche · < 0,01 kg\/m²/)).toBeVisible();
  expect(within(estimated).getByText('2 Stück von 2 Stück zugeordnet')).toBeVisible();
  expect(within(missing).queryByText(/kg\/m²/)).not.toBeInTheDocument();
});

describe('HarvestDialog notes visibility (#1461)', () => {
  it('shows single-line Note (optional) directly without an optional-details toggle in overview add flow and allows empty save', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({ results: [] });

    render(<HarvestRecords scope="overview" initialDate="2026-06-08" />);
    await user.click(await screen.findByRole('button', { name: 'Ernte hinzufügen' }));

    const dialog = screen.getByRole('dialog', { name: 'Ernte hinzufügen' });
    const noteField = within(dialog).getByRole('textbox', { name: 'Notiz (optional)' });
    expect(noteField).toBeVisible();
    expect(noteField).toHaveValue('');
    expect(noteField.tagName).toBe('TEXTAREA');
    expect(noteField).not.toHaveAttribute('rows');
    expect(noteField.parentElement?.querySelector('textarea[aria-hidden="true"]')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Optionale Angaben ergänzen' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('combobox', { name: 'Kultur' }));
    await user.click(await screen.findByRole('option', { name: 'Karotte' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Erntemenge' }), '5');
    expect(within(dialog).queryByRole('button', { name: 'Optionale Angaben ergänzen' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
        crop: 3, unit: 'kg', date: '2026-06-08', quantity: '5', note: '',
      }));
    });
  });

  it('preserves optional piece/bunch weight disclosure when unit uses weight conversion while keeping Note visible', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({ results: [] });

    render(<HarvestRecords scope="overview" initialDate="2026-06-08" />);
    await user.click(await screen.findByRole('button', { name: 'Ernte hinzufügen' }));

    const dialog = screen.getByRole('dialog', { name: 'Ernte hinzufügen' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Kultur' }));
    await user.click(await screen.findByRole('option', { name: 'Zucchini' }));

    expect(within(dialog).getByRole('textbox', { name: 'Notiz (optional)' })).toBeVisible();
    const detailsTrigger = within(dialog).getByRole('button', { name: 'Optionale Angaben ergänzen' });
    expect(detailsTrigger).toBeVisible();
    expect(within(dialog).queryByRole('textbox', { name: 'Durchschnittsgewicht (g je Stück)' })).not.toBeInTheDocument();

    await user.click(detailsTrigger);
    expect(within(dialog).getByRole('textbox', { name: 'Durchschnittsgewicht (g je Stück)' })).toHaveValue('250');
    expect(within(dialog).getAllByRole('textbox', { name: 'Notiz (optional)' })).toHaveLength(1);
    expect(within(dialog).queryByRole('button', { name: 'Optionale Angaben ergänzen' })).not.toBeInTheDocument();
  });

  it('displays existing multiline notes immediately in edit mode, saves changes, cancels cleanly, and recovers on error', async () => {
    const user = userEvent.setup();
    const existing: HarvestRecord = {
      id: 11, crop: 3, crop_label: 'Karotte', date: '2026-06-08', quantity: '4', unit: 'kg',
      note: 'Früh geerntet\nSehr knackig',
      grams_per_unit: null, conversion_source: null, measured_kg: '4', estimated_kg: null,
      unallocated_quantity: '4', allocations: [],
    };
    mocks.list.mockResolvedValue({ results: [existing] });

    render(<HarvestRecords scope="overview-edit" initialDate="2026-06-08" />);
    await user.click(await screen.findByRole('button', { name: /Ernteaktionen für Karotte/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Ernte bearbeiten' }));

    const dialog = screen.getByRole('dialog', { name: 'Ernte bearbeiten' });
    const noteField = within(dialog).getByRole('textbox', { name: 'Notiz (optional)' });
    expect(noteField).toBeVisible();
    expect(noteField).toHaveValue('Früh geerntet\nSehr knackig');
    expect(within(dialog).queryByRole('button', { name: 'Optionale Angaben ergänzen' })).not.toBeInTheDocument();

    // Cancel leaves edits unsaved
    await user.type(noteField, '\nVerworfen');
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(mocks.patch).not.toHaveBeenCalled();

    // Reopen, fail once to verify error recovery, then save
    await user.click(screen.getByRole('button', { name: /Ernteaktionen für Karotte/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Ernte bearbeiten' }));
    const editAgain = screen.getByRole('dialog', { name: 'Ernte bearbeiten' });
    const editNote = within(editAgain).getByRole('textbox', { name: 'Notiz (optional)' });
    expect(editNote).toHaveValue('Früh geerntet\nSehr knackig');
    await user.type(editNote, '\nNachsortiert');

    mocks.patch.mockRejectedValueOnce(new Error('network error'));
    await user.click(within(editAgain).getByRole('button', { name: 'Speichern' }));
    expect(await within(editAgain).findByRole('alert')).toBeVisible();
    expect(within(editAgain).getByRole('textbox', { name: 'Notiz (optional)' })).toHaveValue(
      'Früh geerntet\nSehr knackig\nNachsortiert',
    );

    await user.click(within(editAgain).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => {
      expect(mocks.patch).toHaveBeenLastCalledWith(11, expect.objectContaining({
        note: 'Früh geerntet\nSehr knackig\nNachsortiert',
      }));
    });
  });

  it('shows Note (optional) immediately from planting-plan details while keeping harvested area accessible', async () => {
    const user = userEvent.setup();
    mocks.list.mockResolvedValue({ results: [] });

    render(
      <HarvestRecords
        scope="plan-7"
        planId={7}
        plan={{ id: 7, crop: 3, cropLabel: 'Karotte', label: 'Beet 1 · 2026' }}
        initialDate="2026-06-08"
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Ernte hinzufügen' }));
    const dialog = screen.getByRole('dialog', { name: 'Ernte hinzufügen' });
    const noteField = within(dialog).getByRole('textbox', { name: 'Notiz (optional)' });
    expect(noteField).toBeVisible();
    expect(noteField.tagName).toBe('TEXTAREA');
    expect(noteField).not.toHaveAttribute('rows');
    expect(noteField.parentElement?.querySelector('textarea[aria-hidden="true"]')).toBeInTheDocument();

    // Harvested area is still reachable via optional details for the prefilled allocation
    const detailsTrigger = within(dialog).getByRole('button', { name: 'Optionale Angaben ergänzen' });
    expect(within(dialog).queryByRole('textbox', { name: 'Beerntete Fläche (m²)' })).not.toBeInTheDocument();
    await user.click(detailsTrigger);
    expect(within(dialog).getByRole('textbox', { name: 'Beerntete Fläche (m²)' })).toBeVisible();
    expect(within(dialog).getAllByRole('textbox', { name: 'Notiz (optional)' })).toHaveLength(1);

    await user.type(within(dialog).getByRole('textbox', { name: 'Erntemenge' }), '3');
    await user.type(noteField, 'Zeile 1{enter}Zeile 2');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
        crop: 3,
        quantity: '3',
        note: 'Zeile 1\nZeile 2',
      }));
    });
  });
});

