import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PlantingPlanDetail } from '../api/types';
import { PlantingPlanRows } from '../planting-plans/PlantingPlanRows';

const api = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('../api/api', () => ({ plantingPlanAPI: api }));

const areaPlan: PlantingPlanDetail = {
  id: 7, crop: 2, crop_name: 'Karotte', crop_available: true, season: 3, bed: 5,
  field_name: 'Nordparzelle', location_name: 'Hof', planting_date: '2026-04-01',
  area_usage_sqm: 4, plants_count: 320, plant_count_method: 'area', area_estimate_plants_count: 320,
  crop_row_spacing_m: 0.25, crop_in_row_spacing_m: 0.05,
};
const rowPlan: PlantingPlanDetail = {
  ...areaPlan, plants_count: 48, plant_count_method: 'rows', row_count: 3, row_length_m: '5.00',
  in_row_spacing_m: '0.300', row_spacing_m: null, planned_row_metres: 15,
};

const renderRows = (plan: PlantingPlanDetail, editable = true) => {
  const onSaved = vi.fn();
  const onDirtyChange = vi.fn();
  render(<PlantingPlanRows plan={plan} editable={editable} locale="de-DE" onSaved={onSaved} onDirtyChange={onDirtyChange} />);
  return { onSaved, onDirtyChange };
};

beforeEach(() => {
  vi.resetAllMocks();
  api.patch.mockResolvedValue({ data: {} });
});

it('shows an area plan as an estimate and sets rows with a live result', async () => {
  const { onSaved, onDirtyChange } = renderRows(areaPlan);
  expect(screen.getByText('Flächenschätzung')).toBeInTheDocument();
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent('≈ 320');

  fireEvent.click(screen.getByRole('button', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  // Spacings stay the crop's until changed here; nothing is guessed for the rows.
  expect(form.getByText('Aus der Kultur: 5 cm')).toBeInTheDocument();
  expect(form.getByText('Aus der Kultur: 25 cm')).toBeInTheDocument();
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
  fireEvent.change(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' }), { target: { value: '25' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 60 Pflanzen · bisher ≈ 320');
  expect(form.getByText('Für diesen Anbauplan')).toBeInTheDocument();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 3, row_length_m: 5, in_row_spacing_m: 0.25, row_spacing_m: null,
  });
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
});

it('returns focus to the rows action after saving even when a frame runs before the render', async () => {
  // A frame that runs before React commits must not lose the focus (nightly E2E flake).
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    renderRows(areaPlan);
    fireEvent.click(screen.getByRole('button', { name: 'Reihen festlegen' }));
    const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
    fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
    fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
    fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reihen festlegen' })).toHaveFocus());
  } finally {
    vi.unstubAllGlobals();
  }
});

it('validates a whole row count and a positive length before saving', () => {
  renderRows(areaPlan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2,5' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
  expect(form.getByText('Ganze Zahl ab 1')).toBeInTheDocument();
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.getByRole('button', { name: 'Speichern' })).toBeEnabled();
});

it('names the rows and where each spacing comes from', () => {
  renderRows(rowPlan);
  expect(screen.getByText('3 × 5 m')).toBeInTheDocument();
  expect(screen.getByText('15 m')).toBeInTheDocument();
  expect(screen.getByText('30 cm')).toBeInTheDocument();
  expect(screen.getByText('Für diesen Anbauplan')).toBeInTheDocument();
  expect(screen.getByText('25 cm')).toBeInTheDocument();
  expect(screen.getByText('Aus der Kultur')).toBeInTheDocument();
  // Counted from the rows: exact, no estimate sign.
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent(/^Pflanzen48$/);
});

it('marks a missing in-row spacing instead of guessing a count', () => {
  renderRows({ ...rowPlan, in_row_spacing_m: null, crop_in_row_spacing_m: null, plants_count: null });
  expect(screen.getByText('Fehlt: Abstand in der Reihe')).toBeInTheDocument();
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent('—');
});

it('previews the area estimate before removing the rows', async () => {
  const { onSaved } = renderRows(rowPlan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen entfernen' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Reihen entfernen?' }));
  expect(dialog.getByText('Die Pflanzenanzahl wird danach wieder aus der Fläche geschätzt: ≈ 320 statt 48.')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Abbrechen' }));
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Reihen entfernen' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Reihen entfernen?' })).getByRole('button', { name: 'Reihen entfernen' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, { row_count: null });
});

it('offers no row actions on a read-only plan and none for individual plants', () => {
  renderRows(rowPlan, false);
  expect(screen.queryByRole('button', { name: 'Reihen bearbeiten' })).not.toBeInTheDocument();
  renderRows({ ...areaPlan, id: 8, plant_count_method: 'individual' });
  expect(screen.getAllByText('Pflanzenanzahl')).toHaveLength(1);
});
