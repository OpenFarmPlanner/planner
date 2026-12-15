import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CropSpecies } from '../api/types';
import { CropSpeciesEditDialog } from '../crop-library/components/CropSpeciesEditDialog';
import { buildCropSpeciesPatch } from '../crop-library/cropSpeciesPatch';
import i18n from '../i18n/config';

const apiMocks = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return { ...actual, cropSpeciesAPI: { ...actual.cropSpeciesAPI, get: apiMocks.get, update: apiMocks.update } };
});

const species: CropSpecies = {
  id: 5,
  name: 'Cucumber',
  display_name: 'Gurke',
  scientific_name: 'Cucumis sativus',
  eppo_code: 'CUMSA',
  eppo_source_url: 'https://gd.eppo.int/taxon/CUMSA',
  status: 'published',
  translations: [
    { language_code: 'de', common_name: 'Gurke', synonyms: ['Salatgurke'], regional_names: { austria: 'Kukumer' } },
    { language_code: 'en', common_name: 'Cucumber', synonyms: [], regional_names: {} },
  ],
};

const renderDialog = (onClose = vi.fn(), onSaved = vi.fn()) => {
  render(
    <I18nextProvider i18n={i18n}>
      <CropSpeciesEditDialog speciesId={5} onClose={onClose} onSaved={onSaved} />
    </I18nextProvider>,
  );
  return { onClose, onSaved };
};

describe('CropSpeciesEditDialog', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    vi.clearAllMocks();
    apiMocks.get.mockResolvedValue({ data: species });
    apiMocks.update.mockImplementation((_id: number, patch: object) => Promise.resolve({ data: { ...species, ...patch } }));
  });

  it('loads the species, shows its name read-only and the shared-change notice', async () => {
    renderDialog();

    const dialog = await screen.findByRole('dialog', { name: 'Kulturart bearbeiten' });
    expect(await within(dialog).findByLabelText(/EPPO-Code/)).toHaveValue('CUMSA');
    expect(apiMocks.get).toHaveBeenCalledWith(5);
    expect(within(dialog).getByText('Gurke')).toBeInTheDocument();
    expect(within(dialog).getByText('Änderungen gelten für alle Einträge und Sorten dieser Kulturart.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Lateinischer Name der Kulturart')).toHaveValue('Cucumis sativus');
    expect(within(dialog).getByLabelText('Synonyme (Deutsch)')).toHaveValue('Salatgurke');
    expect(within(dialog).queryByLabelText(/Quellen-URL/)).not.toBeInTheDocument();
  });

  it('shows an error when the species cannot be loaded', async () => {
    apiMocks.get.mockRejectedValue(new Error('boom'));
    renderDialog();

    expect(await screen.findByText('Die Kulturart konnte nicht geladen werden.')).toBeInTheDocument();
  });

  it('saving only the Latin name leaves the EPPO fields and synonyms out of the request', async () => {
    const user = userEvent.setup();
    const { onClose, onSaved } = renderDialog();

    const latin = await screen.findByLabelText('Lateinischer Name der Kulturart');
    await user.clear(latin);
    await user.type(latin, 'Cucumis sativus L.');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(5, { scientific_name: 'Cucumis sativus L.' }));
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 5, scientific_name: 'Cucumis sativus L.' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('saving only synonyms sends every stored language and no EPPO or Latin name field', async () => {
    const user = userEvent.setup();
    renderDialog();

    const synonyms = await screen.findByLabelText('Synonyme (Deutsch)');
    await user.type(synonyms, ', Schlangengurke');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(5, {
      translations: [
        { language_code: 'de', common_name: 'Gurke', synonyms: ['Salatgurke', 'Schlangengurke'], regional_names: { austria: 'Kukumer' } },
        { language_code: 'en', common_name: 'Cucumber', synonyms: [], regional_names: {} },
      ],
    }));
  });

  it('derives the source URL from a changed code and clears both when the code is cleared', async () => {
    const user = userEvent.setup();
    renderDialog();

    const code = await screen.findByLabelText(/EPPO-Code/);
    await user.clear(code);
    await user.type(code, 'sollc');
    expect(screen.getByRole('link', { name: 'In der EPPO-Datenbank prüfen' })).toHaveAttribute('href', 'https://gd.eppo.int/taxon/SOLLC');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(apiMocks.update).toHaveBeenLastCalledWith(5, {
      eppo_code: 'SOLLC', eppo_source_url: 'https://gd.eppo.int/taxon/SOLLC',
    }));
  });

  it('clears the EPPO code and its URL together', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.clear(await screen.findByLabelText(/EPPO-Code/));
    expect(screen.queryByRole('link', { name: 'In der EPPO-Datenbank prüfen' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(5, { eppo_code: '', eppo_source_url: '' }));
  });

  it('blocks an invalid code with a field error and no request', async () => {
    const user = userEvent.setup();
    renderDialog();

    const code = await screen.findByLabelText(/EPPO-Code/);
    await user.clear(code);
    await user.type(code, 'ab');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(screen.getByText('Ein EPPO-Code besteht aus 5 oder 6 Buchstaben oder Ziffern.')).toBeInTheDocument();
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(apiMocks.update).not.toHaveBeenCalled();
  });

  it('closes without a request when nothing changed', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    await screen.findByLabelText(/EPPO-Code/);
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(apiMocks.update).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the dialog open and reports an error when saving fails', async () => {
    const user = userEvent.setup();
    apiMocks.update.mockRejectedValue(new Error('boom'));
    const { onClose, onSaved } = renderDialog();

    const latin = await screen.findByLabelText('Lateinischer Name der Kulturart');
    await user.type(latin, ' L.');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(apiMocks.update).toHaveBeenCalled());
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled());
  });
});

describe('buildCropSpeciesPatch', () => {
  const draft = { scientificName: 'Cucumis sativus', eppoCode: 'CUMSA', synonyms: { de: 'Salatgurke', en: '' } };

  it('is empty for an unchanged draft, ignoring spacing and case of the code', () => {
    expect(buildCropSpeciesPatch(species, draft)).toEqual({});
    expect(buildCropSpeciesPatch(species, { ...draft, scientificName: ' Cucumis   sativus ', eppoCode: ' cumsa ' })).toEqual({});
  });
});
