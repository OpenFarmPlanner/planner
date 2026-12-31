import { AxiosError, AxiosHeaders } from 'axios';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Crop, CropGrowingMethod } from '../../api/types';
import { CropGrowingMethodsSection } from '../CropGrowingMethodsSection';
import { emptyGrowingMethod } from '../growingMethods';
import { emptyTimingWindow } from '../timingWindows';

const api = vi.hoisted(() => ({ get: vi.fn(), updateGrowingMethods: vi.fn() }));
vi.mock('../../api/api', async () => ({
  ...await vi.importActual<typeof import('../../api/api')>('../../api/api'),
  cropAPI: api,
}));

const method = (fields: Partial<CropGrowingMethod>): CropGrowingMethod => ({ ...emptyGrowingMethod('direct_sowing'), ...fields });
const windowOf = (kind: 'direct_sowing' | 'planting' | 'harvest', start: number, end: number) => ({
  ...emptyTimingWindow(kind, 'decade'), start_month: start, start_decade: 'early' as const, end_month: end, end_decade: 'late' as const,
});
const SEED = method({
  id: 1, name: 'Saatzwiebel', growth_duration_days: 140, row_spacing_cm: 25, timing_windows: [windowOf('direct_sowing', 3, 4)],
});
const SETS = method({ id: 2, name: 'Steckzwiebel', cultivation_type: 'pre_cultivation' });
const ONION = {
  id: 7, name: 'Zwiebel', variety: '', cultivation_types: ['direct_sowing', 'pre_cultivation'], cultivation_type: 'direct_sowing',
  harvest_duration_days: 14, growing_methods: [SEED, SETS],
  effective_timing_windows: [{ ...windowOf('planting', 5, 5), inherited: false }, { ...windowOf('harvest', 7, 9), inherited: false }],
} as Crop;

const entries = () => screen.getAllByTestId('crop-growing-method-detail');
const openMenu = async (name: string, action: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Weitere Aktionen — ${name}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: action }));
};
const sentMethods = () => api.updateGrowingMethods.mock.calls[0][1] as CropGrowingMethod[];
const dialog = () => screen.getByRole('dialog');
const save = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Speichern' }));

