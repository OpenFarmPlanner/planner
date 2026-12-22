import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Crop, CropCompanion } from '../../api/types';
import { CropCompanionEditor } from '../CropCompanionEditor';
import { resetPlantFamiliesCache } from '../plantFamilies';

const api = vi.hoisted(() => ({ listForCrop: vi.fn(), replace: vi.fn(), families: vi.fn(), species: vi.fn() }));
vi.mock('../../api/api', async () => ({
  ...await vi.importActual<typeof import('../../api/api')>('../../api/api'),
  cropCompanionAPI: { listForCrop: api.listForCrop, replace: api.replace },
  plantFamilyAPI: { list: api.families },
  cropSpeciesAPI: { list: api.species },
}));

const crops = [
  { id: 1, name: 'Stored tomato', crop_display_name: 'Tomate', variety: '' },
  { id: 2, name: 'Stored potato', crop_display_name: 'Kartoffel', variety: '' },
  { id: 3, name: 'Basilikum', variety: '' },
] as Crop[];
const pair: CropCompanion = {
  id: 10, crop: 2, companion_crop: 1, companion_family: null, companion_text: '',
  kind: 'bad', reason: 'competition', note: 'Quelle DE', notes: { de: 'Quelle DE', en: 'Source EN', fr: 'Source FR' },
};
const open = (crop = crops[0]) => {
  const onClose = vi.fn();
  const onSaved = vi.fn().mockResolvedValue(undefined);
  render(<CropCompanionEditor crop={crop} crops={crops} onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved };
};
const editPotato = async () => fireEvent.click(await screen.findByRole('button', { name: 'Kartoffel bearbeiten' }));
const chooseLanguage = (name: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Sprache der Nachbarnotizen' }));
  fireEvent.click(screen.getByRole('option', { name }));
};

