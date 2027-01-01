import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PlantingPlanDetail } from '../api/types';
import { PlantingPlanRows } from '../planting-plans/PlantingPlanRows';
import { UsCustomaryProject } from './helpers/unitSystem';

const api = vi.hoisted(() => ({ patch: vi.fn(), previousRowSettings: vi.fn(), remainingArea: vi.fn() }));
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

const AUTO_TEXT = 'Wird automatisch berechnet';
const freeAreaAnswer = (remaining: number | null, overrides: object = {}) => ({
  has_bed_area: true, area_capacity_known: true, remaining_area_sqm: remaining, ...overrides,
});

const renderRows = (plan: PlantingPlanDetail, editable = true) => {
  const onSaved = vi.fn();
  const onDirtyChange = vi.fn();
  render(<PlantingPlanRows plan={plan} editable={editable} locale="de-DE" onSaved={onSaved} onDirtyChange={onDirtyChange} />);
  return { onSaved, onDirtyChange };
};

beforeEach(() => {
  vi.resetAllMocks();
  api.patch.mockResolvedValue({ data: {} });
  api.remainingArea.mockResolvedValue({ data: freeAreaAnswer(null, { has_bed_area: false }) });
});

it('shows an area plan as an estimate and sets rows with a live result', async () => {
  const { onSaved, onDirtyChange } = renderRows(areaPlan);
  expect(screen.getByText('Flächenschätzung')).toBeInTheDocument();
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent('≈ 320');

  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.queryByText('Ganze Zahl ab 1')).not.toBeInTheDocument();
  expect(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' })).toHaveValue('5');
  expect(form.getByRole('textbox', { name: 'Reihenabstand (cm)' })).toHaveValue('25');
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('');
  expect(form.queryByRole('button', { name: 'Reihenrichtung wechseln' })).not.toBeInTheDocument();
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
  fireEvent.change(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }), { target: { value: '25' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 60 Pflanzen · bisher ≈ 320');
  expect(form.getByText('Übernommene Abstände folgen der Kultur.')).toBeInTheDocument();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 3, row_length_m: 5, in_row_spacing_m: 0.25, row_spacing_m: null, area_usage_sqm: 3.75,
  }, undefined);
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
});

it('returns focus to the rows action after saving even when a frame runs before the render', async () => {
  // A frame that runs before React commits must not lose the focus (nightly E2E flake).
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
  try {
    renderRows(areaPlan);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
    const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
    fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
    fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
    fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Reihen festlegen' })).toHaveFocus());
  } finally {
    vi.unstubAllGlobals();
  }
});

it('validates a whole row count and a positive length before saving', () => {
  renderRows(areaPlan);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2,5' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
  expect(form.getByText('Ganze Zahl ab 1')).toBeInTheDocument();
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  expect(form.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveFocus();
  expect(api.patch).not.toHaveBeenCalled();
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.queryByText('Ganze Zahl ab 1')).not.toBeInTheDocument();
});

it('shows missing rows values only after a save attempt and focuses the first one (#2711)', () => {
  renderRows(areaPlan);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  const count = form.getByRole('textbox', { name: 'Reihenanzahl' });
  const length = form.getByRole('textbox', { name: 'Reihenlänge (m)' });
  const save = form.getByRole('button', { name: 'Speichern' });
  expect(count).toHaveAttribute('aria-invalid', 'false');
  fireEvent.click(save);
  expect(count).toHaveFocus();
  expect(count).toHaveAccessibleDescription('Ganze Zahl ab 1');
  expect(length).toHaveAccessibleDescription('Wert über 0');
  length.focus();
  fireEvent.click(save);
  expect(count).toHaveFocus();
  fireEvent.change(count, { target: { value: '2' } });
  fireEvent.click(save);
  expect(length).toHaveFocus();
  fireEvent.change(length, { target: { value: '5' } });
  expect(length).toHaveAttribute('aria-invalid', 'false');
  expect(api.patch).not.toHaveBeenCalled();
});

it('shows the rows and effective spacing without individual source captions', () => {
  renderRows(rowPlan);
  expect(screen.getByText('3 × 5 m')).toBeInTheDocument();
  expect(screen.getByText('15 m')).toBeInTheDocument();
  expect(screen.getByText('30 cm')).toBeInTheDocument();
  expect(screen.getByText('25 cm')).toBeInTheDocument();
  expect(screen.queryByText('Aus der Kultur')).not.toBeInTheDocument();
  // Counted from the rows: exact, no estimate sign.
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent(/^Pflanzen48$/);
});

it('keeps a saved millimetre-precise row length when editing another field', async () => {
  const { onSaved } = renderRows({ ...rowPlan, row_length_m: '2.015', in_row_spacing_m: null,
    crop_in_row_spacing_m: 0.0251, crop_row_spacing_m: null, row_spacing_m: '0.200' });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('2,015');
  expect(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' })).toHaveValue('2,51');
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.getByRole('status')).toHaveTextContent('4,03 m Reihen · 160 Pflanzen');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 2, row_length_m: 2.015, in_row_spacing_m: null, row_spacing_m: 0.2, area_usage_sqm: 0.81,
  }, undefined);
});

it('fits suggestions to the allocated area and saves inherited distances as null', async () => {
  const { onSaved } = renderRows({ ...areaPlan, area_usage_sqm: 16, crop_in_row_spacing_m: 0.04,
    bed_dimensions: { length_m: 10, width_m: 1.88 } });
  const add = screen.getByRole('checkbox', { name: 'Reihen festlegen' });
  fireEvent.click(add);
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  const field = (name: string) => form.getByRole('textbox', { name });
  expect(field('Reihenanzahl')).toHaveValue('7');
  expect(field('Reihenlänge (m)')).toHaveValue('8,51');
  expect(field('Pflanzabstand (cm)')).toHaveValue('4');
  expect(field('Reihenabstand (cm)')).toHaveValue('25');
  expect(form.getByRole('status')).toHaveTextContent('59,57 m Reihen · 1.484 Pflanzen');
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  expect(field('Reihenlänge (m)')).toHaveValue('1,88');
  expect(field('Reihenanzahl')).toHaveValue('34');
  expect(field('Pflanzabstand (cm)')).toHaveValue('4');
  expect(field('Reihenabstand (cm)')).toHaveValue('25');
  fireEvent.change(field('Pflanzabstand (cm)'), { target: { value: '8' } });
  fireEvent.blur(field('Pflanzabstand (cm)'));
  fireEvent.click(form.getByRole('button', { name: 'Standardwerte wiederherstellen' }));
  expect(field('Pflanzabstand (cm)')).toHaveValue('4');
  expect(field('Reihenanzahl')).toHaveValue('7');
  fireEvent.click(form.getByRole('button', { name: 'Abbrechen' }));
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 7, row_length_m: 8.51, in_row_spacing_m: null, row_spacing_m: null,
  }, undefined);
});