describe('CropGrowingMethodsSection (#3096)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ data: ONION });
    api.updateGrowingMethods.mockImplementation((id: number, methods: CropGrowingMethod[]) => (
      Promise.resolve({ data: { ...ONION, id, growing_methods: methods } })));
  });

  it('shows each method with its values, its own windows and the crop windows it falls back to', () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    const [seed, sets] = entries();
    expect(within(seed).getByRole('heading', { name: /^Saatzwiebel.*Direktsaat$/ })).toBeInTheDocument();
    expect(seed).toHaveTextContent('Wachstumsdauer 140 Tage');
    expect(seed).toHaveTextContent('Reihenabstand 25 cm');
    expect(seed).toHaveTextContent('Direktsaat März bis April');
    // A direct-sowing method never plans with the crop's planting window.
    expect(within(seed).queryByTestId('timing-window-lane-planting')).toBeNull();
    expect(within(sets).getByTestId('timing-window-lane-planting')).toBeInTheDocument();
  });

  it('shows a perennial crop annual harvest window as a solid harvest lane on growing method year bars (#3121)', () => {
    const methodWithPlanting = method({
      id: 10, name: 'Frühjahrspflanzung', cultivation_type: 'pre_cultivation',
      growth_duration_days: 40, timing_windows: [windowOf('planting', 3, 4)],
    });
    const methodWithoutWindows = method({
      id: 11, name: 'Ohne Zeitfenster', cultivation_type: 'pre_cultivation',
    });
    const berry: Crop = {
      id: 20, name: 'Brombeere', variety: '', life_cycle: 'perennial', planning_type: 'perennial',
      cultivation_types: ['pre_cultivation'], cultivation_type: 'pre_cultivation',
      annual_harvest_window: '11-01/02-28',
      growing_methods: [methodWithPlanting, methodWithoutWindows],
      effective_timing_windows: [],
    };

    render(<CropGrowingMethodsSection crop={berry} onSaved={vi.fn()} />);
    const [withPlanting, withoutWindows] = entries();
    const withPlantingLane = within(withPlanting).getByTestId('timing-window-lane-harvest');
    expect(within(withPlantingLane).getByText('Ernte')).toBeInTheDocument();
    expect(within(withPlantingLane).getAllByTestId('timing-window-segment')).toHaveLength(2);
    expect(within(withPlanting).queryByTestId('timing-window-lane-computed-harvest')).toBeNull();
    expect(within(withPlanting).getAllByText('Ernte')).toHaveLength(1);
    expect(withPlanting).not.toHaveTextContent(/1\.?\s*Nov|28\.?\s*Feb|11-01|02-28|11\/01|02\/28/i);

    const withoutWindowsLane = within(withoutWindows).getByTestId('timing-window-lane-harvest');
    expect(within(withoutWindowsLane).getAllByTestId('timing-window-segment')).toHaveLength(2);
  });

  it('offers the add button for a crop without methods, and nothing when read-only', () => {
    const empty = { ...ONION, growing_methods: [] };
    const { rerender } = render(<CropGrowingMethodsSection crop={empty} onSaved={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Anbauverfahren' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Anbauverfahren hinzufügen' })).toBeEnabled();
    rerender(<CropGrowingMethodsSection crop={empty} />);
    expect(screen.queryByTestId('crop-growing-methods-detail')).toBeNull();
  });

  it('shows the methods of its Kultur read-only on a linked Sorte', () => {
    render(<CropGrowingMethodsSection onSaved={vi.fn()} crop={{
      ...ONION, id: 8, variety: 'Rote', crop_species: 3, growing_methods: [],
      effective_growing_methods: [{ ...SEED, id: 1, inherited: true }],
    } as Crop} />);
    expect(entries()).toHaveLength(1);
    expect(screen.getByText(/gelten auch für diese Sorte/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the methods of its Kultur read-only on a species-less Sorte (#3387)', () => {
    render(<CropGrowingMethodsSection onSaved={vi.fn()} crop={{
      ...ONION, id: 9, variety: 'Gelbe', crop_species: null, general_crop: ONION.id, growing_methods: [],
      effective_growing_methods: [{ ...SEED, id: 1, inherited: true }],
    } as Crop} />);
    expect(entries()).toHaveLength(1);
    expect(screen.getByText(/gelten auch für diese Sorte/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('adds one method to the list as stored now and shows the crop values it falls back to', async () => {
    const onSaved = vi.fn();
    // Someone else added a method since the page loaded.
    api.get.mockResolvedValue({ data: { ...ONION, growing_methods: [SEED, SETS, method({ id: 3, name: 'Neu' })] } });
    render(<CropGrowingMethodsSection crop={ONION} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Anbauverfahren hinzufügen' }));
    const name = within(dialog()).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    expect(within(dialog()).getByRole('spinbutton', { name: 'Erntedauer (Tage)' })).toHaveAttribute('placeholder', '14 (von der Kultur)');
    expect(within(dialog()).getByText('Von der Kultur: Juli bis September')).toBeInTheDocument();
    fireEvent.change(name, { target: { value: 'Winterzwiebel' } });
    fireEvent.change(within(dialog()).getByRole('spinbutton', { name: 'Wachstumsdauer (Tage)' }), { target: { value: '300' } });
    save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(sentMethods().map(({ id, name: sent }) => [id, sent])).toEqual([
      [1, 'Saatzwiebel'], [2, 'Steckzwiebel'], [3, 'Neu'], [undefined, 'Winterzwiebel']]);
    expect(sentMethods()[3]).toMatchObject({ cultivation_type: 'direct_sowing', growth_duration_days: 300, harvest_duration_days: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('edits a method in place and keeps its id', async () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saatzwiebel bearbeiten' }));
    fireEvent.change(within(dialog()).getByRole('spinbutton', { name: 'Reihenabstand (cm)' }), { target: { value: '30' } });
    save();
    await waitFor(() => expect(api.updateGrowingMethods).toHaveBeenCalledTimes(1));
    expect(sentMethods()[0]).toMatchObject({ id: 1, name: 'Saatzwiebel', row_spacing_cm: 30, growth_duration_days: 140 });
    expect(sentMethods()[1]).toMatchObject({ id: 2 });
  });

  it('opens a duplicate under its own name and stores it only on save', async () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    await openMenu('Saatzwiebel', 'Saatzwiebel duplizieren');
    expect(within(dialog()).getByRole('textbox', { name: 'Name' })).toHaveValue('Saatzwiebel (Kopie)');
    expect(api.updateGrowingMethods).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(api.updateGrowingMethods).toHaveBeenCalledTimes(1));
    expect(sentMethods()[2]).toMatchObject({ name: 'Saatzwiebel (Kopie)', growth_duration_days: 140 });
    expect(sentMethods()[2]).not.toHaveProperty('id');
  });

  it('moves a method and offers no move past either end', async () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Weitere Aktionen — Saatzwiebel' }));
    expect(await screen.findByRole('menuitem', { name: 'Saatzwiebel nach oben verschieben' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Saatzwiebel nach unten verschieben' }));
    await waitFor(() => expect(api.updateGrowingMethods).toHaveBeenCalledTimes(1));
    expect(sentMethods().map(({ id }) => id)).toEqual([2, 1]);
  });

  it('names the consequence for planting plans before it deletes', async () => {
    const onSaved = vi.fn();
    render(<CropGrowingMethodsSection crop={ONION} onSaved={onSaved} />);
    await openMenu('Steckzwiebel', 'Steckzwiebel löschen');
    expect(within(dialog()).getByText(/rechnen danach wieder mit den Werten der Kultur/)).toBeInTheDocument();
    expect(api.updateGrowingMethods).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(sentMethods().map(({ id }) => id)).toEqual([1]);
  });

  it('keeps the confirmation open with an error when deleting fails', async () => {
    api.updateGrowingMethods.mockRejectedValue(new Error('offline'));
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    await openMenu('Steckzwiebel', 'Steckzwiebel löschen');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Löschen' }));
    expect(await within(dialog()).findByText(/konnte nicht gelöscht werden/)).toBeInTheDocument();
  });

  it('refuses a missing or duplicate name at the field without a request', async () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Anbauverfahren hinzufügen' }));
    save();
    expect(await within(dialog()).findByText('Gib dem Anbauverfahren einen Namen.')).toBeInTheDocument();
    const name = within(dialog()).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: ' saatzwiebel ' } });
    save();
    expect(within(dialog()).getByText('Diese Kultur hat schon ein Anbauverfahren mit diesem Namen.')).toBeInTheDocument();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('shows a rejected value at its field and keeps the input', async () => {
    api.updateGrowingMethods.mockRejectedValue(new AxiosError('Bad Request', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 400, statusText: '', headers: {}, config: { headers: new AxiosHeaders() },
      data: { code: 'validation_error', field_errors: { growing_methods: { 1: { growth_duration_days: [{ code: 'max_value' }] } } } },
    }));
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Steckzwiebel bearbeiten' }));
    fireEvent.change(within(dialog()).getByRole('spinbutton', { name: 'Wachstumsdauer (Tage)' }), { target: { value: '90' } });
    save();
    expect(await within(dialog()).findByText('Gib ganze Tage von 0 bis 3650 an.')).toBeInTheDocument();
    expect(within(dialog()).getByRole('spinbutton', { name: 'Wachstumsdauer (Tage)' })).toHaveValue(90);
  });

  it('reports a method deleted elsewhere instead of recreating it', async () => {
    api.get.mockResolvedValue({ data: { ...ONION, growing_methods: [SETS] } });
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saatzwiebel bearbeiten' }));
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Säzwiebel' } });
    save();
    expect(await within(dialog()).findByText(/gibt es nicht mehr/)).toBeInTheDocument();
    expect(api.updateGrowingMethods).not.toHaveBeenCalled();
  });

  it('asks before it discards changes and closes an unchanged dialog directly', async () => {
    render(<CropGrowingMethodsSection crop={ONION} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saatzwiebel bearbeiten' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Saatzwiebel bearbeiten' }));
    fireEvent.change(within(dialog()).getByRole('textbox', { name: 'Name' }), { target: { value: 'Andere' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Abbrechen' }));
    expect(await screen.findByText('Änderungen verwerfen?')).toBeInTheDocument();
  });
});
