import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import { I18nextProvider } from 'react-i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CropSpecies } from '../api/types';
import { CropSpeciesEditDialog } from '../crop-library/components/CropSpeciesEditDialog';
import { buildCropSpeciesPatch } from '../crop-library/cropSpeciesPatch';
import i18n from '../i18n/config';

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  list: vi.fn(),
  unflagPreview: vi.fn(),
  unflag: vi.fn(),
}));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return {
    ...actual,
    cropSpeciesAPI: {
      ...actual.cropSpeciesAPI,
      get: apiMocks.get,
      update: apiMocks.update,
      list: apiMocks.list,
      unflagPreview: apiMocks.unflagPreview,
      unflag: apiMocks.unflag,
    },
  };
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

const createDuplicateConflictError = (
  conflicts: Array<{ language_code: string; species_id: number; species_name: string; species_display_name?: string }>,
) => new axios.AxiosError(
  'Conflict',
  'ERR_BAD_REQUEST',
  undefined,
  undefined,
  {
    status: 409,
    statusText: 'Conflict',
    headers: {},
    config: {} as never,
    data: {
      code: 'duplicate_species_translation',
      detail: 'Another published crop species already uses this common name in this language.',
      conflicts,
    },
  },
);

describe('CropSpeciesEditDialog', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    vi.clearAllMocks();
    apiMocks.get.mockResolvedValue({ data: species });
    apiMocks.list.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.update.mockImplementation((_id: number, patch: object) => Promise.resolve({ data: { ...species, ...patch } }));
  });

  it('loads the species, shows all supported languages with stored names read-only and missing synonym fields disabled', async () => {
    renderDialog();

    const dialog = await screen.findByRole('dialog', { name: 'Kulturart bearbeiten' });
    expect(await within(dialog).findByLabelText(/EPPO-Code/)).toHaveValue('CUMSA');
    expect(apiMocks.get).toHaveBeenCalledWith(5);
    expect(within(dialog).getByText('Änderungen gelten für alle Einträge und Sorten dieser Kulturart.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Lateinischer Name der Kulturart')).toHaveValue('Cucumis sativus');
    expect(within(dialog).queryByLabelText(/Quellen-URL/)).not.toBeInTheDocument();

    // All languages appear in canonical order with active UI language (de) first.
    const rows = within(dialog).getAllByTestId(/^species-language-row-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'species-language-row-de',
      'species-language-row-en',
      'species-language-row-fr',
      'species-language-row-es',
      'species-language-row-it',
      'species-language-row-pt',
      'species-language-row-nl',
      'species-language-row-sv',
    ]);

    // Existing names stay read-only text (no editable input).
    expect(within(rows[0]).getByText('Gurke')).toBeInTheDocument();
    expect(within(rows[0]).queryByRole('textbox', { name: 'Name (Deutsch)' })).not.toBeInTheDocument();
    expect(within(rows[0]).getByLabelText('Synonyme (Deutsch)')).toHaveValue('Salatgurke');
    expect(within(rows[1]).getByText('Cucumber')).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('textbox', { name: 'Name (Englisch)' })).not.toBeInTheDocument();

    // Missing languages show an editable name field and a disabled synonym field with visible accessible helper text.
    const frRow = rows[2];
    expect(within(frRow).getByRole('textbox', { name: 'Name (Französisch)' })).toHaveValue('');
    const frSynonyms = within(frRow).getByLabelText('Synonyme (Französisch)');
    expect(frSynonyms).toBeDisabled();
    expect(frSynonyms).toHaveAccessibleDescription('Trage zuerst einen Namen in dieser Sprache ein.');
  });

  it('orders the active UI language first followed by the remaining supported languages', async () => {
    await i18n.changeLanguage('fr');
    renderDialog();

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByLabelText(/OEPP|EPPO/i);
    const rows = within(dialog).getAllByTestId(/^species-language-row-/);
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'species-language-row-fr',
      'species-language-row-de',
      'species-language-row-en',
      'species-language-row-es',
      'species-language-row-it',
      'species-language-row-pt',
      'species-language-row-nl',
      'species-language-row-sv',
    ]);
  });

  it('shows an error when the species cannot be loaded', async () => {
    apiMocks.get.mockRejectedValue(new Error('boom'));
    renderDialog();

    expect(await screen.findByText('Die Kulturart konnte nicht geladen werden.')).toBeInTheDocument();
  });

  it('saving only the Latin name leaves the EPPO fields and translations out of the request', async () => {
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

  it('lets a moderator add a missing language name with synonyms without creating empty translations', async () => {
    const user = userEvent.setup();
    const { onClose, onSaved } = renderDialog();

    const frName = await screen.findByRole('textbox', { name: 'Name (Französisch)' });
    const frSynonyms = screen.getByLabelText('Synonyme (Französisch)');
    expect(frSynonyms).toBeDisabled();

    await user.type(frName, 'Concombre');
    expect(frSynonyms).toBeEnabled();
    await user.type(frSynonyms, 'Concombre long, Cornichon');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(5, {
      translations: [
        { language_code: 'de', common_name: 'Gurke', synonyms: ['Salatgurke'], regional_names: { austria: 'Kukumer' } },
        { language_code: 'en', common_name: 'Cucumber', synonyms: [], regional_names: {} },
        { language_code: 'fr', common_name: 'Concombre', synonyms: ['Concombre long', 'Cornichon'], regional_names: {} },
      ],
    }));
    expect(onSaved).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('shows an inline error and focuses the name field if a new name is cleared while synonyms remain', async () => {
    const user = userEvent.setup();
    renderDialog();

    const frName = await screen.findByRole('textbox', { name: 'Name (Französisch)' });
    const frSynonyms = screen.getByLabelText('Synonyme (Französisch)');

    await user.type(frName, 'Concombre');
    await user.type(frSynonyms, 'Cornichon');
    await user.clear(frName);
    expect(frSynonyms).toHaveValue('Cornichon');

    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(apiMocks.update).not.toHaveBeenCalled();
    expect(frName).toHaveAttribute('aria-invalid', 'true');
    expect(frName).toHaveAccessibleDescription('Trage einen Namen in dieser Sprache ein oder entferne die Synonyme.');
    expect(frName).toHaveFocus();

    // Clearing the synonyms clears the error and re-disables the synonym field.
    await user.clear(frSynonyms);
    expect(frName).toHaveAttribute('aria-invalid', 'false');
    expect(frSynonyms).toBeDisabled();
  });

  it('maps backend duplicate-name conflicts to the affected language field and keeps other inputs', async () => {
    const user = userEvent.setup();
    apiMocks.update.mockRejectedValueOnce(createDuplicateConflictError([
      {
        language_code: 'fr',
        species_id: 99,
        species_name: 'Carrot',
        species_display_name: 'Karotte',
      },
    ]));
    const { onClose, onSaved } = renderDialog();

    const latin = await screen.findByLabelText('Lateinischer Name der Kulturart');
    await user.clear(latin);
    await user.type(latin, 'Cucumis sativus L.');

    const frName = screen.getByRole('textbox', { name: 'Name (Französisch)' });
    await user.type(frName, 'Carotte');
    await user.type(screen.getByLabelText('Synonyme (Französisch)'), 'Alias FR');

    const itName = screen.getByRole('textbox', { name: 'Name (Italienisch)' });
    await user.type(itName, 'Cetriolo');

    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(frName).toHaveAttribute('aria-invalid', 'true'));
    expect(frName).toHaveAccessibleDescription('Diesen Namen trägt bereits die Kulturart „Karotte“.');
    expect(frName).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    // All other typed inputs remain untouched.
    expect(latin).toHaveValue('Cucumis sativus L.');
    expect(screen.getByLabelText('Synonyme (Französisch)')).toHaveValue('Alias FR');
    expect(itName).toHaveValue('Cetriolo');

    // Editing the conflicting name clears the field error.
    await user.clear(frName);
    await user.type(frName, 'Concombre');
    expect(frName).toHaveAttribute('aria-invalid', 'false');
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

  it('blocks an invalid code with a field error, focuses it and sends no request', async () => {
    const user = userEvent.setup();
    renderDialog();

    const code = await screen.findByLabelText(/EPPO-Code/);
    await user.clear(code);
    await user.type(code, 'ab');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(screen.getByText('Ein EPPO-Code besteht aus 5 oder 6 Buchstaben oder Ziffern.')).toBeInTheDocument();
    expect(code).toHaveAttribute('aria-invalid', 'true');
    expect(code).toHaveFocus();
    expect(apiMocks.update).not.toHaveBeenCalled();
  });

  it('submits cleanly via Enter key without double submission', async () => {
    const user = userEvent.setup();
    let resolveUpdate: ((value: { data: CropSpecies }) => void) | undefined;
    apiMocks.update.mockImplementationOnce(
      () => new Promise<{ data: CropSpecies }>((resolve) => { resolveUpdate = resolve; }),
    );
    const { onClose } = renderDialog();

    const frName = await screen.findByRole('textbox', { name: 'Name (Französisch)' });
    await user.type(frName, 'Concombre{Enter}');
    await user.type(frName, '{Enter}');

    expect(apiMocks.update).toHaveBeenCalledTimes(1);
    resolveUpdate?.({ data: species });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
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

  it('shows group membership and warns before saving when a scientific name edit moves a species into a flagged group', async () => {
    const user = userEvent.setup();
    const tomatoGroup: CropSpecies = {
      id: 79,
      name: 'Tomate',
      display_name: 'Tomate',
      scientific_name: 'Solanum lycopersicum',
      status: 'published',
      is_species_group: true,
    };
    apiMocks.list.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [tomatoGroup] } });
    apiMocks.get.mockResolvedValue({
      data: {
        ...species,
        id: 80,
        name: 'Fleischtomate',
        display_name: 'Fleischtomate',
        scientific_name: 'Solanum pimpinellifolium',
        is_species_group: false,
        can_be_species_group: true,
        species_group: null,
      },
    });
    const { onSaved } = renderDialog();

    const latin = await screen.findByLabelText('Lateinischer Name der Kulturart');
    await user.clear(latin);
    await user.type(latin, 'Solanum lycopersicum var. cerasiforme');

    expect(await screen.findByTestId('species-group-change-warning')).toHaveTextContent('Tomate');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(apiMocks.update).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Trotzdem speichern' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Trotzdem speichern' }));
    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(80, {
      scientific_name: 'Solanum lycopersicum var. cerasiforme',
    }));
    expect(onSaved).toHaveBeenCalled();
  });

  it('names the translated species group in the membership summary of a member species', async () => {
    apiMocks.get.mockResolvedValue({
      data: {
        ...species,
        id: 80,
        name: 'Beefsteak tomato',
        display_name: 'Fleischtomate',
        scientific_name: 'Solanum lycopersicum',
        is_species_group: false,
        can_be_species_group: false,
        species_group: {
          id: 79, name: 'Tomato', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 5,
        },
      },
    });
    renderDialog();

    expect(await screen.findByTestId('species-group-membership-summary'))
      .toHaveTextContent('Gehört zur Sammelart Tomate (5 Kulturarten)');
  });

  it('names the translated existing species group when the binomial is already flagged', async () => {
    const tomatoGroup: CropSpecies = {
      id: 79,
      name: 'Tomato',
      display_name: 'Tomate',
      scientific_name: 'Solanum lycopersicum',
      status: 'published',
      is_species_group: true,
    };
    apiMocks.list.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [tomatoGroup] } });
    apiMocks.get.mockResolvedValue({
      data: {
        ...species,
        id: 80,
        name: 'Beefsteak tomato',
        display_name: 'Fleischtomate',
        scientific_name: 'Solanum lycopersicum',
        is_species_group: false,
        can_be_species_group: true,
        species_group: null,
      },
    });
    renderDialog();

    expect(await screen.findByText(
      'Für diesen botanischen Artnamen ist bereits „Tomate“ als Sammelart markiert.',
    )).toBeInTheDocument();
    expect(screen.getByLabelText('Als Sammelart für Nachbarschaften verwenden')).toBeDisabled();
  });

  const tomatoMember: CropSpecies = {
    ...species,
    id: 80,
    name: 'Beefsteak tomato',
    display_name: 'Fleischtomate',
    scientific_name: 'Solanum lycopersicum',
    is_species_group: false,
    can_be_species_group: false,
    species_group: {
      id: 79, name: 'Tomato', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 5,
    },
  };

  it.each([
    ['are still loading', () => new Promise(() => {})],
    ['could not be loaded', () => Promise.reject(new Error('network'))],
  ])('does not warn about leaving the group or hold back saving while the groups %s', async (_state, listGroups) => {
    const user = userEvent.setup();
    apiMocks.list.mockImplementation(listGroups);
    apiMocks.get.mockResolvedValue({ data: tomatoMember });
    renderDialog();

    const synonyms = await screen.findByLabelText('Synonyme (Deutsch)');
    await waitFor(() => expect(apiMocks.list).toHaveBeenCalled());
    expect(screen.queryByTestId('species-group-change-warning')).not.toBeInTheDocument();

    await user.type(synonyms, ', Ochsenherz');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledTimes(1));
    expect(apiMocks.update).toHaveBeenCalledWith(80, expect.objectContaining({ translations: expect.any(Array) }));
  });

  it('warns before saving when a scientific name edit moves a member species out of its group', async () => {
    const user = userEvent.setup();
    const tomatoGroup: CropSpecies = {
      id: 79,
      name: 'Tomato',
      display_name: 'Tomate',
      scientific_name: 'Solanum lycopersicum',
      status: 'published',
      is_species_group: true,
    };
    apiMocks.list.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [tomatoGroup] } });
    apiMocks.get.mockResolvedValue({ data: tomatoMember });
    renderDialog();

    const latin = await screen.findByLabelText('Lateinischer Name der Kulturart');
    await waitFor(() => expect(apiMocks.list).toHaveBeenCalled());
    expect(screen.queryByTestId('species-group-change-warning')).not.toBeInTheDocument();

    await user.clear(latin);
    await user.type(latin, 'Solanum pimpinellifolium');

    expect(await screen.findByTestId('species-group-change-warning'))
      .toHaveTextContent('nicht mehr zur Sammelart „Tomate“');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(apiMocks.update).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Trotzdem speichern' }));
    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(80, { scientific_name: 'Solanum pimpinellifolium' }));
  });

  it('allows flagging a plain binomial species and disables the checkbox on infraspecific names', async () => {
    const user = userEvent.setup();
    apiMocks.get.mockResolvedValue({
      data: {
        ...species,
        is_species_group: false,
        can_be_species_group: true,
        species_group: null,
      },
    });
    renderDialog();

    const checkbox = await screen.findByLabelText('Als Sammelart für Nachbarschaften verwenden');
    expect(checkbox).toBeEnabled();
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(apiMocks.update).toHaveBeenCalledWith(5, { is_species_group: true }));
  });

  it('opens the unflag preview dialog for a flagged species group and splits on confirm', async () => {
    const user = userEvent.setup();
    const flaggedSpecies: CropSpecies = {
      ...species,
      id: 79,
      name: 'Tomate',
      display_name: 'Tomate',
      scientific_name: 'Solanum lycopersicum',
      is_species_group: true,
      can_be_species_group: true,
      species_group: {
        id: 79, name: 'Tomate', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 3,
      },
    };
    apiMocks.get.mockResolvedValue({ data: flaggedSpecies });
    apiMocks.unflagPreview.mockResolvedValue({
      data: {
        species_id: 79,
        species_name: 'Tomate',
        species_display_name: 'Tomate',
        member_species: [
          { id: 79, name: 'Tomate', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum' },
          { id: 80, name: 'Cherrytomate', display_name: 'Cherrytomate', scientific_name: 'Solanum lycopersicum var. cerasiforme' },
        ],
        library_relation_count: 1,
        project_relation_count: 1,
        total_dependent_count: 2,
        library_relations: [
          { public_crop_id: 10, display_name: 'Basilikum', kind: 'good', split_species_count: 2 },
        ],
        project_relations: [
          { source_species_id: 11, source_species_display_name: 'Basilikum', kind: 'good', target_crop_count: 2 },
        ],
      },
    });
    apiMocks.unflag.mockResolvedValue({
      data: {
        species: { ...flaggedSpecies, is_species_group: false, species_group: null },
        split_project_relations: 1,
        created_project_relations: 2,
        fallback_project_relations: 0,
        split_library_entries: 1,
      },
    });
    const { onSaved } = renderDialog();

    expect(await screen.findByText('Sammelart (3 Kulturarten)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sammelart-Markierung entfernen' }));

    await waitFor(() => expect(apiMocks.unflagPreview).toHaveBeenCalledWith(79));
    expect(await screen.findByTestId('unflag-library-relations')).toHaveTextContent('Basilikum');
    expect(screen.getByTestId('unflag-project-relations')).toHaveTextContent('Basilikum');

    await user.click(screen.getByRole('button', { name: 'Aufteilen und Markierung entfernen' }));
    await waitFor(() => expect(apiMocks.unflag).toHaveBeenCalledWith(79, true));
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: 79, is_species_group: false }));
  });
});