it('defaults to the wider named side and switches using the edited row spacing', () => {
  renderRows({ ...areaPlan, area_usage_sqm: 3.6, bed_dimensions: { length_m: 1.2, width_m: 3 } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  const spacing = form.getByRole('textbox', { name: 'Reihenabstand (cm)' });
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('3');
  expect(form.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('4');
  fireEvent.change(spacing, { target: { value: '30' } });
  fireEvent.blur(spacing);
  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('1,2');
  expect(form.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('10');
  expect(spacing).toHaveValue('30');
});

it('suggests the planting\'s bed metres as row length for a partial bed in both directions', () => {
  renderRows({ ...areaPlan, area_usage_sqm: 1.8, crop_row_spacing_m: 0.15,
    bed_dimensions: { length_m: 30, width_m: 0.9 } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  const field = (name: string) => form.getByRole('textbox', { name });
  expect(field('Reihenlänge (m)')).toHaveValue('2');
  expect(field('Reihenanzahl')).toHaveValue('6');
  fireEvent.change(field('Reihenabstand (cm)'), { target: { value: '2' } });
  fireEvent.blur(field('Reihenabstand (cm)'));
  fireEvent.click(form.getByRole('button', { name: 'Standardwerte wiederherstellen' }));
  expect(field('Reihenabstand (cm)')).toHaveValue('15');
  fireEvent.change(field('Reihenlänge (m)'), { target: { value: '5' } });
  fireEvent.blur(field('Reihenlänge (m)'));
  fireEvent.click(form.getByRole('button', { name: 'Standardwerte wiederherstellen' }));
  expect(field('Reihenlänge (m)')).toHaveValue('2');
  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  expect(field('Reihenlänge (m)')).toHaveValue('0,9');
  expect(field('Reihenanzahl')).toHaveValue('13');
});

it('leaves a bed narrower than the row spacing open for a manually entered row', () => {
  renderRows({ ...areaPlan, area_usage_sqm: 0.5,
    bed_dimensions: { length_m: 10, width_m: 0.1 } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('5');
  expect(form.getByRole('alert')).toHaveTextContent('Keine Reihe passt in voller Länge.');
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '0,5' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '1' } });
  expect(form.queryByRole('alert')).not.toBeInTheDocument();
  expect(form.getByRole('button', { name: 'Speichern' })).toBeEnabled();
});

it('opens saved rows unchanged and keeps placed rows under the Graphic operation', () => {
  const { unmount } = render(<PlantingPlanRows plan={{ ...rowPlan, bed_dimensions: { length_m: 10, width_m: 1.88 } }}
    editable locale="de-DE" onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('5');
  expect(form.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('3');
  expect(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' })).toHaveValue('30');
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  expect(api.patch).not.toHaveBeenCalled();
  unmount();

  renderRows({ ...rowPlan, layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 5, direction: 'along_length' } });
  expect(screen.queryByRole('button', { name: 'Reihen bearbeiten' })).not.toBeInTheDocument();
  expect(screen.getByText('Entferne zuerst die grafische Platzierung, um Reihen hier zu ändern.')).toBeVisible();
});

it('marks a missing in-row spacing instead of guessing a count', () => {
  renderRows({ ...rowPlan, in_row_spacing_m: null, crop_in_row_spacing_m: null, plants_count: null });
  expect(screen.getByText('Fehlt: Pflanzabstand')).toBeInTheDocument();
  expect(screen.getByTestId('plan-plants-count')).toHaveTextContent('—');
});

it('previews the area estimate before removing the rows', async () => {
  const { onSaved } = renderRows(rowPlan);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Reihen entfernen?' }));
  expect(dialog.getByText('Die Pflanzenanzahl wird danach wieder aus der Fläche geschätzt: ≈ 320 statt 48.')).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: 'Abbrechen' }));
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.click(await screen.findByRole('checkbox', { name: 'Reihen festlegen' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Reihen entfernen?' })).getByRole('button', { name: 'Reihen entfernen' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, { row_count: null }, undefined);
});

it('offers no row actions on a read-only plan and none for individual plants', () => {
  renderRows(rowPlan, false);
  expect(screen.queryByRole('button', { name: 'Reihen bearbeiten' })).not.toBeInTheDocument();
  renderRows({ ...areaPlan, id: 8, plant_count_method: 'individual' });
  expect(screen.getAllByText('Pflanzenanzahl')).toHaveLength(1);
});

it('offers the latest fitting earlier planting of this crop and applies only editable numeric settings', async () => {
  const source = { row_count: 2, row_length_m: 4, row_spacing_m: 0.25, in_row_spacing_m: 0.1, direction: null };
  api.previousRowSettings.mockResolvedValue({ results: [
    { ...source, id: 8, planting_date: '2026-09-01' },
    { ...source, id: 7, planting_date: '2026-04-01' },
    { ...source, id: 6, planting_date: '2026-03-20', row_length_m: 15 },
    { ...source, id: 5, planting_date: '2026-03-03' },
    { ...source, id: 4, planting_date: '2026-01-05' },
  ] });
  render(<PlantingPlanRows plan={{ ...areaPlan, bed_dimensions: { length_m: 10, width_m: 1.1 } }}
    projectId={9} editable locale="de-DE" onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
  expect(api.previousRowSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const reuse = await screen.findByRole('button', { name: /Reiheneinstellungen übernehmen/ });
  expect(reuse.textContent).toMatch(/03\.03\.2026|3\.3\.2026/);
  expect(api.previousRowSettings).toHaveBeenCalledWith(2, 9, expect.any(AbortSignal));
  fireEvent.click(reuse);
  expect(screen.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('2');
  expect(screen.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('4');
  fireEvent.change(screen.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '1' } });
  expect(api.patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 1, row_length_m: 4, row_spacing_m: 0.25, in_row_spacing_m: 0.1, area_usage_sqm: 1,
  }, undefined));
});

it('reduces occupied area when lowering row count, shows previous value, and saves both together (#3177)', async () => {
  const { onSaved } = renderRows({
    ...rowPlan, area_usage_sqm: 24, row_count: 4, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null, crop_in_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('24');

  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('12');
  expect(form.getByText('24 → 12 m²')).toBeInTheDocument();

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 2, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: 0.3, area_usage_sqm: 12,
  }, undefined);
});

it('treats plan-only row spacing the same as crop spacing and leaves area alone on in-row-only changes (#3177)', async () => {
  const { onSaved } = renderRows({
    ...rowPlan, area_usage_sqm: 24, row_count: 4, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: null, crop_row_spacing_m: 0.3,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }), { target: { value: '25' } });
  fireEvent.blur(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }));
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('24');

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 4, row_length_m: 20, in_row_spacing_m: 0.25, row_spacing_m: null,
  }, undefined);
});

it('keeps area unchanged without row spacing and explains why row spacing is needed (#3177)', async () => {
  const { onSaved } = renderRows({
    ...rowPlan, area_usage_sqm: 24, row_count: 4, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: null, crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  expect(form.getByRole('textbox', { name: 'Reihenabstand (cm)' })).toHaveAccessibleDescription('Nötig für die belegte Fläche');

  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('24');

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 2, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: null,
  }, undefined);
});

it('lets a manual area override win until row count, length, or row spacing changes again (#3177)', async () => {
  renderRows({
    ...rowPlan, area_usage_sqm: 24, row_count: 4, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });
  fireEvent.change(area, { target: { value: '15' } });
  fireEvent.blur(area);
  expect(form.getByText('24 → 15 m²')).toBeInTheDocument();

  // In-row spacing does not override manual area.
  fireEvent.change(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }), { target: { value: '20' } });
  expect(area).toHaveValue('15');

  // Changing row count recalculates again.
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(area).toHaveValue('12');
});

it('checks capacity on enlargement and shows the free area without calling onSaved on 409 (#3177)', async () => {
  api.patch.mockRejectedValueOnce({
    isAxiosError: true,
    response: {
      status: 409,
      data: {
        code: 'bed_capacity_exceeded',
        capacity: { remaining_area_sqm: 10, requested_area_sqm: 12, bed_area_sqm: 24, overlapping_used_area_sqm: 14 },
      },
    },
  });
  const { onSaved } = renderRows({
    ...rowPlan, area_usage_sqm: 6, row_count: 2, row_length_m: '10.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '4' } });
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));

  const alert = await form.findByRole('alert');
  expect(alert).toHaveTextContent('12,00 m²');
  expect(alert).toHaveTextContent('10,00 m²');
  expect(onSaved).not.toHaveBeenCalled();
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 4, row_length_m: 10, in_row_spacing_m: 0.3, row_spacing_m: 0.3, area_usage_sqm: 12,
  }, undefined, { checkBedArea: true });
});

