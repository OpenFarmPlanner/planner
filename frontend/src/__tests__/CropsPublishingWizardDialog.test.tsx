import type { ReactElement } from 'react';
import type { PublicCropSyncSubmitResult } from '../crops/publicCropSync';
import i18n from '../i18n/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { CropsPublishingWizardDialog } from '../pages/CropsPublishingWizardDialog';
import type { Crop, PublicCrop } from '../api/types';
import { mockPopupLayout } from '../test-utils/mockPopupLayout';
import { ContributorTrustActive } from './helpers/contributorTrust';

// The species field now searches the (mocked) server on every keystroke with
// a real 250ms debounce (see `useCropSpeciesSearch`) instead of filtering an
// already-loaded list — `findBy*`/`findAllBy*`'s default 1s timeout can be
// too tight for that plus `userEvent.type`'s own per-keystroke delay.
configure({ asyncUtilTimeout: 3000 });

const {
  cropSpeciesListMock,
  cropSpeciesProposeMock,
  publicCropListMock,
  publicCropGetMock,
  publishPreviewMock,
  publicSyncPreviewMock,
  healthListMock,
} = vi.hoisted(() => ({
  cropSpeciesListMock: vi.fn(),
  cropSpeciesProposeMock: vi.fn(),
  publicCropListMock: vi.fn(),
  publicCropGetMock: vi.fn(),
  publishPreviewMock: vi.fn(),
  publicSyncPreviewMock: vi.fn(),
  healthListMock: vi.fn(),
}));

vi.mock('../crop-library/plant-health/api', () => ({ plantHealthAPI: { list: healthListMock } }));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropSpeciesAPI: {
      ...actual.cropSpeciesAPI,
      list: cropSpeciesListMock,
      propose: cropSpeciesProposeMock,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: publicCropListMock,
      get: publicCropGetMock,
    },
    cropAPI: {
      ...actual.cropAPI,
      publishPreview: publishPreviewMock,
      publicSyncPreview: publicSyncPreviewMock,
    },
  };
});

const CROP: Crop = {
  id: 1,
  name: 'Tomate',
  variety: 'Roma',
  growth_duration_pre_cultivation_days: 90,
  harvest_duration_days: 60,
};

const renderWizard = (
  crop: Crop = CROP,
  options: {
    varieties?: Crop[];
    projectCrops?: Crop[];
    onClose?: () => void;
    onPublish?: (data: unknown) => void;
    onLinkPublicCrop?: (data: unknown) => Promise<boolean>;
    onSyncPublicCrop?: (data: unknown) => Promise<PublicCropSyncSubmitResult>;
    termsAlreadyAccepted?: boolean;
    contributorTrustActive?: boolean;
  } = {},
) => render(
  <MemoryRouter>
    {wrapContributorTrust(options.contributorTrustActive, <CropsPublishingWizardDialog
      open
      crop={crop}
      varieties={options.varieties}
      projectCrops={options.projectCrops}
      termsAlreadyAccepted={options.termsAlreadyAccepted ?? true}
      publishing={false}
      onClose={options.onClose ?? vi.fn()}
      onPublish={options.onPublish ?? vi.fn()}
      onLinkPublicCrop={options.onLinkPublicCrop ?? vi.fn().mockResolvedValue(true)}
      onSyncPublicCrop={options.onSyncPublicCrop ?? vi.fn().mockResolvedValue({ success: true })}
    />)}
  </MemoryRouter>,
);

function wrapContributorTrust(active: boolean | undefined, children: ReactElement) {
  return active ? <ContributorTrustActive>{children}</ContributorTrustActive> : children;
}

// The wizard keeps the publish button disabled until the public entries the
// Sorten are matched against have arrived, so a Sorte is never offered as new
// just because the lookup had not answered yet.
const findEnabledPublishButton = async (name = 'Jetzt veröffentlichen') => {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
};

// The species field now searches the (mocked) server, so its dropdown can
// briefly show only the "propose as new species" entry before the debounced
// search results arrive. `findAllByRole('option')` resolves the moment
// *any* option exists, so it can race ahead of that — this waits for the
// expected final option count first.
const findSettledOptions = async (expectedCount: number) => {
  await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(expectedCount));
  return screen.getAllByRole('option');
};

// Explicit selection for tests that exercise a manual choice or a species change.
const selectSpeciesOption = async (name: string): Promise<void> => {
  const input = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
  if (input.getAttribute('aria-expanded') !== 'true') fireEvent.mouseDown(input);
  fireEvent.click(await screen.findByRole('option', { name }, { timeout: 10000 }));
};

const GENERAL_CROP: Crop = { ...CROP, variety: '' };
const VARIETY_ROMA: Crop = { ...CROP, id: 2, variety: 'Roma' };
const VARIETY_OCHSENHERZ: Crop = { ...CROP, id: 3, variety: 'Ochsenherz' };

