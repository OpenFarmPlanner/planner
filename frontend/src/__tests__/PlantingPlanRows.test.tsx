import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { PlantingPlanDetail } from '../api/types';
import { PlantingPlanRows } from '../planting-plans/PlantingPlanRows';

const api = vi.hoisted(() => ({ patch: vi.fn(), previousRowSettings: vi.fn() }));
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

  fireEvent.click(screen.getByRole('checkbox', { name: 'Reihen festlegen' }));
  const form = within(screen.getByRole('form', { name: 'Reihen festlegen' }));
  expect(form.queryByText('Ganze Zahl ab 1')).not.toBeInTheDocument();
  expect(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' })).toHaveValue('5');
  expect(form.getByRole('textbox', { name: 'Reihenabstand (cm)' })).toHaveValue('25');
  expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('');
  expect(form.queryByRole('button', { name: 'Reihenrichtung wechseln' })).not.toBeInTheDocument();
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '3' } });
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenlänge (m)' }), { target: { value: '5' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
  fireEvent.change(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' }), { target: { value: '25' } });
  expect(form.getByRole('status')).toHaveTextContent('15 m Reihen · 60 Pflanzen · bisher ≈ 320');
  expect(form.getByText('Übernommene Abstände folgen der Kultur.')).toBeInTheDocument();
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 3, row_length_m: 5, in_row_spacing_m: 0.25, row_spacing_m: null,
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
  expect(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' })).toHaveValue('2,51');
  fireEvent.change(form.getByRole('textbox', { name: 'Reihenanzahl' }), { target: { value: '2' } });
  expect(form.getByRole('status')).toHaveTextContent('4,03 m Reihen · 160 Pflanzen');
  fireEvent.click(form.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(api.patch).toHaveBeenCalledWith(7, {
    row_count: 2, row_length_m: 2.015, in_row_spacing_m: null, row_spacing_m: 0.2,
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
  expect(field('Abstand in der Reihe (cm)')).toHaveValue('4');
  expect(field('Reihenabstand (cm)')).toHaveValue('25');
  expect(form.getByRole('status')).toHaveTextContent('59,57 m Reihen · 1.484 Pflanzen');
  expect(api.patch).not.toHaveBeenCalled();

  fireEvent.click(form.getByRole('button', { name: 'Reihenrichtung wechseln' }));
  expect(field('Reihenlänge (m)')).toHaveValue('1,88');
  expect(field('Reihenanzahl')).toHaveValue('34');
  expect(field('Abstand in der Reihe (cm)')).toHaveValue('4');
  expect(field('Reihenabstand (cm)')).toHaveValue('25');
  fireEvent.change(field('Abstand in der Reihe (cm)'), { target: { value: '8' } });
  fireEvent.blur(field('Abstand in der Reihe (cm)'));
  fireEvent.click(form.getByRole('button', { name: 'Standardwerte wiederherstellen' }));
  expect(field('Abstand in der Reihe (cm)')).toHaveValue('4');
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
  expect(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' })).toHaveValue('30');
  expect(form.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  expect(api.patch).not.toHaveBeenCalled();
  unmount();

  renderRows({ ...rowPlan, layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 5, direction: 'along_length' } });
  expect(screen.queryByRole('button', { name: 'Reihen bearbeiten' })).not.toBeInTheDocument();
  expect(screen.getByText('Entferne zuerst die grafische Platzierung, um Reihen hier zu ändern.')).toBeVisible();
});

it('marks a missing in-row spacing instead of guessing a count', () => {
  renderRows({ ...rowPlan, in_row_spacing_m: null, crop_in_row_spacing_m: null, plants_count: null });
  expect(screen.getByText('Fehlt: Abstand in der Reihe')).toBeInTheDocument();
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
    row_count: 1, row_length_m: 4, row_spacing_m: 0.25, in_row_spacing_m: 0.1,
  }, undefined));
});