it('shows a neutral one-click notice for saved mismatched row plans and hides it when ineligible (#3177)', async () => {
  const mismatched: PlantingPlanDetail = {
    ...rowPlan, area_usage_sqm: 24, row_count: 2, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  };
  const { onSaved } = renderRows(mismatched);
  const notice = screen.getByTestId('rows-area-mismatch-notice');
  expect(notice).toHaveTextContent('Die belegte Fläche passt nicht zu den Reihen.');
  fireEvent.click(within(notice).getByRole('button', { name: 'Fläche an die Reihen anpassen (24 → 12 m²)' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, { area_usage_sqm: 12, row_area_is_explicit: false }, undefined);
});

it('hides the mismatch notice when area matches, spacing is missing, placed in Graphic, or read-only (#3177)', () => {
  const base: PlantingPlanDetail = {
    ...rowPlan, area_usage_sqm: 24, row_count: 2, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  };
  const cases: Array<[PlantingPlanDetail, boolean]> = [
    [{ ...base, area_usage_sqm: 12 }, true],
    [{ ...base, row_spacing_m: null, crop_row_spacing_m: null }, true],
    [{ ...base, layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 20, direction: 'along_length' } }, true],
    [base, false],
    // Full side on a non-multiple bed width: 7 × 10 m at 25 cm fills the 1.88 m wide bed (18.8 m²).
    [{ ...base, area_usage_sqm: 18.8, row_count: 7, row_length_m: '10.00', row_spacing_m: '0.250',
      bed_dimensions: { length_m: 10, width_m: 1.88 }, bed_area_sqm: 18.8 }, true],
  ];
  for (const [plan, editable] of cases) {
    const { unmount } = render(<PlantingPlanRows plan={plan} editable={editable} locale="de-DE" onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
    expect(screen.queryByTestId('rows-area-mismatch-notice')).not.toBeInTheDocument();
    unmount();
  }
});

it('checks capacity when the one-click mismatch notice enlarges the area (#3177)', async () => {
  api.patch.mockRejectedValueOnce({
    isAxiosError: true,
    response: {
      status: 409,
      data: {
        code: 'bed_capacity_exceeded',
        capacity: { remaining_area_sqm: 18, requested_area_sqm: 24, bed_area_sqm: 24, overlapping_used_area_sqm: 6 },
      },
    },
  });
  const { onSaved } = renderRows({
    ...rowPlan, area_usage_sqm: 12, row_count: 4, row_length_m: '20.00',
    in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Fläche an die Reihen anpassen (12 → 24 m²)' }));
  const alert = await screen.findByRole('alert');
  // Alert includes free area; ignore the info notice itself by checking for the formatted numbers.
  expect(await screen.findByText(/18,00.*m²/)).toBeInTheDocument();
  expect(alert).toBeInTheDocument();
  expect(onSaved).not.toHaveBeenCalled();
  expect(api.patch).toHaveBeenCalledWith(
    7,
    { area_usage_sqm: 24, row_area_is_explicit: false },
    undefined,
    { checkBedArea: true },
  );
});

it('shows, accepts and saves rows in feet and inches in a project with US customary units (#3231)', async () => {
  const onSaved = vi.fn();
  render(<UsCustomaryProject><PlantingPlanRows locale="de-DE" editable onSaved={onSaved} onDirtyChange={vi.fn()} plan={{
    ...areaPlan, area_usage_sqm: 4.645152, crop_row_spacing_m: 0.254, crop_in_row_spacing_m: 0.0635,
    bed_dimensions: { length_m: 30.48, width_m: 0.762 }, bed_area_sqm: 23.22576,
  }} /></UsCustomaryProject>);

  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.getByRole('textbox', { name: 'Reihenlänge (ft)' })).toHaveValue('20');
  expect(form.getByRole('textbox', { name: 'Pflanzabstand (in)' })).toHaveValue('2,5');
  expect(form.getByRole('textbox', { name: 'Reihenabstand (in)' })).toHaveValue('10');
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (ft²)' })).toHaveValue('50');
  expect(form.getByRole('status')).toHaveTextContent('60 ft Reihen');

  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (ft)' }), { target: { value: '100' } });
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (ft²)' })).toHaveValue('250');
  expect(form.queryByText(/m²/)).not.toBeInTheDocument();
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toEqual({
    row_count: 3, row_length_m: 30.48, in_row_spacing_m: null, row_spacing_m: null, area_usage_sqm: 23.22576,
  });
});

it('keeps the hint that no full row fits when the shown length of a side in inches is typed', () => {
  // A bed of 100 x 35 in; 35 in read 2.92 ft.
  render(<UsCustomaryProject><PlantingPlanRows locale="de-DE" editable onSaved={vi.fn()} onDirtyChange={vi.fn()} plan={{
    ...areaPlan, area_usage_sqm: 2.26, bed_area_sqm: 2.26, crop_row_spacing_m: 3.048,
    bed_dimensions: { length_m: 2.54, width_m: 0.889 },
  }} /></UsCustomaryProject>);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  const length = form.getByRole('textbox', { name: 'Reihenlänge (ft)' });
  expect(length).toHaveValue('2,92');
  expect(form.getByText(/^Keine Reihe passt/)).toBeInTheDocument();
  fireEvent.change(length, { target: { value: '2,9' } });
  expect(form.queryByText(/^Keine Reihe passt/)).not.toBeInTheDocument();
  fireEvent.change(length, { target: { value: '2,92' } });
  expect(form.getByText(/^Keine Reihe passt/)).toBeInTheDocument();
});

it('adapts row length, occupied area, and in-row spacing for a fixed plant count and moves the auto marker (#3407)', async () => {
  const bedPlan: PlantingPlanDetail = {
    ...rowPlan,
    area_usage_sqm: 22.5,
    bed_area_sqm: 22.5,
    bed_dimensions: { length_m: 30, width_m: 0.75 },
    crop_row_spacing_m: 0.3,
    crop_in_row_spacing_m: 0.15,
    row_count: 3,
    row_length_m: '30.000',
    in_row_spacing_m: null,
    row_spacing_m: null,
    row_plant_count: null,
    plants_count: 600,
    planned_row_metres: 90,
  };
  const { onSaved } = renderRows(bedPlan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const plants = form.getByRole('textbox', { name: 'Pflanzen' });
  const length = form.getByRole('textbox', { name: 'Reihenlänge (m)' });
  const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });

  // Initially no fixed plant count -> Plants carries the auto marker.
  expect(plants).toHaveValue('600');
  expect(form.getAllByText('auto')).toHaveLength(2);
  expect(plants).toHaveAccessibleDescription('Wird automatisch berechnet');
  expect(length).not.toHaveAccessibleDescription('Wird automatisch berechnet');

  // Enter 500 plants -> row length adapts to 25.05 m (auto), area adapts to 18.79 m², previous values shown.
  fireEvent.change(plants, { target: { value: '500' } });
  fireEvent.blur(plants);
  expect(length).toHaveValue('25,05');
  expect(area).toHaveValue('18,79');
  expect(form.getAllByText('auto')).toHaveLength(2);
  expect(length).toHaveAccessibleDescription('30 → 25,05 m Wird automatisch berechnet');
  expect(area).toHaveAccessibleDescription('22,5 → 18,79 m² Wird automatisch berechnet');
  expect(form.getByRole('status')).toHaveTextContent('75,15 m Reihen · 500 Pflanzen · bisher 600');

  // Save 500 plants with adapted row length and area.
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 25.05, in_row_spacing_m: null, row_spacing_m: null,
    row_plant_count: 500, area_usage_sqm: 18.79,
  }, undefined);
});