describe('CropsPublishingWizardDialog', () => {
  beforeEach(() => {
    mockPopupLayout();
    cropSpeciesListMock.mockReset();
    cropSpeciesListMock.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [{ id: 1, name: 'Tomate', status: 'published' }] },
    });
    cropSpeciesProposeMock.mockReset();
    cropSpeciesProposeMock.mockResolvedValue({ data: { id: 2, name: 'Kürbis', status: 'proposed' } });
    publicCropListMock.mockReset();
    publicCropListMock.mockResolvedValue({ data: { results: [] } });
    publicCropGetMock.mockReset();
    publicSyncPreviewMock.mockReset();
    publicSyncPreviewMock.mockResolvedValue({
      data: { public_crop_id: 0, public_version: 1, requires_moderation: false, changes: [] },
    });
    publishPreviewMock.mockReset();
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: { id: 1, name: 'Tomate' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [],
        can_publish: true,
        general_crop_notice: null,
      },
    });
  });

  it('does not render a general-crop vs. variety toggle', async () => {
    renderWizard();

    await waitFor(() => expect(screen.getByRole('combobox', { name: /Offizielle Kulturart/i })).toBeInTheDocument());

    expect(screen.queryByText('Veröffentlichen als')).not.toBeInTheDocument();
    expect(screen.queryByText('Allgemeine Kultur')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it('submits the species proposal together with the publication, not when the option is picked', async () => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.type(speciesInput, 'Kürbis');

    const proposeOption = await screen.findByRole('button', { name: /Kürbis.*als neue Kulturart vorschlagen/i });
    fireEvent.click(proposeOption);

    // Picking the option only arms the dialog: no request yet, the typed text
    // stays in the field, and the main button explains what will happen.
    expect(cropSpeciesProposeMock).not.toHaveBeenCalled();
    expect(await screen.findByDisplayValue('Kürbis')).toBeInTheDocument();
    expect(screen.getByText(/Deine Sorte wird vorläufig unter „Kürbis“ veröffentlicht/)).toBeInTheDocument();

    const proposeButton = screen.getByRole('button', { name: 'Kulturart vorschlagen' });
    expect(proposeButton).toBeEnabled();
    fireEvent.click(proposeButton);

    await waitFor(() => expect(cropSpeciesProposeMock).toHaveBeenCalledWith('Kürbis', 'de'));
    // The freshly proposed (pending) species is used for this publication
    // right away instead of blocking the user until a moderator reviews it.
    await waitFor(() => expect(publishPreviewMock).toHaveBeenCalledWith(
      CROP.id,
      expect.objectContaining({ crop_species_id: 2 }),
    ));
    expect(await screen.findByText(/Dein Vorschlag für die neue Kulturart „Kürbis“ wurde zur Prüfung eingereicht/)).toBeInTheDocument();
  });

  it('keeps showing the proposed name after picking it while an existing species was already selected', async () => {
    // Regression test: once a real CropSpecies is selected (the Autocomplete's
    // controlled `value`), retyping a different name and picking "propose as
    // new species" clears that selection to null, which is a genuine value
    // change — unlike the case where nothing was ever selected — and is what
    // triggers MUI's internal input-value reset. The field must still show
    // the proposed name afterward, not go blank.
    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    await waitFor(() => expect(speciesInput).toHaveValue('Tomate'));
    const user = userEvent.setup();
    await findEnabledPublishButton();
    expect(await screen.findByDisplayValue('Tomate')).toBeInTheDocument();

    await user.clear(speciesInput);
    await user.type(speciesInput, 'Ackerbohne test');

    const proposeOption = await screen.findByRole('button', { name: /Ackerbohne test.*als neue Kulturart vorschlagen/i });
    fireEvent.click(proposeOption);

    expect(await screen.findByDisplayValue('Ackerbohne test')).toBeInTheDocument();
    expect(screen.getByText(/Deine Sorte wird vorläufig unter „Ackerbohne test“ veröffentlicht/)).toBeInTheDocument();

    // Switching back to an existing species afterward must not leave any
    // stale "propose" state behind.
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Tomate');
    const tomatoOption = await screen.findByRole('option', { name: 'Tomate' });
    fireEvent.click(tomatoOption);

    expect(await screen.findByDisplayValue('Tomate')).toBeInTheDocument();
    expect(screen.queryByText(/Deine Sorte wird vorläufig unter/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeInTheDocument();
  });

  it('keeps the proposal selected when the user tabs away from the species field', async () => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.type(speciesInput, 'teste DE');

    expect(await screen.findByRole('button', { name: /teste DE.*als neue Kulturart vorschlagen/i })).toBeInTheDocument();

    await user.tab();
    await user.keyboard('{Enter}');

    expect(await screen.findByDisplayValue('teste DE')).toBeInTheDocument();
    expect(screen.getByText(/Deine Sorte wird vorläufig unter „teste DE“ veröffentlicht/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Kulturart vorschlagen' })).toBeEnabled();
  });

  it('does not show the proposed species notice when publication is blocked by missing fields', async () => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    cropSpeciesProposeMock.mockResolvedValue({ data: { id: 2, name: 'sdfsd', status: 'proposed' } });
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: { id: 2, name: 'sdfsd' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [
          { field: 'growth_duration_days', label_key: 'library.publishWizard.requiredFields.growth_duration_days' },
          { field: 'harvest_duration_days', label_key: 'library.publishWizard.requiredFields.harvest_duration_days' },
        ],
        duplicates: [],
        can_publish: false,
        general_crop_notice: null,
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.type(speciesInput, 'sdfsd');

    fireEvent.click(await screen.findByRole('button', { name: /sdfsd.*als neue Kulturart vorschlagen/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Kulturart vorschlagen' }));

    await waitFor(() => expect(cropSpeciesProposeMock).toHaveBeenCalledWith('sdfsd', 'de'));
    expect(await screen.findByText(/Vor der Veröffentlichung fehlen noch Pflichtfelder/)).toBeInTheDocument();
    expect(screen.queryByText(/Dein Vorschlag für die neue Kulturart „sdfsd“ wurde zur Prüfung eingereicht/)).not.toBeInTheDocument();
  });

  it('names a blocking reason that has no detailed alert of its own', async () => {
    // A species can be rejected between search and publish; the preview then
    // blocks with no missing fields and no duplicates, which used to leave the
    // user with a disabled button and no explanation.
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: null,
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [],
        can_publish: false,
        blocking_reasons: ['crop_species_unavailable'],
        general_crop_notice: null,
      },
    });

    renderWizard();

    await selectSpeciesOption('Tomate');

    expect(await screen.findByText(/Die zugeordnete Kulturart ist in der Kulturbibliothek nicht mehr verfügbar/))
      .toBeInTheDocument();
  });

  it('matches an existing species by its localized display name, not just the canonical name', async () => {
    // Regression test: canonical `name` may be in a different language than
    // what the user types/sees (e.g. canonical "Pumpkin", German
    // display_name "Kürbis"). The picker must match on display_name, or a
    // species that already exists looks missing and users are wrongly
    // steered into proposing a duplicate that the backend then rejects. The
    // result list shows the UI-language name ("Kürbis") without a redundant
    // parenthetical, since that's exactly what was searched for — not the
    // canonical `name` ("Pumpkin").
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{
          id: 9,
          name: 'Pumpkin',
          display_name: 'Kürbis',
          display_language_code: 'de',
          status: 'published',
          translations: [{ language_code: 'de', common_name: 'Kürbis', synonyms: [], regional_names: {} }],
        }],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Kürbis');

    expect(await screen.findByRole('option', { name: 'Kürbis' })).toBeInTheDocument();
  });

  it('keeps the proposal entry alongside partial species matches', async () => {
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          {
            id: 9,
            name: 'Pumpkin',
            display_name: 'Kürbis',
            display_language_code: 'de',
            status: 'published',
            translations: [{ language_code: 'de', common_name: 'Kürbis', synonyms: [], regional_names: {} }],
          },
          {
            id: 10,
            name: 'Butternut squash',
            display_name: 'Kürbis Butternut',
            display_language_code: 'de',
            status: 'published',
            translations: [{ language_code: 'de', common_name: 'Kürbis Butternut', synonyms: [], regional_names: {} }],
          },
        ],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Kürb');

    const options = await findSettledOptions(2);
    expect(options.map((option) => option.textContent)).toEqual([
      'Kürbis',
      'Kürbis Butternut',
    ]);
  });

  it('hides the proposal entry while the species field is empty', async () => {
    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.click(speciesInput);

    expect(screen.queryByRole('button', { name: /als neue Kulturart vorschlagen/i })).not.toBeInTheDocument();
  });

  it('hides the proposal entry when the typed text already names an existing species', async () => {
    // Proposing an exact duplicate can only be rejected server-side, so the
    // escape hatch disappears once the typed name *is* an existing one —
    // case-insensitively, since that is how the backend compares.
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{
          id: 9,
          name: 'Pumpkin',
          display_name: 'Kürbis',
          display_language_code: 'de',
          status: 'published',
          translations: [{ language_code: 'de', common_name: 'Kürbis', synonyms: [], regional_names: {} }],
        }],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'kürbis');

    expect(await screen.findByRole('option', { name: 'Kürbis' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /als neue Kulturart vorschlagen/i })).not.toBeInTheDocument();
  });

  it('matches regional species aliases and hides the proposal option', async () => {
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{
          id: 9,
          name: 'Tomate',
          display_name: 'Tomate',
          status: 'published',
          search_names: ['Tomate', 'Paradeis', 'Paradeiser'],
          translations: [{
            language_code: 'de',
            common_name: 'Tomate',
            synonyms: ['Paradeis'],
            regional_names: { austria: 'Paradeiser' },
          }],
        }],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Paradeiser');

    expect(await screen.findByRole('option', { name: 'Tomate Synonym: Paradeiser' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Paradeiser.*als neue Kulturart vorschlagen/i })).not.toBeInTheDocument();
  });

  it('offers every species an ambiguous alias can mean', async () => {
    const speciesWithAlias = (id: number, name: string, synonyms: string[]) => ({
      id,
      name,
      display_name: name,
      status: 'published',
      search_names: [name, ...synonyms],
      translations: [{
        language_code: 'de',
        common_name: name,
        synonyms,
        regional_names: {},
      }],
    });
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 3,
        next: null,
        previous: null,
        results: [
          speciesWithAlias(11, 'Paprika', ['Gemüsepaprika', 'Peperoni']),
          speciesWithAlias(12, 'Chili', ['Chilischote', 'Peperoni']),
          speciesWithAlias(13, 'Pfefferoni', ['Peperoni', 'Peperoncini']),
        ],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Peperoni');

    const options = await findSettledOptions(3);
    expect(options.map((option) => option.textContent)).toEqual([
      'Paprika Synonym: Peperoni',
      'Chili Synonym: Peperoni',
      'Pfefferoni Synonym: Peperoni',
    ]);
  });

  it('keeps the proposal entry alongside partial regional alias matches', async () => {
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{
          id: 9,
          name: 'Tomate',
          display_name: 'Tomate',
          status: 'published',
          search_names: ['Tomate', 'Paradeis', 'Paradeiser'],
          translations: [{
            language_code: 'de',
            common_name: 'Tomate',
            synonyms: ['Paradeis'],
            regional_names: { austria: 'Paradeiser' },
          }],
        }],
      },
    });

    renderWizard();

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.clear(speciesInput);
    await user.type(speciesInput, 'Paradei');

    const options = await findSettledOptions(1);
    expect(options.map((option) => option.textContent)).toEqual([
      'Tomate Synonym: Paradeis',
    ]);
  });

  it('explains a synonym hit and confirms the official name it is published under', async () => {
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{
          id: 21,
          name: 'Lauch',
          display_name: 'Lauch',
          scientific_name: 'Allium ampeloprasum',
          status: 'published',
          search_names: ['Lauch', 'Porree', 'Allium ampeloprasum'],
          translations: [{ language_code: 'de', common_name: 'Lauch', synonyms: ['Porree'], regional_names: {} }],
          search_match: { source: 'synonym', synonym: 'Porree' },
        }],
      },
    });

    renderWizard({ ...CROP, name: 'Porree', variety: '' });

    const input = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    await waitFor(() => expect(input).toHaveValue('Lauch'));
    expect(await screen.findByText('Deine Kultur „Porree“ wird als „Lauch“ veröffentlicht.')).toBeInTheDocument();
    fireEvent.mouseDown(input);
    expect(await screen.findByRole('option', { name: 'Lauch Synonym: Porree · Allium ampeloprasum' })).toBeInTheDocument();
  });

  describe('picking an official species after typing', () => {
    const SUGAR_PEA_CROP: Crop = { ...CROP, name: 'Zuckererbse', variety: '' };
    const speciesHit = (
      id: number,
      name: string,
      searchMatch: { source: 'name' | 'synonym' | 'fuzzy'; synonym: string },
    ) => ({
      id,
      name,
      display_name: name,
      status: 'published',
      search_names: [name, searchMatch.synonym].filter(Boolean),
      translations: [{ language_code: 'de', common_name: name, synonyms: searchMatch.synonym ? [searchMatch.synonym] : [] }],
      search_match: searchMatch,
    });
    const page = (results: unknown[]) => ({ data: { count: results.length, next: null, previous: null, results } });
    const resultsByQuery: Record<string, unknown[]> = {
      Zuckererbse: [
        speciesHit(31, 'Zuckererbse', { source: 'name', synonym: '' }),
        speciesHit(32, 'Futtererbse', { source: 'fuzzy', synonym: '' }),
      ],
      zuck: [
        speciesHit(33, 'Zuckerhut', { source: 'name', synonym: '' }),
        speciesHit(31, 'Zuckererbse', { source: 'synonym', synonym: 'Zuckerschote' }),
      ],
    };
    const searchedQueries = () => cropSpeciesListMock.mock.calls.map(([params]) => params.q);
    const renderOpenable = (open: boolean) => (
      <MemoryRouter>
        <CropsPublishingWizardDialog
          open={open}
          crop={SUGAR_PEA_CROP}
          termsAlreadyAccepted
          publishing={false}
          onClose={vi.fn()}
          onPublish={vi.fn()}
          onLinkPublicCrop={vi.fn().mockResolvedValue(true)}
          onSyncPublicCrop={vi.fn().mockResolvedValue({ success: true })}
        />
      </MemoryRouter>
    );

    beforeEach(() => {
      cropSpeciesListMock.mockImplementation((params: { q: string }) => (
        Promise.resolve(page(resultsByQuery[params.q] ?? []))
      ));
    });

    it('applies the option on the first click and keeps the list it was picked from', async () => {
      // Regression: the click used to land on nothing, leaving the typed text
      // in the field and the publish button disabled.
      render(renderOpenable(true));
      const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      const user = userEvent.setup();
      await user.clear(speciesInput);
      await user.type(speciesInput, 'zuck');

      const option = await screen.findByRole('option', { name: 'Zuckererbse Synonym: Zuckerschote' });
      const searchesBeforePick = searchedQueries().length;
      fireEvent.click(option);

      expect(speciesInput).toHaveValue('Zuckererbse');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
      // Writing the picked label into the field is not a new search: one
      // would replace the options the user just picked from.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(searchedQueries()).toHaveLength(searchesBeforePick);
      expect(searchedQueries().at(-1)).toBe('zuck');
      expect(speciesInput).toHaveValue('Zuckererbse');
    });

    it('never offers the previous query\'s results while the current one is pending', async () => {
      // A stale list swapped for the fresh one mid-click moved another option
      // under the pointer, so the click selected nothing.
      let resolvePending: (value: unknown) => void = () => undefined;
      cropSpeciesListMock.mockImplementation((params: { q: string }) => (
        params.q === 'zuck'
          ? new Promise((resolve) => { resolvePending = resolve; })
          : Promise.resolve(page(resultsByQuery[params.q] ?? []))
      ));
      render(renderOpenable(true));
      const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      fireEvent.mouseDown(speciesInput);
      expect(await screen.findByRole('option', { name: /^Futtererbse/ })).toBeInTheDocument();
      const user = userEvent.setup();
      // Typing over the selected prefill, as users do: the field never goes
      // empty in between, which would clear the old list by itself.
      await user.tripleClick(speciesInput);
      await user.keyboard('zuck');

      await waitFor(() => expect(searchedQueries()).toContain('zuck'));
      expect(screen.queryByRole('option', { name: /^Futtererbse/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /als neue Kulturart vorschlagen/ })).not.toBeInTheDocument();
      expect(screen.getByText('Lädt...')).toBeInTheDocument();

      resolvePending(page(resultsByQuery.zuck));
      expect(await screen.findByRole('option', { name: 'Zuckererbse Synonym: Zuckerschote' })).toBeInTheDocument();
    });

    it('starts from the crop name again when reopened, without a stale selection', async () => {
      const view = render(renderOpenable(true));
      const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      const user = userEvent.setup();
      await user.clear(speciesInput);
      await user.type(speciesInput, 'zuck');
      fireEvent.click(await screen.findByRole('option', { name: 'Zuckererbse Synonym: Zuckerschote' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());

      view.rerender(renderOpenable(false));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      view.rerender(renderOpenable(true));

      const reopenedInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await waitFor(() => expect(reopenedInput).toHaveValue('Zuckererbse'));
      await waitFor(() => expect(searchedQueries().at(-1)).toBe('Zuckererbse'));
      expect(await findEnabledPublishButton()).toBeEnabled();
      const currentInput = screen.getByRole('combobox', { name: /Offizielle Kulturart/i });
      expect(currentInput).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText(/wird als/)).not.toBeInTheDocument();
      await user.click(currentInput);
      const options = await findSettledOptions(2);
      expect(options.map((option) => option.textContent)).toEqual(['Zuckererbse', 'Futtererbse']);
    });
  });

  it('shows an inline error when proposing a species fails', async () => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    cropSpeciesProposeMock.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: { name: ['This crop species already exists or has already been proposed.'] },
      },
    });

    const onPublish = vi.fn();
    renderWizard(CROP, { onPublish });

    const speciesInput = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const user = userEvent.setup();
    await user.type(speciesInput, 'Kürbis');

    const proposeOption = await screen.findByRole('button', { name: /Kürbis.*als neue Kulturart vorschlagen/i });
    fireEvent.click(proposeOption);
    fireEvent.click(await screen.findByRole('button', { name: 'Kulturart vorschlagen' }));

    await waitFor(() => expect(cropSpeciesProposeMock).toHaveBeenCalledWith('Kürbis', 'de'));
    expect(await screen.findByText(/existiert bereits oder wurde schon vorgeschlagen/)).toBeInTheDocument();
    expect(screen.queryByText(/wurde zur Prüfung eingereicht/)).not.toBeInTheDocument();
    // A failed proposal must not publish the variety under a species that
    // does not exist.
    expect(onPublish).not.toHaveBeenCalled();
    expect(publishPreviewMock).not.toHaveBeenCalledWith(
      CROP.id,
      expect.objectContaining({ crop_species_id: expect.any(Number) }),
    );
  });

  it.each([
    { name: 'Brokkoli', variety: '' },
    { name: 'Brokkoli', variety: 'Calabrese' },
    { name: 'Asparagus broccoli', variety: '' },
  ])('preselects an exact species without an existing library entry for $name / $variety', async ({ name, variety }) => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 1, next: null, results: [
      { id: 42, name: 'Brokkoli', status: 'published', search_names: ['Brokkoli', 'Asparagus broccoli'] },
    ] } });
    const onPublish = vi.fn();
    const crop = { ...CROP, name, variety };
    renderWizard(crop, { onPublish });
    const submit = await findEnabledPublishButton();
    const input = screen.getByRole('combobox', { name: /Offizielle Kulturart/i });
    expect(input).toHaveValue('Brokkoli');
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onPublish).not.toHaveBeenCalled();
    expect(crop.crop_species).toBeUndefined();
    fireEvent.click(submit);
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      cropSpeciesId: 42, originalLanguageCode: 'de', ...(variety ? {} : { publishAsGeneral: true }),
    })));
  });

  it('keeps initial private notes pinned and cannot retain empty local values as unresolved differences', async () => {
    publicCropListMock.mockResolvedValue({ data: { results: [
      { id: 40, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 },
    ] } });
    publicSyncPreviewMock.mockResolvedValue({ data: {
      public_crop_id: 40, public_version: 2, requires_moderation: false,
      changes: [
        { field: 'notes', local_value: 'Private note', public_value: '', pushable: true, pinnable: true },
        { field: 'crop_family', local_value: null, public_value: 'Brassicaceae', pushable: false,
          push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty' },
      ],
    } });
    const onLinkPublicCrop = vi.fn().mockResolvedValue(true);
    renderWizard(GENERAL_CROP, { onLinkPublicCrop });
    const notes = await screen.findByTestId('public-crop-sync-row-notes');
    expect(within(notes).getByRole('radio', { name: 'Nur lokal behalten' })).toBeChecked();
    const family = screen.getByTestId('public-crop-sync-row-crop_family');
    expect(within(family).getByRole('radio', { name: 'Eigenen Wert behalten' })).toBeDisabled();
    expect(within(family).getByRole('radio', { name: 'Nur lokal behalten' })).toBeDisabled();
    expect(within(family).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Verknüpfen und Werte übernehmen' }));
    await waitFor(() => expect(onLinkPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
      pullFields: ['crop_family'], pinFields: ['notes'], pushFields: [],
    })));
  });

  it('opens the comparison directly for a unique existing variety and saves only on confirmation', async () => {
    publicCropListMock.mockResolvedValue({ data: { results: [
      { id: 40, status: 'published', name: 'Tomate', variety: 'Roma', crop_species: 1, version: 2, original_language_code: 'it' },
      { id: 41, status: 'published', name: 'Tomate', variety: 'Ochsenherz', crop_species: 1, version: 1 },
    ] } });
    const onLinkPublicCrop = vi.fn().mockResolvedValue(true);
    const onPublish = vi.fn();
    const onClose = vi.fn();
    renderWizard(CROP, { onLinkPublicCrop, onPublish, onClose });
    expect(await screen.findByRole('dialog', { name: 'Mit vorhandenem Eintrag verknüpfen' })).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(publicSyncPreviewMock).toHaveBeenCalledWith(CROP.id, 40);
    expect(onLinkPublicCrop).not.toHaveBeenCalled();
    expect(onPublish).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Verknüpfen und Werte übernehmen' }));
    await waitFor(() => expect(onLinkPublicCrop).toHaveBeenCalledWith(expect.objectContaining({ publicCropId: 40 })));
    expect(onPublish).not.toHaveBeenCalled();
  });

  it('skips the picker for a unique general entry, cancels without writes and keeps its target on back', async () => {
    publicCropListMock.mockResolvedValue({ data: { results: [
      { id: 40, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 },
    ] } });
    const onLinkPublicCrop = vi.fn();
    const onPublish = vi.fn();
    const onClose = vi.fn();
    renderWizard(GENERAL_CROP, { onLinkPublicCrop, onPublish, onClose });
    await screen.findByRole('dialog', { name: 'Mit vorhandenem Eintrag verknüpfen' });
    fireEvent.click(screen.getByRole('button', { name: 'Zurück' }));
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    fireEvent.click(await findEnabledPublishButton('Weiter zum Abgleich'));
    await screen.findByRole('dialog', { name: 'Mit vorhandenem Eintrag verknüpfen' });
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen', exact: true }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onLinkPublicCrop).not.toHaveBeenCalled();
    expect(onPublish).not.toHaveBeenCalled();
  });

  it.each([false, true])('resolves an existing entry by %s assigned identity or an exact alias', async (assigned) => {
    cropSpeciesListMock.mockResolvedValue({ data: { count: 1, next: null, results: [
      { id: 1, name: 'Tomate', status: 'published', search_names: ['Tomate', 'Paradeiser'] },
    ] } });
    publicCropListMock.mockResolvedValue({ data: { results: [
      { id: 40, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 },
    ] } });
    renderWizard({ ...GENERAL_CROP, name: assigned ? 'My local name' : 'Paradeiser', crop_species: assigned ? 1 : null });
    await screen.findByRole('dialog', { name: 'Mit vorhandenem Eintrag verknüpfen' });
    expect(publicSyncPreviewMock).toHaveBeenCalledWith(GENERAL_CROP.id, 40);
  });

  it.each([false, true])('uses the linked parent and reports review-required=%s', async (requiresModeration) => {
    const updatedAt = '2026-11-19T18:00:00+00:00';
    const parent = { ...GENERAL_CROP, id: 9, source_public_crop: 40 };
    const libraryEntry = { id: 40, name: 'Öffentliche Tomate', crop_species: 1, version: 2, available: true };
    publishPreviewMock.mockResolvedValue({ data: {
      can_publish: true, requires_moderation: requiresModeration,
      variety_parent: { id: 9, name: 'Tomate', already_linked: true, updated_at: updatedAt, library_entry: libraryEntry },
    } });
    const onPublish = vi.fn();
    renderWizard({ ...CROP, general_crop: 9 }, { projectCrops: [parent], onPublish });

    const dialog = await screen.findByRole('dialog', { name: 'Sorte „Roma“ veröffentlichen' });
    expect(await within(dialog).findByText('Kulturart: Öffentliche Tomate')).toBeVisible();
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    if (requiresModeration) expect(within(dialog).getByText('Dein Beitrag wird vor der Veröffentlichung geprüft.')).toBeVisible();
    fireEvent.click(await findEnabledPublishButton(requiresModeration ? 'Zur Prüfung einreichen' : 'Jetzt veröffentlichen'));

    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      cropSpeciesId: 1,
      varietyParent: {
        crop_id: 9, public_crop_id: 40, already_linked: true, expected_updated_at: updatedAt, base_version: 2,
      },
    })));
  });

  it.each([
    [false, 'Dein Beitrag wird vor der Veröffentlichung geprüft.', 'Zur Prüfung einreichen'],
    [true, 'Neue Einträge und fehlende Werte werden direkt veröffentlicht.', 'Beitragen'],
  ])('explains a partly reviewed publication only while contributor trust is active=%s (#2419)', async (
    contributorTrustActive, notice, button,
  ) => {
    const parent = { ...GENERAL_CROP, id: 9, source_public_crop: 40 };
    const libraryEntry = { id: 40, name: 'Öffentliche Tomate', crop_species: 1, version: 2, available: true };
    publishPreviewMock.mockResolvedValue({ data: {
      can_publish: true, requires_moderation: true,
      contribution_policy: { tier: 'ordinary', direct_publication_enabled: true, reviews_everything: false },
      variety_parent: {
        id: 9, name: 'Tomate', already_linked: true, updated_at: '2026-11-19T18:00:00+00:00', library_entry: libraryEntry,
      },
    } });
    renderWizard({ ...CROP, general_crop: 9 }, { projectCrops: [parent], contributorTrustActive });

    const dialog = await screen.findByRole('dialog', { name: 'Sorte „Roma“ veröffentlichen' });
    expect(await within(dialog).findByText(notice, { exact: false })).toBeVisible();
    await findEnabledPublishButton(button);
  });

  it('replaces the existing-parent comparison when the selected species needs a new entry', async () => {
    const updatedAt = '2026-11-19T18:00:00+00:00';
    const parent = { ...GENERAL_CROP, id: 9, crop_species: 1 };
    const libraryEntry = { id: 40, name: 'Tomate', crop_species: 1, version: 2, available: true };
    cropSpeciesListMock.mockResolvedValue({ data: { count: 2, next: null, results: [
      { id: 1, name: 'Tomate', status: 'published' }, { id: 2, name: 'Kürbis', status: 'published' },
    ] } });
    publicCropListMock.mockImplementation(({ crop_species: species }) => Promise.resolve({ data: { results: species === 1
      ? [{ ...libraryEntry, status: 'published', variety: '' }] : [] } }));
    publishPreviewMock.mockImplementation((_id, { crop_species_id: species }) => Promise.resolve({ data: {
      can_publish: true, requires_moderation: false,
      variety_parent: { id: 9, name: 'Tomate', already_linked: false, updated_at: updatedAt, library_entry: species === 2 ? null : libraryEntry },
    } }));
    publicSyncPreviewMock.mockResolvedValue({ data: { public_version: 2, crop_updated_at: updatedAt, changes: [] } });
    const onPublish = vi.fn();
    renderWizard({ ...CROP, crop_species: 1, general_crop: 9 }, { projectCrops: [parent], onPublish });

    expect(await screen.findByText(/wird mit diesem Bibliothekseintrag verknüpft/)).toBeVisible();
    expect(screen.queryByText('Keine Abweichungen zum öffentlichen Eintrag.')).not.toBeInTheDocument();
    await selectSpeciesOption('Kürbis');
    expect(await screen.findByText(/noch keinen allgemeinen Eintrag/)).toBeVisible();
    expect(screen.queryByText(/wird mit diesem Bibliothekseintrag verknüpft/)).not.toBeInTheDocument();
    fireEvent.click(await findEnabledPublishButton());
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      cropSpeciesId: 2,
      varietyParent: { crop_id: 9, public_crop_id: null, already_linked: false, expected_updated_at: updatedAt },
    })));
  });

  it('links an unlinked parent without a comparison, keeping its own values and filling empty fields (#2707)', async () => {
    const updatedAt = '2026-11-19T18:00:00+00:00';
    const parent = { ...GENERAL_CROP, id: 9, crop_species: 1 };
    const libraryEntry = { id: 40, name: 'Tomate', crop_species: 1, version: 2, available: true };
    cropSpeciesListMock.mockResolvedValue({ data: { count: 1, next: null, results: [
      { id: 1, name: 'Tomate', status: 'published' },
    ] } });
    publicCropListMock.mockResolvedValue({ data: { results: [{ ...libraryEntry, status: 'published', variety: '' }] } });
    publishPreviewMock.mockResolvedValue({ data: {
      can_publish: true, requires_moderation: false,
      variety_parent: { id: 9, name: 'Tomate', already_linked: false, updated_at: updatedAt, library_entry: libraryEntry },
    } });
    const change = (field: string, local: unknown, pub: unknown, pinnable: boolean) => ({
      field, local_value: local, public_value: pub, pushable: true, pinnable,
    });
    publicSyncPreviewMock.mockResolvedValue({ data: {
      public_version: 2, crop_updated_at: updatedAt, changes: [
        change('growth_duration_pre_cultivation_days', 110, 100, true),
        change('notes', null, 'Library note', false),
        change('name', 'Karotte', 'Möhre', false),
      ],
    } });
    const onPublish = vi.fn();
    renderWizard({ ...CROP, crop_species: 1, general_crop: 9 }, { projectCrops: [parent], onPublish });

    expect(await screen.findByText(/wird mit diesem Bibliothekseintrag verknüpft/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('Meine Kultur')).not.toBeInTheDocument();
    fireEvent.click(await findEnabledPublishButton());
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      varietyParent: expect.objectContaining({
        pull_fields: ['notes'], pin_fields: ['growth_duration_pre_cultivation_days'],
      }),
    })));
  });

  it('shows the species field, then the name hints, then the link sentence (#2707)', async () => {
    const updatedAt = '2026-11-19T18:00:00+00:00';
    const parent = { ...GENERAL_CROP, id: 9, crop_species: 1 };
    const libraryEntry = { id: 40, name: 'Tomate', crop_species: 1, version: 2, available: true };
    publicCropListMock.mockResolvedValue({ data: { results: [{ ...libraryEntry, status: 'published', variety: '' }] } });
    publishPreviewMock.mockResolvedValue({ data: {
      can_publish: true, requires_moderation: false,
      type_name_match: { kind: 'species_name' },
      name_suggestions: [{
        id: 91, name: 'Möhre', variety: 'Nantaise 2/Milan', version: 2, kind: 'composite_name',
        matched_name: 'Nantaise 2/Milan', matched_trade_name: null,
      }],
      variety_parent: { id: 9, name: 'Tomate', already_linked: false, updated_at: updatedAt, library_entry: libraryEntry },
    } });
    publicSyncPreviewMock.mockResolvedValue({ data: { public_version: 2, crop_updated_at: updatedAt, changes: [] } });
    renderWizard({ ...CROP, crop_species: 1, general_crop: 9 }, { projectCrops: [parent] });

    const species = await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    const hints = await screen.findByTestId('publish-name-hints');
    const sentence = await screen.findByText(/wird mit diesem Bibliothekseintrag verknüpft/);
    expect(species.compareDocumentPosition(hints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(hints.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each(['similar', 'ambiguous', 'incomplete'])('keeps the picker for a %s species match', async (kind) => {
    const results = [{ id: 1, name: kind === 'similar' ? 'Tomat' : 'Tomate', status: 'published' },
      ...(kind === 'ambiguous' ? [{ id: 2, name: 'Other species', status: 'published', search_names: ['Tomate'] }] : [])];
    cropSpeciesListMock.mockResolvedValue({ data: { count: kind === 'incomplete' ? 50 : results.length,
      results, next: kind === 'incomplete' ? '/next' : null } });
    publicCropListMock.mockResolvedValue({ data: { results: [
      { id: 40, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 },
    ] } });
    renderWizard(GENERAL_CROP);
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalled());
    expect(screen.getByRole('dialog', { name: 'Kultur veröffentlichen' })).toBeVisible();
    const speciesCombobox = screen.getByRole('combobox', { name: /Offizielle Kulturart/i });
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    const publishButton = screen.getByRole('button', { name: 'Jetzt veröffentlichen' });
    expect(publishButton).toBeEnabled();
    expect(speciesCombobox).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(publishButton);
    expect(speciesCombobox).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Bitte wähle eine offizielle Kulturart aus.')).toBeVisible();
    await waitFor(() => expect(speciesCombobox).toHaveFocus());
    expect(publicSyncPreviewMock).not.toHaveBeenCalled();
  });

  it('does not pick one of several entries with the same identity', async () => {
    publicCropListMock.mockResolvedValue({ data: { results: [40, 41].map(id => (
      { id, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 }
    )) } });
    renderWizard(GENERAL_CROP);
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith({ crop_species: 1, page_size: 200 }, expect.any(AbortSignal)));
    expect(screen.getByRole('dialog', { name: 'Kultur veröffentlichen' })).toBeVisible();
    expect(publicSyncPreviewMock).not.toHaveBeenCalled();
  });

  it('loads subsequent library pages before deciding that an entry is unique', async () => {
    publicCropListMock.mockImplementation((params) => Promise.resolve({ data: params.page === 2
      ? { results: [{ id: 40, status: 'published', name: 'Tomate', variety: '', crop_species: 1, version: 2 }], next: null }
      : { results: [], next: '/api/public-crops/?page=2' } }));
    renderWizard(GENERAL_CROP);
    await screen.findByRole('dialog', { name: 'Mit vorhandenem Eintrag verknüpfen' });
    expect(publicCropListMock).toHaveBeenCalledWith({ crop_species: 1, page_size: 200, page: 2 }, expect.any(AbortSignal));
    expect(publicSyncPreviewMock).toHaveBeenCalledWith(GENERAL_CROP.id, 40);
  });

  it('shows a link to view foreign duplicates instead of blocking on plain text', async () => {
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: { id: 1, name: 'Tomate' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [{ id: 55, name: 'Tomate', variety: 'Roma', version: 1, published_at: null, is_mine: false }],
        can_publish: false,
        general_crop_notice: null,
      },
    });

    renderWizard();
    await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    await selectSpeciesOption('Tomate');

    const viewLink = await screen.findByRole('link', { name: 'Eintrag ansehen' });
    expect(viewLink).toHaveAttribute('href', '/app/crop-library?cropId=55');
  });

  describe('advisory name hints (#2421)', () => {
    const NANTAISE: Crop = { ...CROP, name: 'Möhre', variety: 'Nantaise 2' };
    const hintPreview = (extra: Record<string, unknown>) => ({
      data: {
        crop_species: { id: 1, name: 'Tomate' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [],
        can_publish: true,
        blocking_reasons: [],
        general_crop_notice: null,
        ...extra,
      },
    });
    const suggestion = {
      id: 91, name: 'Möhre', variety: 'Nantaise 2/Milan', version: 2, kind: 'composite_name',
      matched_name: 'Nantaise 2/Milan', matched_trade_name: null,
    };

    it('suggests the composite name without blocking and sends the explanation', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({ name_suggestions: [suggestion] }));
      const onPublish = vi.fn();
      const user = userEvent.setup();

      renderWizard(NANTAISE, { onPublish });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      const hints = await screen.findByTestId('publish-name-hints');
      expect(within(hints).getByText(/Für diese Kulturart gibt es bereits ähnliche Sortennamen/)).toBeInTheDocument();
      expect(within(hints).getByText('Möhre (Nantaise 2/Milan)')).toBeInTheDocument();
      expect(within(hints).getByText(/Zusammengesetzter Name: „Nantaise 2\/Milan“/)).toBeInTheDocument();
      expect(within(hints).getByRole('link', { name: 'Eintrag ansehen' }))
        .toHaveAttribute('href', '/app/crop-library?cropId=91');

      await user.type(
        within(hints).getByRole('textbox', { name: /Warum ist es eine eigene Sorte/ }),
        'Andere Züchtung',
      );
      await user.click(await findEnabledPublishButton());

      expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        proposalReason: 'Andere Züchtung',
      }));
    });

    it('starts with an empty explanation when reopened', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({ name_suggestions: [suggestion] }));
      const onPublish = vi.fn();
      const user = userEvent.setup();
      const wizard = (open: boolean) => (
        <MemoryRouter>
          <CropsPublishingWizardDialog
            open={open}
            crop={NANTAISE}
            termsAlreadyAccepted
            publishing={false}
            onClose={vi.fn()}
            onPublish={onPublish}
            onLinkPublicCrop={vi.fn().mockResolvedValue(true)}
            onSyncPublicCrop={vi.fn().mockResolvedValue({ success: true })}
          />
        </MemoryRouter>
      );

      const view = render(wizard(true));
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      await user.type(
        within(await screen.findByTestId('publish-name-hints'))
          .getByRole('textbox', { name: /Warum ist es eine eigene Sorte/ }),
        'Andere Züchtung',
      );

      view.rerender(wizard(false));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      view.rerender(wizard(true));
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      expect(within(await screen.findByTestId('publish-name-hints'))
        .getByRole('textbox', { name: /Warum ist es eine eigene Sorte/ })).toHaveValue('');
      await user.click(await findEnabledPublishButton());
      expect(onPublish).toHaveBeenCalledWith(expect.not.objectContaining({
        proposalReason: expect.anything(),
      }));
    });

    it('publishes without an explanation when the contributor gives none', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({ name_suggestions: [suggestion] }));
      const onPublish = vi.fn();
      const user = userEvent.setup();

      renderWizard(NANTAISE, { onPublish });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      await screen.findByTestId('publish-name-hints');
      await user.click(await findEnabledPublishButton());

      expect(onPublish).toHaveBeenCalledWith(expect.not.objectContaining({
        proposalReason: expect.anything(),
      }));
    });

    it('links to the suggested entry from the keyboard', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({ name_suggestions: [suggestion] }));
      publicCropGetMock.mockResolvedValue({
        data: { id: 91, status: 'published', name: 'Möhre', variety: 'Nantaise 2/Milan', crop_species: 1, version: 2 },
      });
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 91, public_version: 2, requires_moderation: false, changes: [],
        },
      });
      const user = userEvent.setup();

      renderWizard(NANTAISE);
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      const hints = await screen.findByTestId('publish-name-hints');

      within(hints).getByRole('button', { name: 'Mit diesem Eintrag verknüpfen' }).focus();
      await user.keyboard('{Enter}');

      await waitFor(() => expect(publicCropGetMock).toHaveBeenCalledWith(91));
    });

    it('flags a variety named like the crop species without blocking', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({
        name_suggestions: [],
        type_name_match: { name: 'Zuckerhut', source: 'name', language_code: '' },
      }));

      renderWizard({ ...CROP, name: 'Zuckerhut', variety: 'Zuckerhut' });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      const hints = await screen.findByTestId('publish-name-hints');
      expect(within(hints).getByText(
        '„Zuckerhut“ ist der Name der Kulturart. Ist das wirklich der Sortenname? Die Moderation prüft den Eintrag.',
      )).toBeInTheDocument();
      expect(within(hints).queryByText(/Für diese Kulturart gibt es bereits ähnliche Sortennamen/)).toBeNull();
      expect(within(hints).getByRole('textbox', { name: /Warum ist es eine eigene Sorte/ })).toBeInTheDocument();
      expect(within(hints).queryByRole('button', { name: 'Mit diesem Eintrag verknüpfen' })).toBeNull();
      expect(await findEnabledPublishButton()).toBeEnabled();
    });

    it.each([
      [
        'translation',
        { name: 'Carrot', source: 'translation', language_code: 'en' },
        '„Carrot“ ist der englische Name von Tomate. Ist das wirklich der Sortenname? Die Moderation prüft den Eintrag.',
      ],
      [
        'synonym',
        { name: 'Paradeiser', source: 'synonym', language_code: 'de' },
        '„Paradeiser“ ist ein anderer Name für Tomate. Ist das wirklich der Sortenname? Die Moderation prüft den Eintrag.',
      ],
      [
        'regional name',
        { name: 'Paradeiser', source: 'regional_name', language_code: 'de' },
        '„Paradeiser“ ist ein anderer Name für Tomate. Ist das wirklich der Sortenname? Die Moderation prüft den Eintrag.',
      ],
      [
        'translation equal to the displayed species name',
        { name: 'Tomate', source: 'translation', language_code: 'de' },
        '„Tomate“ ist der Name der Kulturart. Ist das wirklich der Sortenname? Die Moderation prüft den Eintrag.',
      ],
    ] as const)('words the type-name hint for a %s match', async (_label, match, sentence) => {
      publishPreviewMock.mockResolvedValue(hintPreview({
        name_suggestions: [],
        type_name_match: { ...match },
      }));

      renderWizard({ ...CROP, variety: match.name });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      const hints = await screen.findByTestId('publish-name-hints');
      expect(within(hints).getByText(sentence)).toBeInTheDocument();
    });

    it('shows no hints for a clean preview', async () => {
      publishPreviewMock.mockResolvedValue(hintPreview({ name_suggestions: [], type_name_match: null }));

      renderWizard(NANTAISE);
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      await findEnabledPublishButton();

      expect(screen.queryByTestId('publish-name-hints')).toBeNull();
    });
  });

  describe('linking a general Kultur to a foreign duplicate', () => {
    const foreignGeneralEntry: PublicCrop = {
      id: 77,
      status: 'published',
      name: 'Tomate',
      variety: '',
      crop_species: 1,
      version: 1,
    };

    const mockBlockingDuplicate = () => {
      publishPreviewMock.mockResolvedValue({
        data: {
          crop_species: { id: 1, name: 'Tomate' },
          original_language_code: 'de',
          available_language_codes: ['de'],
          missing_required_fields: [],
          duplicates: [{ id: 77, name: 'Tomate', variety: '', version: 1, published_at: null, is_mine: false }],
          can_publish: false,
          general_crop_notice: null,
        },
      });
      publicCropGetMock.mockResolvedValue({ data: foreignGeneralEntry });
    };

    it('walks from the blocking warning through the confirmation view to a link submission', async () => {
      mockBlockingDuplicate();
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 77,
          public_version: 4,
          requires_moderation: false,
          changes: [
            { field: 'growth_duration_pre_cultivation_days', local_value: 90, public_value: 80, pushable: true, pinnable: true },
            { field: 'notes', local_value: 'Meine Notiz', public_value: '', pushable: true, pinnable: true },
          ],
        },
      });
      const onLinkPublicCrop = vi.fn().mockResolvedValue(true);
      const cropLevelCrop: Crop = { ...GENERAL_CROP, name: 'Tomate' };

      renderWizard(cropLevelCrop, { onLinkPublicCrop });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      // Disabled while the warning is unresolved, with a tooltip explaining why.
      const resolveButton = await screen.findByRole('button', { name: 'Warnungen zuerst lösen' });
      expect(resolveButton).toBeDisabled();

      const linkAction = await screen.findByRole('button', { name: 'Mit diesem Eintrag verknüpfen' });
      fireEvent.click(linkAction);

      await screen.findByText('Mit bestehendem Eintrag verknüpfen');
      await waitFor(() => expect(publicCropGetMock).toHaveBeenCalledWith(77));
      expect(screen.getByText(/Allgemeine Werte werden an Sorten vererbt/))
        .toBeInTheDocument();
      await waitFor(() => expect(publicSyncPreviewMock).toHaveBeenCalledWith(cropLevelCrop.id, 77));
      expect(screen.getByText(/Wähle für jeden abweichenden Wert, welcher gelten soll/)).toBeInTheDocument();
      expect(screen.getByText(/Allgemeine Werte werden an Sorten vererbt/))
        .not.toHaveTextContent('Überschreibungen');
      // Conflicts use the library; private-only values stay pinned locally.
      const linkSummary = await screen.findByTestId('public-crop-sync-summary');
      const replaced = '1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.';
      expect(linkSummary).toHaveTextContent(`${replaced} 1 Wert bleibt nur lokal.`);
      const duration = within(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days'));
      for (const keep of ['Eigenen Wert behalten', 'Nur lokal behalten']) {
        fireEvent.click(duration.getByRole('radio', { name: keep }));
        expect(linkSummary).not.toHaveTextContent('davon ersetz');
        fireEvent.click(duration.getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
        expect(linkSummary).toHaveTextContent(replaced);
      }

      fireEvent.click(within(screen.getByTestId('public-crop-sync-row-notes')).getByRole('radio', { name: 'Nur lokal behalten' }));
      const submitButton = await screen.findByRole('button', { name: 'Verknüpfen und Werte übernehmen' });
      fireEvent.click(submitButton);

      await waitFor(() => expect(onLinkPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        publicCropId: 77,
        cropSpeciesId: 1,
        originalLanguageCode: 'de',
        baseVersion: 4,
        pullFields: ['growth_duration_pre_cultivation_days'],
        pushFields: [],
        pinFields: ['notes'],
        varieties: [],
      })));
    });

    it('does not offer co-publication when linking an existing general entry', async () => {
      mockBlockingDuplicate();
      const sorte: Crop = { ...VARIETY_ROMA, name: 'Tomate' };
      const cropLevelCrop: Crop = { ...GENERAL_CROP, name: 'Tomate' };

      renderWizard(cropLevelCrop, { varieties: [sorte] });
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      fireEvent.click(await screen.findByRole('button', { name: 'Mit diesem Eintrag verknüpfen' }));

      await screen.findByText('Mit bestehendem Eintrag verknüpfen');
      await screen.findByRole('button', { name: 'Verknüpfen und Werte übernehmen' });
      expect(screen.queryByRole('checkbox', { name: /Roma/ })).not.toBeInTheDocument();
    });

    it('returns to the refreshed warning view via "Zurück"', async () => {
      mockBlockingDuplicate();
      const cropLevelCrop: Crop = { ...GENERAL_CROP, name: 'Tomate' };

      renderWizard(cropLevelCrop);
      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');

      fireEvent.click(await screen.findByRole('button', { name: 'Mit diesem Eintrag verknüpfen' }));
      await screen.findByText('Mit bestehendem Eintrag verknüpfen');

      fireEvent.click(screen.getByRole('button', { name: 'Zurück' }));

      await screen.findByText('Diese Kultur scheint bereits öffentlich vorhanden zu sein. Bitte prüfe zuerst den bestehenden Eintrag:');
      expect(screen.getByRole('button', { name: 'Warnungen zuerst lösen' })).toBeDisabled();
    });
  });

  it('hides the "Existing variety" field and publishes as general for a crop-level crop (no variety)', async () => {
    const cropLevelCrop: Crop = { ...CROP, variety: '' };
    renderWizard(cropLevelCrop);

    await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    expect(screen.queryByLabelText('Vorhandene Sorte')).not.toBeInTheDocument();
    await selectSpeciesOption('Tomate');

    fireEvent.click(await findEnabledPublishButton());

    await waitFor(() => expect(publishPreviewMock).toHaveBeenCalledWith(
      cropLevelCrop.id,
      expect.objectContaining({ crop_species_id: 1, original_language_code: 'de', publish_as_general: true }),
    ));
  });

  describe('syncing an already linked crop ("Bibliothek aktualisieren")', () => {
    const linkedPublicCrop: PublicCrop = {
      id: 55,
      status: 'published',
      name: 'Bohne',
      display_name: 'Bohne',
      variety: '',
      crop_species: 1,
      version: 6,
    };
    const ownedGeneralCrop: Crop = { ...CROP, variety: '', owned_public_crop_id: 55 };

    beforeEach(() => {
      publicCropGetMock.mockResolvedValue({ data: linkedPublicCrop });
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          changes: [
            { field: 'thousand_kernel_weight_g', local_value: 472, public_value: 400, pushable: true },
            { field: 'harvest_duration_days', local_value: 60, public_value: null, pushable: true },
          ],
        },
      });
    });

    it('keeps decisions and the dialog after a name conflict, allowing correction and cancellation', async () => {
      const message = 'Diese Kultur existiert bereits in diesem Projekt.';
      const onClose = vi.fn();
      const onSyncPublicCrop = vi.fn().mockResolvedValue({
        success: false, code: 'crop_name_conflict', error: message,
      });
      renderWizard(ownedGeneralCrop, { onSyncPublicCrop, onClose });
      fireEvent.click(await screen.findByRole('button', { name: 'Alle teilen' }));
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(onClose).not.toHaveBeenCalled();
      expect(publicSyncPreviewMock).toHaveBeenCalledTimes(1);
      expect(onSyncPublicCrop).toHaveBeenLastCalledWith(expect.objectContaining({
        pullFields: [], pushFields: ['thousand_kernel_weight_g', 'harvest_duration_days'],
      }));
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledTimes(2));
      expect(onSyncPublicCrop.mock.calls[1][0]).toEqual(onSyncPublicCrop.mock.calls[0][0]);
      fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledTimes(3));
      expect(onSyncPublicCrop).toHaveBeenLastCalledWith(expect.objectContaining({
        pullFields: ['thousand_kernel_weight_g', 'harvest_duration_days'], pushFields: [],
      }));
      fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('refreshes only a stale public version after a rejected sync', async () => {
      const onSyncPublicCrop = vi.fn().mockResolvedValue({
        success: false, code: 'stale_public_crop_version', error: 'The library entry changed.',
      });
      renderWizard(ownedGeneralCrop, { onSyncPublicCrop });
      fireEvent.click(await screen.findByRole('button', { name: 'Alle aus Bibliothek' }));
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(publicSyncPreviewMock).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('alert')).toHaveTextContent('The library entry changed.');
    });

    it('keeps an already pinned field locally and preselects differing own values for sharing', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          changes: [
            { field: 'thousand_kernel_weight_g', local_value: 472, public_value: 400, pushable: true, pinnable: true },
            {
              field: 'harvest_duration_days', local_value: 60, public_value: 45, pushable: true,
              pinned: true, pinnable: true,
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard(ownedGeneralCrop, { onSyncPublicCrop });

      expect(await screen.findByText('bisher lokal fixiert')).toBeInTheDocument();
      const submit = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pullFields: [],
        pushFields: ['thousand_kernel_weight_g'],
        pinFields: ['harvest_duration_days'],
      })));
    });

    it('preselects a changed own value to share/propose and warns in the summary when switching to Bibliothek (#3365)', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: true,
          changes: [
            { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
            { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true },
            {
              field: 'propagation_duration_days', local_value: null, public_value: 14,
              pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty',
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      const { unmount } = renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop });

      const growthRow = await screen.findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      expect(within(growthRow).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeChecked();
      const propagationRow = screen.getByTestId('public-crop-sync-row-propagation_duration_days');
      expect(within(propagationRow).getByRole('radio', { name: 'Aus Bibliothek übernehmen' })).toBeChecked();
      expect(within(propagationRow).getByRole('radio', { name: 'Meinen Wert übernehmen' })).toBeDisabled();
      expect(within(propagationRow).getByRole('radio', { name: 'Nur lokal behalten' })).toBeDisabled();
      expect(screen.getByTestId('public-crop-sync-summary')).toHaveTextContent(
        '1 Wert wird in deine Kultur übernommen, 2 Werte werden zur Prüfung eingereicht.',
      );

      // Confirming without changing anything submits the grower's own changed values.
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pullFields: ['propagation_duration_days'],
        pushFields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
        pinFields: [],
      })));
      unmount();

      // Choosing Bibliothek for own values reports singular and plural replaced-own counts.
      renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop: vi.fn().mockResolvedValue({ success: true }) });
      const row1 = await screen.findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
      fireEvent.click(within(row1).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(screen.getByTestId('public-crop-sync-summary')).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert wird zur Prüfung eingereicht.',
      );

      const row2 = screen.getByTestId('public-crop-sync-row-harvest_duration_days');
      fireEvent.click(within(row2).getByRole('radio', { name: 'Aus Bibliothek übernehmen' }));
      expect(screen.getByTestId('public-crop-sync-summary')).toHaveTextContent(
        '3 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte.',
      );
    });

    it.each([
      ['Zur Bibliothek beitragen', {}],
      ['Vorschlag aktualisieren', { public_change_proposal_pending: true, public_change_proposal_has_updates: true }],
      ['Mit Kulturbibliothek abgleichen', {
        public_publish_blocked_reason: 'values_not_accepted' as const, public_not_accepted_count: 2,
      }],
    ])('is titled "%s" after the action that opened it', async (title, state) => {
      renderWizard({ ...ownedGeneralCrop, ...state });

      expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    });

    it('names the submit button after whether anything is shared', async () => {
      renderWizard(ownedGeneralCrop);

      fireEvent.click(await screen.findByRole('button', { name: 'Alle teilen' }));
      expect(screen.getByRole('button', { name: 'Beitragen' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Übernehmen' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Alle nur lokal' }));
      expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Alle teilen' }));
      expect(screen.getByRole('button', { name: 'Beitragen' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
      expect(screen.getByRole('button', { name: 'Übernehmen' })).toBeInTheDocument();
    });

    it('offers the field-by-field sync instead of pushing every difference', async () => {
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard(ownedGeneralCrop, { onSyncPublicCrop });

      expect(await screen.findByRole('heading', { name: 'Zur Bibliothek beitragen' })).toBeInTheDocument();
      await waitFor(() => expect(publicSyncPreviewMock).toHaveBeenCalledWith(ownedGeneralCrop.id, 55));
      expect(screen.queryByRole('combobox', { name: /Offizielle Kulturart/i })).not.toBeInTheDocument();

      fireEvent.click(await screen.findByRole('button', { name: 'Alle aus Bibliothek' }));
      const submit = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith({
        acceptedPublicLibraryTerms: false,
        publicCropId: 55,
        baseVersion: 6,
        pullFields: ['thousand_kernel_weight_g', 'harvest_duration_days'],
        pushFields: [],
        pinFields: [],
      }));
      expect(publishPreviewMock).not.toHaveBeenCalled();
    });

    it('syncs a crop imported from someone else\'s entry the same way', async () => {
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop });

      fireEvent.click(await screen.findByRole('button', { name: 'Alle teilen' }));
      const submit = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pullFields: [],
        pushFields: ['thousand_kernel_weight_g', 'harvest_duration_days'],
      })));
    });

    it('asks for the license before pushing values, preselecting the differing own values', async () => {
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard(ownedGeneralCrop, { onSyncPublicCrop, termsAlreadyAccepted: false });

      const submit = await screen.findByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      const licenseCheckbox = await screen.findByRole('checkbox', { name: /Lizenz|CC BY-SA|akzeptiere/i });
      expect(onSyncPublicCrop).not.toHaveBeenCalled();
      fireEvent.click(licenseCheckbox);
      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        acceptedPublicLibraryTerms: true,
        pullFields: [],
        pushFields: ['thousand_kernel_weight_g', 'harvest_duration_days'],
      })));
    });

    it('explains the disabled button when nothing differs', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: { public_crop_id: 55, public_version: 6, requires_moderation: false, changes: [] },
      });
      renderWizard(ownedGeneralCrop);

      expect(await screen.findByText('Keine Abweichungen zum öffentlichen Eintrag.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Alle aus Bibliothek' })).not.toBeInTheDocument();
    });

    it('preselects and submits improving the fallback language when fallback notes were only corrected (#3393)', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          notes_language_code: 'en',
          changes: [
            {
              field: 'notes',
              local_value: 'Prefers sunny spots and well-drained soil. Water regularly during dry spells.',
              public_value: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
              pushable: true,
              pinnable: true,
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop });

      const group = await screen.findByTestId('public-crop-sync-notes-language-choice');
      const addRadio = within(group).getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' });
      const improveRadio = within(group).getByRole('radio', { name: 'Version auf Englisch verbessern' });
      expect(improveRadio).toBeChecked();
      expect(addRadio).not.toBeChecked();

      const submit = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pushFields: ['notes'],
        notesLanguageCode: 'en',
      })));
    });

    it('preselects and submits adding the UI language when fallback notes were replaced with a translation (#3393)', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          notes_language_code: 'en',
          changes: [
            {
              field: 'notes',
              local_value: 'Bevorzugt sonnige Standorte und durchlässigen Boden. Bei Trockenheit regelmäßig gießen.',
              public_value: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
              pushable: true,
              pinnable: true,
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop });

      const group = await screen.findByTestId('public-crop-sync-notes-language-choice');
      const addRadio = within(group).getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' });
      const improveRadio = within(group).getByRole('radio', { name: 'Version auf Englisch verbessern' });
      expect(addRadio).toBeChecked();
      expect(improveRadio).not.toBeChecked();

      const submit = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pushFields: ['notes'],
        notesLanguageCode: 'de',
      })));
    });

    it('keeps a manual fallback-notes language choice while the dialog stays open (#3393)', async () => {
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          notes_language_code: 'en',
          changes: [
            {
              field: 'notes',
              local_value: 'Prefers sunny spots and well-drained soil. Water regularly during dry spells.',
              public_value: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
              pushable: true,
              pinnable: true,
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...CROP, variety: '', source_public_crop: 55 }, { onSyncPublicCrop });

      const group = await screen.findByTestId('public-crop-sync-notes-language-choice');
      const addRadio = within(group).getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' });
      expect(within(group).getByRole('radio', { name: 'Version auf Englisch verbessern' })).toBeChecked();

      // Switch manually to "Add as German", toggle notes away and back, and verify the manual choice persists.
      fireEvent.click(addRadio);
      expect(addRadio).toBeChecked();
      const notesRow = screen.getByTestId('public-crop-sync-row-notes');
      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Nur lokal behalten' }));
      expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();
      fireEvent.click(within(notesRow).getByRole('radio', { name: 'Meinen Wert übernehmen' }));
      expect(within(screen.getByTestId('public-crop-sync-notes-language-choice'))
        .getByRole('radio', { name: 'Als Version auf Deutsch hinzufügen' })).toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalledWith(expect.objectContaining({
        pushFields: ['notes'],
        notesLanguageCode: 'de',
      })));
    });

    it('shows no notes language choice when notes match the UI language or have no loaded language (#3393)', async () => {
      for (const notesLanguageCode of ['de', '']) {
        publicSyncPreviewMock.mockResolvedValue({
          data: {
            public_crop_id: 55,
            public_version: 6,
            requires_moderation: false,
            notes_language_code: notesLanguageCode,
            changes: [
              {
                field: 'notes',
                local_value: 'Sonniger Standort, regelmäßig gießen.',
                public_value: 'Sonniger Standort.',
                pushable: true,
                pinnable: true,
              },
            ],
          },
        });
        const { unmount } = renderWizard({ ...CROP, variety: '', source_public_crop: 55 });
        await screen.findByTestId('public-crop-sync-row-notes');
        expect(screen.queryByTestId('public-crop-sync-notes-language-choice')).not.toBeInTheDocument();
        unmount();
      }
    });
  });

  it('offers publishing or linking again after the library link was removed', async () => {
    // Provenance survives the unlink, but only the sync link decides the flow.
    renderWizard({ ...CROP, variety: '', derived_from_public_crop: 55, origin_type: 'imported' });

    expect(await screen.findByRole('combobox', { name: /Offizielle Kulturart/i })).toBeInTheDocument();
    expect(screen.queryByText('Mit Kulturbibliothek abgleichen')).not.toBeInTheDocument();
    expect(publicSyncPreviewMock).not.toHaveBeenCalled();
  });

  it('keeps staged health mappings on a failed publication and discards them on cancellation', async () => {
    const identity = '00000000-0000-4000-8000-000000000123';
    healthListMock.mockResolvedValue({ data: { results: [{ id: 123, identity_key: identity,
      name: 'Official pathogen', display_name: 'Official pathogen', status: 'published',
      kind: 'pathogen', scientific_name: '', translations: [] }] } });
    const original = { ...CROP, updated_at: '2026-11-17T01:00:00Z',
      plant_health: { entries: [{ name: 'Private pathogen' }] } };
    const onPublish = vi.fn().mockResolvedValue(false);
    const onClose = vi.fn();
    renderWizard(original, { onPublish, onClose });
    await selectSpeciesOption('Tomate');
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: 'Katalogeintrag für „Private pathogen“' }));
    await user.click(await screen.findByRole('option', { name: /^Official pathogen/ }));
    expect(onPublish).not.toHaveBeenCalled();
    await user.click(await findEnabledPublishButton());
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
      cropUpdatedAt: original.updated_at,
      healthMappings: [{ crop_id: CROP.id, expected_updated_at: original.updated_at,
        mappings: [{ local_name: 'Private pathogen', catalogue_identity: identity, catalogue_name: 'Official pathogen' }] }],
    })));
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(original.plant_health.entries).toEqual([{ name: 'Private pathogen' }]);
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Abbrechen', exact: true }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('prefills the species field with the local crop name on open, for crop-level and variety crops', async () => {
    renderWizard();
    expect(await screen.findByDisplayValue('Tomate')).toBeInTheDocument();
  });

  it('has no language summary or language controls', async () => {
    renderWizard();
    await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    expect(screen.queryByText(/Originalsprache/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Originalsprache')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ändern' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('combobox')).toHaveLength(1);
  });

  it.each(['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'])('uses UI language %s for a new species proposal and publication', async (language) => {
    await i18n.changeLanguage(language);
    cropSpeciesListMock.mockResolvedValue({ data: { count: 0, results: [] } });
    const onPublish = vi.fn();
    renderWizard(CROP, { onPublish });
    const input = await screen.findByRole('combobox');
    fireEvent.change(input, { target: { value: 'New species' } });
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('crops:library.speciesPicker.proposeInlineLabel', { name: 'New species' }) }));
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('crops:library.publishWizard.proposeSpeciesSubmit') }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({ originalLanguageCode: language })));
    expect(cropSpeciesProposeMock).toHaveBeenCalledWith('New species', language);
    expect(publishPreviewMock).toHaveBeenCalledWith(CROP.id, expect.objectContaining({ original_language_code: language }));
  });

  it('shows a dismissible notice when the general crop data looks stale', async () => {
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: { id: 1, name: 'Tomate' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [],
        can_publish: true,
        general_crop_notice: { public_crop_id: 42, updated_at: '2024-01-01T00:00:00Z', is_stale: true, is_incomplete: false },
      },
    });

    renderWizard();
    await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
    await selectSpeciesOption('Tomate');

    fireEvent.click(await findEnabledPublishButton());

    const notice = await screen.findByText(/wurden lange nicht aktualisiert/);
    expect(notice).toBeInTheDocument();
    const editLink = screen.getByRole('link', { name: 'In der Bibliothek bearbeiten' });
    expect(editLink).toHaveAttribute('href', '/app/crop-library?cropId=42');

    fireEvent.click(screen.getByLabelText(/close/i));
    await waitFor(() => expect(screen.queryByText(/wurden lange nicht aktualisiert/)).not.toBeInTheDocument());
  });
  describe('publishing the Kultur together with its Sorten', () => {
    it('keeps the dialog unchanged for a Kultur without Sorten', async () => {
      renderWizard(GENERAL_CROP);

      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      expect(screen.getByText(/Wähle die passende Kulturart für/)).toBeInTheDocument();
      expect(screen.queryByText('Sorten mitveröffentlichen')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('preselects every Sorte and publishes them along with the Kultur', async () => {
      const onPublish = vi.fn();
      renderWizard(GENERAL_CROP, { varieties: [VARIETY_ROMA, VARIETY_OCHSENHERZ], onPublish });

      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      expect(screen.getByText(/Wähle die passende Kulturart für/)).toBeInTheDocument();
      // The Sorten-matching lookup only runs once a species is selected.
      await selectSpeciesOption('Tomate');

      const romaCheckbox = screen.getByRole('checkbox', { name: /^Roma/ });
      const ochsenherzCheckbox = screen.getByRole('checkbox', { name: /^Ochsenherz/ });
      expect(romaCheckbox).toBeChecked();
      expect(ochsenherzCheckbox).toBeChecked();

      fireEvent.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        publishAsGeneral: true,
        varieties: [
          { cropId: 2, publicCropId: null },
          { cropId: 3, publicCropId: null },
        ],
      })));
    });

    it('leaves deselected Sorten out of the publication', async () => {
      const onPublish = vi.fn();
      renderWizard(GENERAL_CROP, { varieties: [VARIETY_ROMA, VARIETY_OCHSENHERZ], onPublish });

      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      fireEvent.click(screen.getByRole('checkbox', { name: /^Ochsenherz/ }));
      expect(screen.getByRole('checkbox', { name: /^Ochsenherz/ })).not.toBeChecked();

      fireEvent.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        varieties: [{ cropId: 2, publicCropId: null }],
      })));
    });

    it('links a Sorte that already exists in the public library instead of duplicating it', async () => {
      publicCropListMock.mockResolvedValue({
        data: {
          results: [
            { id: 40, status: 'published', name: 'Tomate', display_name: 'Tomate', variety: 'Roma', crop_species: 1, version: 2 },
          ],
        },
      });
      const onPublish = vi.fn();
      renderWizard(GENERAL_CROP, { varieties: [VARIETY_ROMA, VARIETY_OCHSENHERZ], onPublish });

      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      await waitFor(() => expect(publicCropListMock).toHaveBeenLastCalledWith(
        { crop_species: 1, page_size: 200 }, expect.any(AbortSignal),
      ));
      await waitFor(() => expect(screen.getAllByText('bereits vorhanden – wird verknüpft')).toHaveLength(1));

      fireEvent.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        varieties: [
          { cropId: 2, publicCropId: 40, baseVersion: 2 },
          { cropId: 3, publicCropId: null },
        ],
      })));
    });
    it('warns instead of silently offering every Sorte as new when the library lookup fails', async () => {
      publicCropListMock.mockRejectedValue(new Error('network down'));
      const onPublish = vi.fn();
      renderWizard(GENERAL_CROP, { varieties: [VARIETY_ROMA, VARIETY_OCHSENHERZ], onPublish });

      await screen.findByRole('combobox', { name: /Offizielle Kulturart/i });
      await selectSpeciesOption('Tomate');
      await waitFor(() => expect(screen.getByText(/Der Bibliothekseintrag konnte nicht ermittelt werden/)).toBeInTheDocument());

      expect(await screen.findByRole('button', { name: 'Jetzt veröffentlichen' })).toBeDisabled();
      expect(onPublish).not.toHaveBeenCalled();
      const retry = await screen.findByRole('button', { name: 'Erneut versuchen' });
      publicCropListMock.mockResolvedValue({ data: { results: [] } });
      await userEvent.setup().click(retry);
      fireEvent.click(await findEnabledPublishButton());
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        varieties: [{ cropId: 2, publicCropId: null }, { cropId: 3, publicCropId: null }],
      })));
    });
  });

  describe('inline required timing gaps (#2576, #2629)', () => {
    const requiredGrowthGap = [
      { field: 'growth_duration_days', label_key: 'library.publishWizard.fields.growth_duration_days' },
    ];

    it('shows the required field without alert boxes, keeps it while typing and publishes with the value', async () => {
      publishPreviewMock.mockImplementation((_id, params?: { field_updates?: { growth_duration_days?: number } }) => {
        const hasGrowth = typeof params?.field_updates?.growth_duration_days === 'number';
        return Promise.resolve({
          data: {
            crop_species: { id: 1, name: 'Tomate' },
            original_language_code: 'de',
            available_language_codes: ['de'],
            missing_required_fields: hasGrowth ? [] : requiredGrowthGap,
            duplicates: [],
            can_publish: hasGrowth,
            blocking_reasons: hasGrowth ? [] : ['missing_required_fields'],
            general_crop_notice: null,
          },
        });
      });

      const onPublish = vi.fn().mockResolvedValue(true);
      const cropWithoutTiming: Crop = {
        ...GENERAL_CROP,
        updated_at: '2026-12-12T10:00:00Z',
        growth_duration_pre_cultivation_days: undefined,
        harvest_duration_days: undefined,
      };
      renderWizard(cropWithoutTiming, { onPublish });

      const growthInput = await screen.findByLabelText(/^Wachstumsdauer \(Tage\)/);
      expect(growthInput).toBeRequired();
      expect(growthInput).toHaveAccessibleDescription('Pflichtangabe für die Kulturbibliothek');
      expect(growthInput).toHaveAttribute('aria-invalid', 'false');
      expect(screen.queryByText(/Alle Pflichtfelder sind ausgefüllt/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Diese Angaben fehlen noch/)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Erntedauer/)).not.toBeInTheDocument();
      expect(screen.getByRole('dialog').querySelector('.MuiAlert-root')).toBeNull();

      const publishButton = screen.getByRole('button', { name: 'Jetzt veröffentlichen' });
      expect(publishButton).toBeEnabled();

      const user = userEvent.setup();
      await user.click(publishButton);
      expect(onPublish).not.toHaveBeenCalled();
      expect(growthInput).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Trag die Wachstumsdauer ein.')).toBeVisible();
      expect(screen.getByText('Pflichtangabe für die Kulturbibliothek')).toBeVisible();
      await waitFor(() => expect(growthInput).toHaveFocus());

      // The field stays on screen once it is filled; the error disappears and publishing succeeds.
      await user.type(growthInput, '60');
      expect(screen.queryByText('Trag die Wachstumsdauer ein.')).not.toBeInTheDocument();

      const enabledPublishButton = await findEnabledPublishButton();
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(screen.getByLabelText(/^Wachstumsdauer \(Tage\)/)).toHaveValue(60);
      expect(screen.queryByText(/Alle Pflichtfelder sind ausgefüllt/)).not.toBeInTheDocument();
      expect(onPublish).not.toHaveBeenCalled();

      await user.click(enabledPublishButton);
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        cropSpeciesId: 1,
        originalLanguageCode: 'de',
        publishAsGeneral: true,
        cropUpdatedAt: '2026-12-12T10:00:00Z',
        fieldUpdates: { growth_duration_days: 60 },
      })));
    });

    it('shows no timing fields when nothing required is missing', async () => {
      publishPreviewMock.mockResolvedValue({
        data: {
          crop_species: { id: 1, name: 'Tomate' },
          original_language_code: 'de',
          available_language_codes: ['de'],
          missing_required_fields: [],
          duplicates: [],
          can_publish: true,
          blocking_reasons: [],
          general_crop_notice: null,
        },
      });

      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard({ ...GENERAL_CROP, growth_duration_pre_cultivation_days: 60, harvest_duration_days: undefined }, { onPublish });

      const publishButton = await findEnabledPublishButton();
      expect(screen.queryByLabelText(/Erntedauer|Wachstumsdauer/)).not.toBeInTheDocument();

      fireEvent.click(publishButton);

      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        cropSpeciesId: 1,
        publishAsGeneral: true,
      })));
      expect(onPublish.mock.calls[0][0]).not.toHaveProperty('fieldUpdates');
    });

    it('asks a perennial for its harvest window on submit and discards edits on cancel', async () => {
      publishPreviewMock.mockResolvedValue({
        data: {
          crop_species: { id: 1, name: 'Tomate' },
          original_language_code: 'de',
          available_language_codes: ['de'],
          missing_required_fields: [
            { field: 'annual_harvest_window', label_key: 'annualHarvest.window' },
          ],
          duplicates: [],
          can_publish: false,
          blocking_reasons: ['missing_required_fields'],
          general_crop_notice: null,
        },
      });

      const onPublish = vi.fn();
      const onClose = vi.fn();
      renderWizard({ ...GENERAL_CROP, life_cycle: 'perennial' }, { onPublish, onClose });

      const startInput = await screen.findByLabelText(/^Jährlicher Erntebeginn/);
      const endInput = screen.getByLabelText(/^Jährliches Ernteende/);
      expect(startInput).toBeVisible();
      expect(endInput).toBeVisible();
      expect(screen.queryByLabelText(/Standzeit/)).not.toBeInTheDocument();
      expect(screen.getByText('Pflichtangabe für die Kulturbibliothek')).toBeVisible();

      const user = userEvent.setup();
      const publishButton = screen.getByRole('button', { name: 'Jetzt veröffentlichen' });
      expect(publishButton).toBeEnabled();
      await user.click(publishButton);
      expect(onPublish).not.toHaveBeenCalled();
      expect(startInput).toHaveAttribute('aria-invalid', 'true');
      expect(endInput).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getAllByText('Trag das Erntefenster ein.')).toHaveLength(2);
      expect(screen.getByText('Pflichtangabe für die Kulturbibliothek')).toBeVisible();
      await waitFor(() => expect(startInput).toHaveFocus());

      await user.click(screen.getByRole('button', { name: 'Abbrechen', exact: true }));

      expect(onClose).toHaveBeenCalledOnce();
      expect(onPublish).not.toHaveBeenCalled();
    });
  });

  describe('contributor sources (#2629)', () => {
    it('sends the chosen source with a sync push and shows an inline error for an unassigned additional source', async () => {
      publicCropGetMock.mockResolvedValue({
        data: { id: 55, status: 'published', name: 'Bohne', display_name: 'Bohne', variety: '', crop_species: 1, version: 6 },
      });
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: false,
          changes: [
            { field: 'thousand_kernel_weight_g', local_value: 472, public_value: 400, pushable: true },
            { field: 'harvest_duration_days', local_value: 60, public_value: null, pushable: true },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...GENERAL_CROP, owned_public_crop_id: 55 }, { onSyncPublicCrop });

      fireEvent.click(await screen.findByRole('button', { name: 'Alle teilen' }));
      const user = userEvent.setup();
      await user.click(screen.getByTestId('contributor-source-toggle'));
      await user.click(screen.getByRole('button', { name: 'Saatgutanbieter' }));
      await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));
      await user.click(within(screen.getByTestId('contributor-source-specific')).getByRole('button', { name: 'Andere' }));

      const syncButton = screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ });
      expect(syncButton).toBeEnabled();
      await user.click(syncButton);
      expect(onSyncPublicCrop).not.toHaveBeenCalled();
      const group = screen.getByRole('group', { name: 'Gilt für' });
      expect(group).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).toBeVisible();
      expect(within(group).getAllByRole('button')[0]).toHaveFocus();

      await user.click(within(group).getAllByRole('button')[0]);
      expect(screen.queryByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).not.toBeInTheDocument();
      await user.click(syncButton);

      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalled());
      const provenance = onSyncPublicCrop.mock.calls[0][0].proposedProvenance;
      expect(Object.values(provenance).map((entry) => (entry as { sources: Array<{ kind: string }> }).sources[0].kind).sort())
        .toEqual(['other', 'seed_supplier']);
    });

    const expandSources = async () => {
      const user = userEvent.setup();
      await user.click(await screen.findByTestId('contributor-source-toggle'));
      return user;
    };

    it('publishes a chosen source kind alone as the source of every contributed group', async () => {
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(GENERAL_CROP, { onPublish });
      const user = await expandSources();

      await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
      await user.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalled());
      expect(onPublish.mock.calls[0][0].proposedProvenance).toEqual({
        growth_duration_pre_cultivation_days: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
        harvest_duration_days: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
      });
    });

    it('sends no source when none was chosen', async () => {
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(GENERAL_CROP, { onPublish });

      fireEvent.click(await findEnabledPublishButton());
      await waitFor(() => expect(onPublish).toHaveBeenCalled());
      expect(onPublish.mock.calls[0][0]).not.toHaveProperty('proposedProvenance');
    });

    it('shows a field error until the additional source has a field group, then maps both sources', async () => {
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(GENERAL_CROP, { onPublish });
      const user = await expandSources();

      await user.click(screen.getByRole('button', { name: 'Literatur / Merkblatt' }));
      // Nothing creates the block by itself; only the button does.
      expect(screen.queryByTestId('contributor-source-specific')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));
      const block = screen.getByTestId('contributor-source-specific');

      // An empty block is ignored.
      expect(await findEnabledPublishButton()).toBeEnabled();

      await user.click(within(block).getByRole('button', { name: 'Saatgutanbieter' }));
      const publishButton = screen.getByRole('button', { name: 'Jetzt veröffentlichen' });
      expect(publishButton).toBeEnabled();
      await user.click(publishButton);
      expect(onPublish).not.toHaveBeenCalled();
      const group = screen.getByRole('group', { name: 'Gilt für' });
      expect(group).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).toBeVisible();
      expect(within(group).getAllByRole('button')[0]).toHaveFocus();

      await user.click(within(group).getByRole('button', { name: 'Erntedauer (Tage)' }));
      expect(screen.queryByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).not.toBeInTheDocument();
      await user.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalled());
      expect(onPublish.mock.calls[0][0].proposedProvenance).toEqual({
        growth_duration_pre_cultivation_days: { sources: [{ kind: 'reference', title: '', url: '' }], scope: '' },
        harvest_duration_days: { sources: [{ kind: 'seed_supplier', title: '', url: '' }], scope: '' },
      });
    });

    it('keeps submit enabled when contribution consent is unchecked and shows the error at the checkbox (#2711)', async () => {
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(GENERAL_CROP, { onPublish, termsAlreadyAccepted: false });
      const user = userEvent.setup();

      const publishButton = await findEnabledPublishButton();
      await user.click(publishButton);

      const checkbox = await screen.findByRole('checkbox', { name: /CC BY-SA|veröffentlichen/i });
      expect(onPublish).not.toHaveBeenCalled();
      expect(checkbox).not.toHaveAttribute('aria-invalid', 'true');
      expect(publishButton).toBeEnabled();

      await user.click(publishButton);
      expect(onPublish).not.toHaveBeenCalled();
      expect(checkbox).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByText('Stimme den Beitragsbedingungen zu.')).toBeVisible();
      await waitFor(() => expect(checkbox).toHaveFocus());

      await user.click(checkbox);
      expect(screen.queryByText('Stimme den Beitragsbedingungen zu.')).not.toBeInTheDocument();
      await user.click(publishButton);
      await waitFor(() => expect(onPublish).toHaveBeenCalledWith(expect.objectContaining({
        acceptedPublicLibraryTerms: true,
      })));
    });

    it('offers only backend-contributed groups for a variety and limits the main source to them (#2706)', async () => {
      const varietyCrop: Crop = {
        ...GENERAL_CROP,
        id: 21,
        variety: 'San Marzano',
        seed_type: 'open_pollinated',
        notes: 'Aromatisch',
        growth_duration_pre_cultivation_days: undefined,
        harvest_duration_days: undefined,
        crop_family: '',
        effective_values: {
          crop_family: 'Solanaceae',
          growth_duration_pre_cultivation_days: 75,
          harvest_duration_days: 30,
        },
      };
      publishPreviewMock.mockResolvedValue({
        data: {
          crop_species: { id: 1, name: 'Bohne' },
          original_language_code: 'de',
          available_language_codes: ['de'],
          missing_required_fields: [],
          duplicates: [],
          can_publish: true,
          blocking_reasons: [],
          general_crop_notice: null,
          contributed_provenance_groups: ['seed_type', 'notes'],
        },
      });
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(varietyCrop, { onPublish });
      const user = await expandSources();

      await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
      await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));

      const groupChips = within(screen.getByRole('group', { name: 'Gilt für' })).getAllByRole('button');
      expect(groupChips.map((chip) => chip.textContent)).toEqual(['Saatguttyp', 'Notizen']);

      await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte entfernen' }));
      await user.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalled());
      expect(onPublish.mock.calls[0][0].proposedProvenance).toEqual({
        seed_type: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
        notes: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
      });
    });

    it('includes an inline required field value in Applies to and the main source (#2706)', async () => {
      const incompleteVariety: Crop = {
        ...GENERAL_CROP,
        id: 22,
        variety: 'Frühsorte',
        growth_duration_pre_cultivation_days: undefined,
        harvest_duration_days: undefined,
        notes: 'Frühe Reife',
        effective_values: { crop_family: 'Fabaceae' },
      };
      publishPreviewMock.mockImplementation((_id, params?: { field_updates?: { growth_duration_days?: number } }) => {
        const hasDuration = Boolean(params?.field_updates?.growth_duration_days);
        return Promise.resolve({
          data: {
            crop_species: { id: 1, name: 'Bohne' },
            original_language_code: 'de',
            available_language_codes: ['de'],
            missing_required_fields: hasDuration
              ? []
              : [{ field: 'growth_duration_days', label_key: 'form.growthDuration' }],
            duplicates: [],
            can_publish: hasDuration,
            blocking_reasons: hasDuration ? [] : ['missing_required_fields'],
            general_crop_notice: null,
            contributed_provenance_groups: hasDuration ? ['growth_duration_pre_cultivation_days', 'notes'] : ['notes'],
          },
        });
      });
      const onPublish = vi.fn().mockResolvedValue(true);
      renderWizard(incompleteVariety, { onPublish });

      const durationInput = await screen.findByLabelText(/Wachstumsdauer/i);
      const user = userEvent.setup();
      await user.type(durationInput, '65');

      await user.click(await screen.findByTestId('contributor-source-toggle'));
      await user.click(screen.getByRole('button', { name: 'Literatur / Merkblatt' }));
      await user.click(await screen.findByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));

      const groupChips = within(screen.getByRole('group', { name: 'Gilt für' })).getAllByRole('button');
      expect(groupChips.map((chip) => chip.textContent)).toEqual(['Wachstumsdauer (Tage)', 'Notizen']);

      await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte entfernen' }));
      await user.click(await findEnabledPublishButton());

      await waitFor(() => expect(onPublish).toHaveBeenCalled());
      expect(onPublish.mock.calls[0][0].proposedProvenance).toEqual({
        growth_duration_pre_cultivation_days: { sources: [{ kind: 'reference', title: '', url: '' }], scope: '' },
        notes: { sources: [{ kind: 'reference', title: '', url: '' }], scope: '' },
      });
    });

    it('shows the general moderator note once and opens the source section without moving focus when proposing again (#3361)', async () => {
      publicCropGetMock.mockResolvedValue({
        data: { id: 55, status: 'published', name: 'Bohne', display_name: 'Bohne', variety: '', crop_species: 1, version: 6 },
      });
      publicSyncPreviewMock.mockResolvedValue({
        data: {
          public_crop_id: 55,
          public_version: 6,
          requires_moderation: true,
          moderator_notes: [
            { note: 'Bitte nenne eine Quelle für die Werte.', fields: ['distance_within_row_m', 'row_spacing_m'] },
          ],
          changes: [
            {
              field: 'distance_within_row_m', local_value: 0.35, public_value: 0.3, pushable: true, pinnable: true,
              not_accepted: true, moderator_note: 'Welches Saatgutbuch?',
            },
            {
              field: 'row_spacing_m', local_value: 0.4, public_value: 0.3, pushable: true, pinnable: true,
              not_accepted: true, moderator_note: '',
            },
          ],
        },
      });
      const onSyncPublicCrop = vi.fn().mockResolvedValue({ success: true });
      renderWizard({ ...GENERAL_CROP, owned_public_crop_id: 55 }, { onSyncPublicCrop });

      const generalBox = await screen.findByTestId('public-crop-sync-general-notes');
      expect(generalBox).toHaveTextContent('Bitte nenne eine Quelle für die Werte.');
      expect(screen.getAllByText('Bitte nenne eine Quelle für die Werte.')).toHaveLength(1);
      expect(screen.getByTestId('public-crop-sync-moderator-note-distance_within_row_m'))
        .toHaveTextContent('Welches Saatgutbuch?');
      expect(screen.queryByTestId('public-crop-sync-moderator-note-row_spacing_m')).not.toBeInTheDocument();
      // Both not-accepted fields start on "Nur lokal", so the source section is hidden initially.
      expect(screen.queryByTestId('contributor-source-section')).not.toBeInTheDocument();

      const user = userEvent.setup();
      const rowSpacingRow = screen.getByTestId('public-crop-sync-row-row_spacing_m');
      const proposeAgainRadio = within(rowSpacingRow).getByRole('radio', { name: 'Erneut vorschlagen' });
      await user.click(proposeAgainRadio);

      // Source section opens automatically and focus stays on the chosen radio input.
      const toggle = screen.getByTestId('contributor-source-toggle');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('button', { name: 'Literatur / Merkblatt' })).toBeVisible();
      expect(proposeAgainRadio).toHaveFocus();

      // The section can still be closed by the user.
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      // Choosing "Nur lokal" again for all fields hides the source section as before.
      await user.click(within(rowSpacingRow).getByRole('radio', { name: 'Nur lokal behalten' }));
      expect(screen.queryByTestId('contributor-source-section')).not.toBeInTheDocument();

      // Choosing "Erneut vorschlagen" again opens it and the source stays optional on submit.
      await user.click(proposeAgainRadio);
      expect(screen.getByTestId('contributor-source-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(proposeAgainRadio).toHaveFocus();

      await user.click(screen.getByRole('button', { name: /^(Beitragen|Übernehmen)$/ }));
      await waitFor(() => expect(onSyncPublicCrop).toHaveBeenCalled());
      expect(onSyncPublicCrop.mock.calls[0][0].pushFields).toEqual(['row_spacing_m']);
      expect(onSyncPublicCrop.mock.calls[0][0]).not.toHaveProperty('proposedProvenance');
    });
  });
});