describe('CropCompanionEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPlantFamiliesCache();
    api.families.mockResolvedValue({ data: [{ botanical_name: 'Brassicaceae', translations: { de: 'Kreuzblütler' }, default_rotation_break_years: 3 }] });
    api.listForCrop.mockResolvedValue({ data: [pair] });
    api.replace.mockResolvedValue({ data: [] });
    api.species.mockResolvedValue({ data: { results: [] } });
  });

  const typeGroupName = async () => {
    api.species.mockResolvedValue({ data: { results: [{
      id: 90, name: 'Lauch', display_name: 'Lauch', family: '', is_species_group: true,
      species_group: { member_names: ['Porree'] },
    }] } });
    const handlers = open();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const input = screen.getByRole('combobox', { name: 'Nachbar' });
    // The group is loaded once its option is listed.
    await user.click(input);
    await user.type(input, 'Lau');
    await screen.findByRole('option', { name: 'Lauch (alle Kulturarten)' });
    await user.type(input, 'ch');
    return { ...handlers, user, input };
  };

  it('resolves a typed name on Enter without saving, and saves on the next Enter', async () => {
    const { user, input, onClose } = await typeGroupName();

    await user.keyboard('{Enter}');

    expect(input).toHaveValue('Lauch (alle Kulturarten)');
    expect(api.replace).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Enter}');

    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ companion_species: 90, companion_text: '' }),
    ])));
  });

  it('keeps the field focused while the move and delete buttons of its row are pressed', async () => {
    const { input } = await typeGroupName();
    const row = within(screen.getByTestId('crop-companion-form-row'));

    for (const name of ['Zu den schlechten Nachbarn verschieben', 'Nachbar entfernen']) {
      expect(fireEvent.mouseDown(row.getByRole('button', { name }))).toBe(false);
    }
    expect(input).toHaveFocus();
  });

  it.each([
    ['Schließen'],
    ['Guten Nachbarn hinzufügen'],
    ['Schlechten Nachbarn hinzufügen'],
  ])('leaves the field only after the click on "%s" and resolves the typed name', async (name) => {
    const { user, input } = await typeGroupName();
    const button = screen.getByRole('button', { name });

    expect(fireEvent.mouseDown(button)).toBe(false);
    expect(input).toHaveFocus();
    expect(input).toHaveValue('Lauch');
    await user.click(button);

    expect(await screen.findByText('Lauch (alle Kulturarten)')).toBeInTheDocument();
  });

  it('starts compact, edits the reciprocal pair on its owner and preserves other note languages', async () => {
    const { onSaved, onClose } = open();
    await screen.findByRole('button', { name: 'Kartoffel bearbeiten' });
    expect(screen.getByText('Gilt für alle Sorten von Tomate.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Nachbar' })).not.toBeInTheDocument();
    await editPotato();
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Neue Quelle DE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zu den guten Nachbarn verschieben' }));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, [{
      companion_crop: 2, companion_family: null, companion_text: '', kind: 'good', reason: 'competition',
      notes: { de: 'Neue Quelle DE' },
    }]));
    expect(onSaved).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps a deliberate deletion when switching back to an untouched language', async () => {
    open();
    await editPotato();
    chooseLanguage('Français');
    const note = screen.getByRole('textbox', { name: 'Notiz' });
    expect(note).toHaveValue('Source FR');
    fireEvent.change(note, { target: { value: '' } });
    chooseLanguage('English');
    expect(note).toHaveValue('Source EN');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, [{
      companion_crop: 2, companion_family: null, companion_text: '', kind: 'bad', reason: 'competition',
      notes: { fr: '' },
    }]));
  });

  it('uses the visible note as a default when replacing the target', async () => {
    open();
    await editPotato();
    chooseLanguage('English');
    fireEvent.change(screen.getByRole('combobox', { name: 'Nachbar' }), { target: { value: 'Basilikum' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, [{
      companion_crop: 3, companion_family: null, companion_text: '', kind: 'bad', reason: 'competition',
      initial_notes: { en: 'Source EN' },
    }]));
  });

  it('adds a free-text neighbour without modifying existing pairs', async () => {
    open();
    await screen.findByRole('button', { name: 'Kartoffel bearbeiten' });
    chooseLanguage('Français');
    fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Nachbar' }), { target: { value: 'Dill' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Note pour aneth' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, [
      { companion_crop: 2, companion_family: null, companion_text: '', kind: 'bad', reason: 'competition' },
      { companion_crop: null, companion_family: null, companion_text: 'Dill', kind: 'good', reason: 'other', notes: { fr: 'Note pour aneth' } },
    ]));
  });

  it('prevents a conflicting duplicate across good and bad groups', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Nachbar' }), { target: { value: 'Kartoffel' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Dieser Nachbar ist bereits erfasst.')).toBeInTheDocument();
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('removes the final pair through the same atomic replace operation', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Nachbar entfernen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, []));
  });

  it('retains drafts after a save failure and can retry', async () => {
    api.replace.mockRejectedValueOnce(new Error('offline'));
    open();
    await editPotato();
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('Die Nachbarn konnten nicht gespeichert werden. Deine Änderungen bleiben erhalten.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('Keep this draft');
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledTimes(2));
  });

  it('blocks writes after a failed load and retries loading safely', async () => {
    api.listForCrop.mockRejectedValueOnce(new Error('offline'));
    open();
    const alert = await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' })).toBeDisabled();
    fireEvent.click(within(alert).getByRole('button'));
    expect(await screen.findByRole('button', { name: 'Kartoffel bearbeiten' })).toBeInTheDocument();
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('confirms discarding unsaved edits without making any write', async () => {
    const { onClose } = open();
    await editPotato();
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Unsaved' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(await screen.findByText('Änderungen verwerfen?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Verwerfen' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('cannot save a variety as the owner', async () => {
    open({ ...crops[0], variety: 'Roma', general_crop: 1 });
    await screen.findByRole('button', { name: 'Kartoffel bearbeiten' });
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('dialog', { name: 'Mischkultur bearbeiten' }));
    expect(api.replace).not.toHaveBeenCalled();
  });

  it('keeps only the selected row expanded and preserves an informational row verbatim', async () => {
    const prose = 'No specific bad neighbors known — all-rounder';
    api.listForCrop.mockResolvedValue({ data: [pair, { ...pair, id: 11, crop: 1, companion_crop: null, companion_text: prose, reason: 'other', note: '', notes: {} }] });
    open();
    await editPotato();
    fireEvent.click(screen.getByRole('button', { name: `${prose} bearbeiten` }));
    expect(screen.getAllByRole('combobox', { name: 'Nachbar' })).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'Nachbar' })).toHaveValue(prose);
    fireEvent.click(screen.getByRole('button', { name: 'Kartoffel bearbeiten' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Updated only this note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ companion_text: prose, kind: 'bad', reason: 'other' }),
    ])));
  });

  it('adds a whole family using the shared target resolver', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Nachbar' }), { target: { value: 'Kreuzblütler' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(api.replace).toHaveBeenCalledWith(1, expect.arrayContaining([
      expect.objectContaining({ companion_family: 'Brassicaceae', companion_crop: null, companion_text: '', kind: 'good' }),
    ])));
  });

  it('refreshes owner and target labels without refetching or losing a note draft', async () => {
    const props = { crop: crops[0], crops, onClose: vi.fn(), onSaved: vi.fn().mockResolvedValue(undefined) };
    const { rerender } = render(<CropCompanionEditor {...props} />);
    await editPotato();
    fireEvent.change(screen.getByRole('textbox', { name: 'Notiz' }), { target: { value: 'Unsaved note' } });
    rerender(<CropCompanionEditor {...props} crops={crops.map(crop => ({
      ...crop, crop_display_name: crop.id === 1 ? 'Updated tomato' : 'Updated potato',
    }))} />);
    expect(screen.getByRole('heading', { name: 'Updated tomato' })).toBeInTheDocument();
    expect(screen.getByText('Gilt für alle Sorten von Updated tomato.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Nachbar' })).toHaveValue('Updated potato');
    expect(screen.getByRole('textbox', { name: 'Notiz' })).toHaveValue('Unsaved note');
    expect(api.listForCrop).toHaveBeenCalledTimes(1);
  });
});