it('adapts in-row spacing when row length is entered after plant count, then row length on spacing or row-count change (#3407)', async () => {
  const savedFixed: PlantingPlanDetail = {
    ...rowPlan,
    area_usage_sqm: 18.79,
    bed_area_sqm: 22.5,
    bed_dimensions: { length_m: 30, width_m: 0.75 },
    crop_row_spacing_m: 0.3,
    crop_in_row_spacing_m: 0.15,
    row_count: 3,
    row_length_m: '25.050',
    in_row_spacing_m: null,
    row_spacing_m: null,
    row_plant_count: 500,
    plants_count: 500,
    planned_row_metres: 75.15,
  };
  const { onSaved } = renderRows(savedFixed);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const plants = form.getByRole('textbox', { name: 'Pflanzen' });
  const rows = form.getByRole('textbox', { name: 'Reihenanzahl' });
  const length = form.getByRole('textbox', { name: 'Reihenlänge (m)' });
  const inRow = form.getByRole('textbox', { name: 'Pflanzabstand (cm)' });

  expect(plants).toHaveValue('500');
  expect(length).toHaveAccessibleDescription('Wird automatisch berechnet');

  // Enter 30 m as row length -> in-row spacing adapts to 17.9 cm (auto) and count stays 500.
  fireEvent.change(length, { target: { value: '30' } });
  fireEvent.blur(length);
  expect(inRow).toHaveValue('17,9');
  expect(plants).toHaveValue('500');
  expect(inRow).toHaveAccessibleDescription('15 → 17,9 cm Wird automatisch berechnet');

  // Changing in-row spacing or row count adapts row length again.
  fireEvent.change(inRow, { target: { value: '15' } });
  fireEvent.blur(inRow);
  expect(length).toHaveValue('25,05');
  expect(length).toHaveAccessibleDescription('Wird automatisch berechnet');

  fireEvent.change(rows, { target: { value: '2' } });
  expect(length).toHaveValue('37,5');

  // Back to 3 rows, 30 m -> 17.9 cm, save.
  fireEvent.change(rows, { target: { value: '3' } });
  fireEvent.change(length, { target: { value: '30' } });
  fireEvent.blur(length);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 30, in_row_spacing_m: 0.179, row_spacing_m: null,
    row_plant_count: 500, area_usage_sqm: 22.5,
  }, undefined, { checkBedArea: true });
});

it('keeps an entered table plant count when choosing Specify rows and suggests 3 rows of 25.05 m (#3407)', async () => {
  const tableEnteredPlan: PlantingPlanDetail = {
    ...areaPlan,
    quantity: 500,
    plants_count: 500,
    area_estimate_plants_count: 500,
    area_usage_sqm: 22.5,
    bed_area_sqm: 22.5,
    bed_dimensions: { length_m: 30, width_m: 0.75 },
    crop_row_spacing_m: 0.3,
    crop_in_row_spacing_m: 0.15,
  };
  const { onSaved } = renderRows(tableEnteredPlan);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('3');
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('25,05');
  expect(form.getByRole('textbox', { name: 'Pflanzen' })).toHaveValue('500');
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('18,79');
  expect(form.getByRole('status')).toHaveTextContent('75,15 m Reihen · 500 Pflanzen');

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 25.05, in_row_spacing_m: null, row_spacing_m: null,
    row_plant_count: 500, area_usage_sqm: 18.79,
  }, undefined);
});

it('rejects too many plants on a measured bed, clears back to auto, and allows any count without bed dimensions (#3407)', async () => {
  const bedPlan: PlantingPlanDetail = {
    ...rowPlan,
    area_usage_sqm: 22.5,
    bed_area_sqm: 22.5,
    bed_dimensions: { length_m: 30, width_m: 0.75 },
    crop_row_spacing_m: 0.3,
    crop_in_row_spacing_m: 0.15,
    row_count: 3,
    row_length_m: '30.000',
    in_row_spacing_m: null,
    row_spacing_m: null,
    row_plant_count: 500,
    plants_count: 500,
    planned_row_metres: 90,
  };
  const { onSaved } = renderRows(bedPlan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const plants = form.getByRole('textbox', { name: 'Pflanzen' });
  const inRow = form.getByRole('textbox', { name: 'Pflanzabstand (cm)' });

  // Enter 700 plants -> spacing is NOT reduced, saving fails with field error naming 600.
  fireEvent.change(plants, { target: { value: '700' } });
  expect(inRow).toHaveValue('15');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  expect(api.patch).not.toHaveBeenCalled();
  expect(plants).toHaveFocus();
  expect(plants).toHaveAccessibleDescription('In 3 Reihen mit 15 cm Abstand passen höchstens 600 Pflanzen.');

  // Clearing the plant count returns to the opened row length and saves row_plant_count: null.
  fireEvent.change(plants, { target: { value: '' } });
  fireEvent.blur(plants);
  expect(plants).toHaveAccessibleDescription(/Wird automatisch berechnet/);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 30, in_row_spacing_m: null, row_spacing_m: null,
    row_plant_count: null,
  }, undefined);
});

it('imposes no bed-length limit when the bed has no recorded dimensions (#3407)', async () => {
  const { onSaved } = renderRows({
    ...rowPlan,
    bed_dimensions: null,
    bed_area_sqm: null,
    crop_row_spacing_m: 0.3,
    crop_in_row_spacing_m: 0.15,
    row_count: 3,
    row_length_m: '30.000',
    in_row_spacing_m: null,
    row_spacing_m: null,
    row_plant_count: null,
    plants_count: 600,
    area_usage_sqm: 22.5,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Pflanzen' }), { target: { value: '700' } });
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 35.1, in_row_spacing_m: null, row_spacing_m: null,
    row_plant_count: 700, area_usage_sqm: 31.59,
  }, undefined, { checkBedArea: true });
});

it('formats too-many-plants error in inches and adapts in-row spacing to 0.01 in for US customary projects (#3407)', () => {
  render(<UsCustomaryProject><PlantingPlanRows locale="de-DE" editable onSaved={vi.fn()} onDirtyChange={vi.fn()} plan={{
    ...rowPlan,
    area_usage_sqm: 23.22576,
    bed_area_sqm: 23.22576,
    bed_dimensions: { length_m: 30.48, width_m: 0.762 },
    crop_row_spacing_m: 0.3048,
    crop_in_row_spacing_m: 0.1524,
    row_count: 3,
    row_length_m: '30.48',
    in_row_spacing_m: null,
    row_spacing_m: null,
    row_plant_count: null,
    plants_count: 600,
    planned_row_metres: 91.44,
  }} /></UsCustomaryProject>);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const plants = form.getByRole('textbox', { name: 'Pflanzen' });
  const length = form.getByRole('textbox', { name: 'Reihenlänge (ft)' });
  const inRow = form.getByRole('textbox', { name: 'Pflanzabstand (in)' });

  fireEvent.change(plants, { target: { value: '500' } });
  fireEvent.blur(plants);
  expect(length).toHaveValue('83,5');
  fireEvent.change(length, { target: { value: '100' } });
  fireEvent.blur(length);
  expect(inRow).toHaveValue('7,18');

  fireEvent.change(inRow, { target: { value: '6' } });
  fireEvent.blur(inRow);
  fireEvent.change(plants, { target: { value: '700' } });
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  expect(api.patch).not.toHaveBeenCalled();
  expect(plants).toHaveAccessibleDescription('In 3 Reihen mit 6 in Abstand passen höchstens 600 Pflanzen.');
});