describe('buildCropSpeciesPatch', () => {
  const draft = {
    scientificName: 'Cucumis sativus',
    eppoCode: 'CUMSA',
    addedNames: {},
    synonyms: { de: 'Salatgurke', en: '' },
  };

  it('is empty for an unchanged draft, ignoring spacing and case of the code', () => {
    expect(buildCropSpeciesPatch(species, draft)).toEqual({});
    expect(buildCropSpeciesPatch(species, { ...draft, scientificName: ' Cucumis   sativus ', eppoCode: ' cumsa ' })).toEqual({});
  });

  it('appends newly added languages while keeping stored names, regional names and omitting empty languages', () => {
    expect(buildCropSpeciesPatch(species, {
      ...draft,
      addedNames: { de: 'Should Be Ignored', fr: '  Concombre  ', es: '   ' },
      synonyms: { ...draft.synonyms, fr: 'Cornichon, Concombre long' },
    })).toEqual({
      translations: [
        { language_code: 'de', common_name: 'Gurke', synonyms: ['Salatgurke'], regional_names: { austria: 'Kukumer' } },
        { language_code: 'en', common_name: 'Cucumber', synonyms: [], regional_names: {} },
        { language_code: 'fr', common_name: 'Concombre', synonyms: ['Cornichon', 'Concombre long'], regional_names: {} },
      ],
    });
  });
});