it('remembers a deliberately entered occupied area and suppresses the mismatch notice (#3355)', async () => {
  const twoRowPlan: PlantingPlanDetail = {
    ...rowPlan,
    area_usage_sqm: 12,
    row_count: 2,
    row_length_m: '20.00',
    in_row_spacing_m: '0.300',
    row_spacing_m: '0.300',
    crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 },
    bed_area_sqm: 24,
    row_area_is_explicit: false,
  };
  const { onSaved } = renderRows(twoRowPlan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });
  fireEvent.change(area, { target: { value: '15' } });
  fireEvent.blur(area);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));

  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 2, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: 0.3,
    area_usage_sqm: 15, row_area_is_explicit: true,
  }, undefined, { checkBedArea: true });

  // After reloading with the saved deliberate mark, no mismatch notice appears.
  const { unmount } = render(
    <PlantingPlanRows
      plan={{ ...twoRowPlan, area_usage_sqm: 15, row_area_is_explicit: true }}
      editable
      locale="de-DE"
      onSaved={vi.fn()}
      onDirtyChange={vi.fn()}
    />,
  );
  expect(screen.queryByTestId('rows-area-mismatch-notice')).not.toBeInTheDocument();
  unmount();
});

it('resets the deliberate mark when row count, length or spacing changes, unless re-typed, and keeps it on in-row-only edits (#3355)', async () => {
  const deliberatePlan: PlantingPlanDetail = {
    ...rowPlan,
    area_usage_sqm: 15,
    row_count: 2,
    row_length_m: '20.00',
    in_row_spacing_m: '0.300',
    row_spacing_m: '0.300',
    crop_row_spacing_m: null,
    bed_dimensions: { length_m: 20, width_m: 1.2 },
    bed_area_sqm: 24,
    row_area_is_explicit: true,
  };

  // 1. In-row-only change keeps area and omits row_area_is_explicit so the mark stays true.
  const first = renderRows(deliberatePlan);
  expect(screen.queryByTestId('rows-area-mismatch-notice')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  let form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }), { target: { value: '25' } });
  fireEvent.blur(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }));
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('15');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(first.onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 2, row_length_m: 20, in_row_spacing_m: 0.25, row_spacing_m: 0.3,
  }, undefined);

  // 2. Changing row count recalculates area and clears row_area_is_explicit.
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
  expect(form.getByRole('textbox', { name: 'Belegte Fläche (m²)' })).toHaveValue('18');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(first.onSaved).toHaveBeenCalledTimes(2));
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: 0.3,
    area_usage_sqm: 18, row_area_is_explicit: false,
  }, undefined, { checkBedArea: true });

  // 3. Changing row count and typing a new custom area in the same save marks it deliberate again.
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
  const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });
  fireEvent.change(area, { target: { value: '20' } });
  fireEvent.blur(area);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(first.onSaved).toHaveBeenCalledTimes(3));
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: 0.3,
    area_usage_sqm: 20, row_area_is_explicit: true,
  }, undefined, { checkBedArea: true });
});


/** A 0.75 m × 30 m bed with 3 full rows at the crop's 15 cm: 600 plants. */
const fullBedPlan: PlantingPlanDetail = {
  ...rowPlan,
  area_usage_sqm: 22.5,
  bed_area_sqm: 22.5,
  bed_dimensions: { length_m: 30, width_m: 0.75 },
  crop_row_spacing_m: 0.3,
  crop_in_row_spacing_m: 0.15,
  row_count: 3,
  row_length_m: '30.000',
  in_row_spacing_m: null,
  row_spacing_m: null,
  row_plant_count: null,
  plants_count: 600,
  planned_row_metres: 90,
};
const fixedBedPlan: PlantingPlanDetail = {
  ...fullBedPlan, row_length_m: '25.050', area_usage_sqm: 18.79, row_plant_count: 500, plants_count: 500,
  planned_row_metres: 75.15,
};

const FIELD_NAMES = {
  rows: 'Reihenanzahl', length: 'Reihenlänge (m)', inRow: 'Pflanzabstand (cm)',
  rowSpacing: 'Reihenabstand (cm)', plants: 'Pflanzen', area: 'Belegte Fläche (m²)',
} as const;
type FieldName = keyof typeof FIELD_NAMES;
type Step = [FieldName, string] | 'switch' | 'restore';

const openEditor = (plan: PlantingPlanDetail, opener: 'Reihen bearbeiten' | 'Reihen festlegen' = 'Reihen bearbeiten') => {
  const callbacks = renderRows(plan);
  fireEvent.click(screen.getByRole(opener === 'Reihen bearbeiten' ? 'button' : 'checkbox', { name: opener }));
  const form = within(screen.getByRole('form', { name: opener }));
  const field = (name: FieldName) => form.getByRole('textbox', { name: FIELD_NAMES[name] });
  const run = (...steps: Step[]) => steps.forEach(step => {
    if (step === 'switch') fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
    else if (step === 'restore') fireEvent.click(form.getByRole('button', { name: 'Standardwerte wiederherstellen' }));
    else {
      fireEvent.focus(field(step[0]));
      fireEvent.change(field(step[0]), { target: { value: step[1] } });
      fireEvent.blur(field(step[0]));
    }
  });
  const expectFields = (expected: Partial<Record<FieldName, string>>) => {
    Object.entries(expected).forEach(([name, value]) => expect(field(name as FieldName)).toHaveValue(value));
  };
  const save = () => fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  return { ...callbacks, form, field, run, expectFields, save };
};

const CLEAR: Step = ['plants', ''];

it.each<[string, PlantingPlanDetail, Step[], Partial<Record<FieldName, string>>]>([
  ['a count', fullBedPlan, [['plants', '700'], CLEAR],
    { rows: '3', length: '30', inRow: '15', plants: '600', area: '22,5' }],
  ['a count, then a row length', fullBedPlan, [['plants', '500'], ['length', '30'], CLEAR],
    { length: '30', inRow: '15', plants: '600', area: '22,5' }],
  ['a row length, then a count', fullBedPlan, [['length', '28'], ['plants', '500'], CLEAR],
    { length: '28', inRow: '15', plants: '558', area: '21' }],
  ['a saved count without any entry', fixedBedPlan, [CLEAR],
    { length: '25,05', inRow: '15', plants: '501', area: '18,79' }],
  ['a count, then a spacing', fullBedPlan, [['plants', '500'], ['inRow', '10'], CLEAR],
    { length: '30', inRow: '10', plants: '900', area: '22,5' }],
  ['several counts after a row length', fullBedPlan,
    [['plants', '500'], ['length', '28'], ['plants', '700'], ['plants', '400'], CLEAR],
    { length: '28', inRow: '15', plants: '558', area: '21' }],
  ['a second count after clearing', fullBedPlan, [['plants', '700'], CLEAR, ['plants', '400'], CLEAR],
    { length: '30', inRow: '15', plants: '600', area: '22,5' }],
  ['a row length retyped as the adapted one', fullBedPlan,
    [['plants', '500'], ['length', '25'], ['length', '25,05'], CLEAR],
    { length: '25,05', inRow: '15', plants: '501', area: '18,79' }],
  ['an emptied row length', fullBedPlan, [['plants', '500'], ['length', ''], CLEAR],
    { length: '30', plants: '600' }],
  ['a row length deleted digit by digit', fullBedPlan, [['length', '3'], ['length', ''], ['plants', '500'], CLEAR],
    { length: '30', plants: '600' }],
  ['a row length deleted digit by digit while a count is entered', fullBedPlan, [['plants', '500'], ['length', '3'], ['length', ''], CLEAR],
    { length: '30', plants: '600' }],
  ['an invalid count', fullBedPlan, [['plants', '700'], ['plants', '700x'], CLEAR],
    { length: '30', inRow: '15', plants: '600', area: '22,5' }],
  ['changed rows', fullBedPlan, [['plants', '500'], ['rows', '2'], CLEAR],
    { rows: '2', length: '30', plants: '400', area: '22,5' }],
  ['a changed row spacing', fullBedPlan, [['plants', '500'], ['rowSpacing', '10'], CLEAR],
    { length: '30', plants: '600', area: '9' }],
  ['a switched row direction', fullBedPlan, [['plants', '7'], 'switch', CLEAR],
    { rows: '2', length: '0,75', plants: '10' }],
  ['a count entered after switching', fullBedPlan, ['switch', ['plants', '7'], CLEAR],
    { length: '0,75' }],
  ['restored defaults', fixedBedPlan, [['length', '28'], 'restore', ['plants', '700'], CLEAR],
    { rows: '2', length: '25,053', inRow: '15', plants: '334' }],
])('returns to what the grower entered when the plant count is cleared after %s (#3467)', (_name, plan, steps, expected) => {
  const editor = openEditor(plan);
  editor.run(...steps);
  editor.expectFields(expected);
  expect(editor.field('plants')).toHaveAccessibleDescription(/Wird automatisch berechnet/);
  expect(editor.field('length')).not.toHaveAccessibleDescription(/Wird automatisch berechnet/);
  expect(editor.field('inRow')).not.toHaveAccessibleDescription(/Wird automatisch berechnet/);
});

it('keeps the crop spacing when a cleared plant count is saved (#3467)', async () => {
  const editor = openEditor(fixedBedPlan);
  editor.run(['plants', '700'], ['length', '30'], CLEAR);
  editor.expectFields({ length: '30', inRow: '15', plants: '600' });
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 30, in_row_spacing_m: null, row_spacing_m: null,
    row_plant_count: null, area_usage_sqm: 22.5,
  }, undefined, { checkBedArea: true });
});

it('keeps the crop spacing when the grower types it over an adapted one (#3467)', async () => {
  const editor = openEditor(fixedBedPlan);
  editor.run(['length', '30'], ['inRow', '15'], CLEAR);
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ row_length_m: 30, in_row_spacing_m: null });
});

it('saves the restored row length while the cleared plant count field still has focus (#3467)', async () => {
  const editor = openEditor(fixedBedPlan);
  const plants = editor.field('plants');
  fireEvent.focus(plants);
  fireEvent.change(plants, { target: { value: '700' } });
  fireEvent.change(plants, { target: { value: '' } });
  expect(plants).toHaveValue('');
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 3, row_length_m: 25.05, in_row_spacing_m: null, row_spacing_m: null, row_plant_count: null,
  }, undefined);
});

it('has nothing to save once a cleared plant count restored the opened plan (#3467)', () => {
  const editor = openEditor(fullBedPlan);
  editor.run(['plants', '700'], CLEAR);
  expect(editor.form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  expect(editor.onDirtyChange).toHaveBeenLastCalledWith(false);
});

it.each<[string, Step[], string, boolean | undefined]>([
  ['the saved deliberate area', [['plants', '500'], CLEAR], '20', undefined],
  ['an area typed while the count was entered', [['plants', '500'], ['area', '21'], CLEAR], '21', true],
  ['the formula after the rows changed', [['plants', '500'], ['rows', '2'], CLEAR], '22,5', false],
])('keeps %s when the plant count is cleared (#3355, #3467)', async (_name, steps, area, explicit) => {
  const editor = openEditor({ ...fullBedPlan, area_usage_sqm: 20, row_area_is_explicit: true });
  editor.run(...steps);
  editor.expectFields({ length: '30', area });
  if (explicit === undefined) {
    expect(editor.form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
    return;
  }
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1].row_area_is_explicit).toBe(explicit);
});

it('returns to the rows the editor suggested for a table plant count (#3467)', () => {
  const editor = openEditor({
    ...areaPlan, quantity: 500, plants_count: 500, area_estimate_plants_count: 500, area_usage_sqm: 22.5,
    bed_area_sqm: 22.5, bed_dimensions: { length_m: 30, width_m: 0.75 },
    crop_row_spacing_m: 0.3, crop_in_row_spacing_m: 0.15,
  }, 'Reihen festlegen');
  editor.run(['plants', '700'], CLEAR);
  editor.expectFields({ rows: '3', length: '25,05', inRow: '15', plants: '501', area: '18,79' });
});

it('returns to the opened values in feet and inches (#3467)', () => {
  render(<UsCustomaryProject><PlantingPlanRows locale="de-DE" editable onSaved={vi.fn()} onDirtyChange={vi.fn()} plan={{
    ...fullBedPlan, area_usage_sqm: 23.22576, bed_area_sqm: 23.22576,
    bed_dimensions: { length_m: 30.48, width_m: 0.762 },
    crop_row_spacing_m: 0.3048, crop_in_row_spacing_m: 0.1524, row_length_m: '30.48',
  }} /></UsCustomaryProject>);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  const plants = form.getByRole('textbox', { name: 'Pflanzen' });
  const length = form.getByRole('textbox', { name: 'Reihenlänge (ft)' });
  const inRow = form.getByRole('textbox', { name: 'Pflanzabstand (in)' });
  const enter = (field: HTMLElement, value: string) => {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };

  enter(plants, '700');
  expect(length).toHaveValue('117');
  enter(plants, '');
  expect(length).toHaveValue('100');
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled();

  enter(plants, '500');
  enter(length, '100');
  expect(inRow).not.toHaveValue('6');
  enter(plants, '');
  expect(length).toHaveValue('100');
  expect(inRow).toHaveValue('6');
  expect(plants).toHaveValue('600');
});

const sharedBedPlan: PlantingPlanDetail = {
  ...rowPlan, area_usage_sqm: 12, row_count: 2, row_length_m: '20.00',
  in_row_spacing_m: '0.300', row_spacing_m: '0.300', crop_row_spacing_m: null,
  bed_dimensions: { length_m: 20, width_m: 1.2 }, bed_area_sqm: 24,
};

const openRows = (plan: PlantingPlanDetail) => {
  renderRows(plan);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  return within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
};

/** Waits until the free area was asked for and the answer has been rendered. */
const answered = async () => {
  await waitFor(() => expect(api.remainingArea).toHaveBeenCalled());
  await act(async () => {});
};

const textbox = (form: ReturnType<typeof within>, name: string) => form.getByRole('textbox', { name });
const setValue = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

it('names the free area while the rows need more, without blocking Save (#3354)', async () => {
  api.remainingArea.mockResolvedValue({ data: freeAreaAnswer(12) });
  const form = openRows(sharedBedPlan);
  await answered();
  const area = textbox(form, 'Belegte Fläche (m²)');
  expect(area).toHaveAccessibleDescription(AUTO_TEXT);
  const rowCount = textbox(form, 'Reihenanzahl');

  setValue(rowCount, '4');
  expect(area).toHaveAccessibleDescription(`12 → 24 m² · 12\u00a0m² frei ${AUTO_TEXT}`);
  expect(form.getByRole('button', { name: 'Speichern' })).toBeEnabled();

  setValue(rowCount, '2');
  expect(area).toHaveAccessibleDescription(AUTO_TEXT);
  // Asked once, with the plan itself left out, however much is typed.
  expect(api.remainingArea).toHaveBeenCalledTimes(1);
  expect(api.remainingArea).toHaveBeenCalledWith(
    { bed_id: 5, start_date: '2026-04-01', exclude_plan_id: 7, crop_id: 2 }, undefined,
  );
});

it.each([
  ['individual plants of unknown area', freeAreaAnswer(null, { area_capacity_known: false })],
  ['a bed without dimensions', freeAreaAnswer(0, { has_bed_area: false })],
  ['enough free area', freeAreaAnswer(24)],
])('shows no free-area hint for %s (#3354)', async (_, answer) => {
  api.remainingArea.mockResolvedValue({ data: answer });
  const form = openRows(sharedBedPlan);
  await answered();
  setValue(textbox(form, 'Reihenanzahl'), '4');
  expect(textbox(form, 'Belegte Fläche (m²)')).toHaveAccessibleDescription(`12 → 24 m² ${AUTO_TEXT}`);
});

it('shows neither hint nor error when the free area cannot be loaded (#3354)', async () => {
  api.remainingArea.mockRejectedValue(new Error('offline'));
  const form = openRows(sharedBedPlan);
  await answered();
  setValue(textbox(form, 'Reihenanzahl'), '4');
  expect(textbox(form, 'Belegte Fläche (m²)')).toHaveAccessibleDescription(`12 → 24 m² ${AUTO_TEXT}`);
  expect(form.queryByRole('alert')).not.toBeInTheDocument();
});

it('asks for no free area for a plan without a period (#3354)', async () => {
  openRows({ ...sharedBedPlan, planting_date: null });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(api.remainingArea).not.toHaveBeenCalled();
});

it('names needed and free area only after a rejected save (#3354)', async () => {
  api.patch.mockRejectedValueOnce({
    isAxiosError: true,
    response: {
      status: 409,
      data: {
        code: 'bed_capacity_exceeded',
        capacity: {
          remaining_area_sqm: 12, requested_area_sqm: 24,
          succession_limit: {
            crop_label: 'Buschbohne', harvest_start_date: '2026-07-09',
            min_days_after_harvest_start: 14, earliest_date: '2026-07-23',
          },
        },
      },
    },
  });
  const form = openRows(sharedBedPlan);
  setValue(textbox(form, 'Reihenanzahl'), '4');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  const alert = await form.findByRole('alert');
  expect(alert.textContent?.replace(/\s+/g, ' ')).toBe(
    'Zu wenig freie Beetfläche (24,00 m² nötig, 12,00 m² frei). Es wurde nichts gespeichert.',
  );
});

const longBedPlan: PlantingPlanDetail = {
  ...rowPlan, area_usage_sqm: 22.5, bed_area_sqm: 22.5, bed_dimensions: { length_m: 30, width_m: 0.75 },
  crop_row_spacing_m: 0.25, crop_in_row_spacing_m: 0.15, row_count: 3, row_length_m: '30.000',
  in_row_spacing_m: null, row_spacing_m: null, row_plant_count: null, plants_count: 600,
};

it('names the bed length when a plant count makes the rows longer than the bed (#3354)', () => {
  const form = openRows(longBedPlan);
  const length = textbox(form, 'Reihenlänge (m)');
  expect(length).not.toHaveAccessibleDescription();
  const plants = textbox(form, 'Pflanzen');
  setValue(plants, '700');
  expect(length).toHaveAccessibleDescription(/^30 → 35,1 m · Beet 30\u00a0m/);
  expect(form.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  expect(api.patch).not.toHaveBeenCalled();
  expect(plants).toHaveAccessibleDescription('In 3 Reihen mit 15 cm Abstand passen höchstens 600 Pflanzen.');
  setValue(plants, '600');
  expect(length).not.toHaveAccessibleDescription(/Beet/);
});

it('names the bed length for a longer row typed by hand and saves it (#3354)', async () => {
  const form = openRows(longBedPlan);
  const length = textbox(form, 'Reihenlänge (m)');
  setValue(length, '32');
  expect(length).toHaveAccessibleDescription('Beet 30\u00a0m');
  setValue(length, '30');
  expect(length).not.toHaveAccessibleDescription();
  setValue(length, '32');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(api.patch).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ row_length_m: 32 });
});

it('compares with the bed side the rows run along (#3354)', () => {
  const form = openRows({ ...longBedPlan, bed_dimensions: { length_m: 1.2, width_m: 3 }, row_length_m: '3.000' });
  const length = textbox(form, 'Reihenlänge (m)');
  expect(length).not.toHaveAccessibleDescription();
  setValue(length, '3.5');
  expect(length).toHaveAccessibleDescription('Beet 3\u00a0m');
  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  setValue(length, '1.3');
  expect(length).toHaveAccessibleDescription('Beet 1,2\u00a0m');
});

it('shows no bed length for a bed without dimensions (#3354)', () => {
  const form = openRows({ ...longBedPlan, bed_dimensions: null });
  const length = textbox(form, 'Reihenlänge (m)');
  setValue(length, '32');
  expect(length).not.toHaveAccessibleDescription();
});

it('names bed length and free area in feet, and nothing for an exact fit (#3354)', async () => {
  api.remainingArea.mockResolvedValue({ data: freeAreaAnswer(9.290304) });
  render(<UsCustomaryProject><PlantingPlanRows locale="de-DE" editable onSaved={vi.fn()} onDirtyChange={vi.fn()} plan={{
    ...longBedPlan, area_usage_sqm: 9.290304, bed_area_sqm: 23.22576,
    bed_dimensions: { length_m: 30.48, width_m: 0.762 }, crop_row_spacing_m: 0.3048,
    row_count: 1, row_length_m: '30.48',
  }} /></UsCustomaryProject>);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  await answered();
  const length = textbox(form, 'Reihenlänge (ft)');
  const area = textbox(form, 'Belegte Fläche (ft²)');
  expect(length).not.toHaveAccessibleDescription();
  expect(area).toHaveAccessibleDescription(AUTO_TEXT);
  setValue(length, '101');
  expect(length).toHaveAccessibleDescription('Beet 100\u00a0ft');
  expect(area).toHaveAccessibleDescription(`100 → 101 ft² · 100\u00a0ft² frei ${AUTO_TEXT}`);
});

/** 33 rows of 1.2 m across a 20 m × 1.2 m bed (#3546). */
const acrossPlan: PlantingPlanDetail = {
  ...sharedBedPlan, area_usage_sqm: 11.88, row_count: 33, row_length_m: '1.200', plants_count: 132,
};

it('opens saved rows across the bed in their own direction (#3546)', async () => {
  const editor = openEditor(acrossPlan);
  expect(screen.queryByTestId('rows-area-mismatch-notice')).not.toBeInTheDocument();
  editor.run(['rows', '32']);
  editor.expectFields({ area: '11,52' });
  editor.run(['rows', '34']);
  editor.expectFields({ area: '12,24' });
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ row_count: 34, area_usage_sqm: 12.24 });
});

it('names the bed side saved rows run across and switches to rows along the bed (#3546)', () => {
  const editor = openEditor(acrossPlan);
  editor.run(['length', '2']);
  expect(editor.field('length')).toHaveAccessibleDescription('Beet 1,2\u00a0m');
  editor.run('switch');
  editor.expectFields({ length: '9,9', rows: '4' });
});

const AUTO = /Wird automatisch berechnet/;
/** 2 rows of 20 m at 30 cm occupy 12 m² of the 24 m² bed. */
const explicitAreaPlan: PlantingPlanDetail = { ...sharedBedPlan, area_usage_sqm: 15, row_area_is_explicit: true };

it('marks a calculated area as auto until the grower types one (#3545)', async () => {
  const editor = openEditor(sharedBedPlan);
  const area = editor.field('area');
  expect(area).toHaveAccessibleDescription(AUTO);
  editor.run(['area', '15']);
  expect(area).not.toHaveAccessibleDescription(AUTO);
  editor.run(['rows', '3']);
  expect(area).toHaveValue('18');
  expect(area).toHaveAccessibleDescription(AUTO);
});

it('shows a saved typed area without the auto marker (#3545)', () => {
  const editor = openEditor(explicitAreaPlan);
  editor.expectFields({ area: '15' });
  expect(editor.field('area')).not.toHaveAccessibleDescription(AUTO);
});

it('restores the calculated area when the field is emptied and saves it while it has the focus (#3545)', async () => {
  const editor = openEditor(explicitAreaPlan);
  const area = editor.field('area');
  fireEvent.focus(area);
  fireEvent.change(area, { target: { value: '' } });
  expect(area).toHaveValue('');
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenLastCalledWith(7, {
    row_count: 2, row_length_m: 20, in_row_spacing_m: 0.3, row_spacing_m: 0.3,
    area_usage_sqm: 12, row_area_is_explicit: false,
  }, undefined);
});

it('shows the calculated area with its marker once the emptied field is left (#3545)', () => {
  const editor = openEditor(sharedBedPlan);
  editor.run(['area', '15'], ['area', '']);
  editor.expectFields({ area: '12' });
  expect(editor.field('area')).toHaveAccessibleDescription(AUTO);
  expect(editor.form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
});

it('can save a typed area that equals the calculation back to automatic (#3545)', async () => {
  const editor = openEditor({ ...explicitAreaPlan, area_usage_sqm: 12 });
  editor.run(['area', '']);
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ row_area_is_explicit: false });
});

it('marks a restored area as calculated for an older plan with another area (#3545)', async () => {
  const editor = openEditor({ ...sharedBedPlan, area_usage_sqm: 24 });
  expect(editor.field('area')).not.toHaveAccessibleDescription(AUTO);
  editor.run(['area', '']);
  editor.expectFields({ area: '12' });
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ area_usage_sqm: 12, row_area_is_explicit: false });
});

it('brings back the plan\'s area when emptied without a row spacing (#3545)', () => {
  const editor = openEditor({ ...sharedBedPlan, area_usage_sqm: 15, row_spacing_m: null });
  editor.run(['area', '18'], ['area', '']);
  editor.expectFields({ area: '15' });
  expect(editor.field('area')).not.toHaveAccessibleDescription(AUTO);
});

const halfFreeAnswer = freeAreaAnswer(12, { bed_area_sqm: 24, overlapping_used_area_sqm: 12 });
const openAreaEntry = async (entry: string, us: boolean) => {
  api.remainingArea.mockResolvedValue({ data: halfFreeAnswer });
  const onSaved = vi.fn();
  const rows = <PlantingPlanRows plan={{ ...sharedBedPlan, area_usage_sqm: 10 }} editable locale="de-DE"
    onSaved={onSaved} onDirtyChange={vi.fn()} />;
  render(us ? <UsCustomaryProject>{rows}</UsCustomaryProject> : rows);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  await answered();
  const area = textbox(form, us ? 'Belegte Fläche (ft²)' : 'Belegte Fläche (m²)');
  setValue(area, entry);
  return { form, area, onSaved };
};

it('saves exactly the free area for the shown number in ft², without a hint (#3522)', async () => {
  const { form, area, onSaved } = await openAreaEntry('129,17', true);
  expect(area).not.toHaveAccessibleDescription(/frei/);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1].area_usage_sqm).toBe(12);
});

it.each([
  ['US customary', true, '129,2', 12.0031],
  ['metric', false, '12,01', 12.01],
])('keeps hint and entry for a larger area in a %s project (#3522)', async (_, us, entry, sent) => {
  api.patch.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 409, data: {
      code: 'bed_capacity_exceeded', capacity: { remaining_area_sqm: 12, requested_area_sqm: sent },
    } },
  });
  const { form, area } = await openAreaEntry(entry, us);
  expect(area).toHaveAccessibleDescription(/frei/);
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  expect(await form.findByRole('alert')).toHaveTextContent('Zu wenig freie Beetfläche');
  expect(api.patch.mock.lastCall?.[1].area_usage_sqm).toBeCloseTo(sent, 3);
});

const tooWide = (form: ReturnType<typeof within>) => form.queryByTestId('rows-too-wide-warning');
const noPlant = (form: ReturnType<typeof within>) => form.queryByTestId('rows-no-plant-warning');

it('warns when rows along the bed do not fit side by side, without blocking Save (#3547)', async () => {
  const editor = openEditor(sharedBedPlan);
  editor.run(['rows', '5']);
  expect(tooWide(editor.form)).not.toBeInTheDocument();
  editor.run(['rows', '6']);
  expect(tooWide(editor.form)).toHaveTextContent('Bei 30 cm Abstand passen höchstens 5 Reihen nebeneinander.');
  editor.run(['rows', '5']);
  expect(tooWide(editor.form)).not.toBeInTheDocument();
  editor.run(['rows', '3'], ['rowSpacing', '61']);
  expect(tooWide(editor.form)).toHaveTextContent('höchstens 2 Reihen');
  editor.run(['rowSpacing', '200']);
  expect(tooWide(editor.form)).toHaveTextContent('Bei 200 cm Abstand passt höchstens 1 Reihe.');
  editor.run(['rows', '1']);
  expect(tooWide(editor.form)).not.toBeInTheDocument();
  editor.run(['rowSpacing', '30'], ['rows', '1.000']);
  expect(tooWide(editor.form)).toHaveTextContent('höchstens 5 Reihen');
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
  expect(api.patch.mock.lastCall?.[1]).toMatchObject({ row_count: 1000, area_usage_sqm: 24 });
});

it('compares rows across the bed with the bed length (#3547)', () => {
  const editor = openEditor(acrossPlan);
  expect(tooWide(editor.form)).not.toBeInTheDocument();
  editor.run(['rows', '68']);
  expect(tooWide(editor.form)).toHaveTextContent('höchstens 67 Reihen');
});

it('opens a saved plan with too many rows across the bed with the warning (#3547)', () => {
  const editor = openEditor({ ...acrossPlan, row_count: 68, area_usage_sqm: 24 });
  expect(tooWide(editor.form)).toHaveTextContent('höchstens 67 Reihen');
});

it('warns that no plant fits a row shorter than the in-row spacing (#3547)', async () => {
  const editor = openEditor(sharedBedPlan);
  editor.run(['length', '0,3']);
  expect(noPlant(editor.form)).not.toBeInTheDocument();
  editor.run(['length', '0,2']);
  expect(noPlant(editor.form)).toHaveTextContent('In diese Reihen passt keine Pflanze.');
  editor.run(['rows', '1']);
  expect(noPlant(editor.form)).toHaveTextContent('In diese Reihe passt keine Pflanze.');
  editor.save();
  await waitFor(() => expect(editor.onSaved).toHaveBeenCalled());
});

it('gives no warning about the number of rows without bed measurements (#3547)', () => {
  const editor = openEditor({ ...sharedBedPlan, bed_dimensions: null });
  editor.run(['rows', '1000']);
  expect(tooWide(editor.form)).not.toBeInTheDocument();
});

it('warns in inches about rows wider than a bed in a US customary project (#3547)', () => {
  render(<UsCustomaryProject><PlantingPlanRows locale="en-US" editable onSaved={vi.fn()} onDirtyChange={vi.fn()} plan={{
    ...fullBedPlan, bed_dimensions: { length_m: 30.48, width_m: 0.762 }, crop_row_spacing_m: 0.3048,
    row_count: 3, row_length_m: '30.48',
  }} /></UsCustomaryProject>);
  fireEvent.click(screen.getByRole('button', { name: 'Reihen bearbeiten' }));
  const form = within(screen.getByRole('form', { name: 'Reihen bearbeiten' }));
  expect(tooWide(form)).not.toBeInTheDocument();
  setValue(textbox(form, 'Reihenanzahl'), '4');
  expect(tooWide(form)).toHaveTextContent('12 in');
  expect(tooWide(form)).toHaveTextContent('3 Reihen');
});

it.each([
  ['rows', '40000', 'Höchstens 32.767'],
  ['rows', '40.000', 'Höchstens 32.767'],
  ['plants', '3000000000', 'Höchstens 2.147.483.647'],
  ['rows', '1,5', 'Ganze Zahl ab 1'],
  ['rows', '1.00', 'Ganze Zahl ab 1'],
] as const)('names the reason for %s "%s" (#3547)', (name, value, message) => {
  const editor = openEditor(sharedBedPlan);
  editor.run([name, value]);
  expect(editor.field(name)).toHaveAccessibleDescription(message);
  editor.save();
  expect(api.patch).not.toHaveBeenCalled();
});
