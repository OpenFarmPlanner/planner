/**
 * Renders CropForm against the *real* BasicInfoSection.
 *
 * CropForm.test.tsx mocks that section away, so it verifies the form's
 * callbacks but not that the fields are actually wired to them. The Add-crop
 * dialog once lost its library prefill entirely — the Name field kept
 * rendering suggestions while the only code path that prefills and links moved
 * to a Variety field that `formKind="crop"` never renders — and every mocked
 * test still passed. These cases cover that gap at the DOM level.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CropForm } from '../crops/CropForm';
import type { Crop, PublicCrop } from '../api/types';
import { translatePage } from '../test-utils/translatePage';

vi.mock('../i18n', async () => {
  const { default: deCommon } = await import('../i18n/locales/de/common.json');
  const { default: deCrops } = await import('../i18n/locales/de/crops.json');
  const namespaced: Record<string, string> = {
    'common:errors.unresolvedSave': deCommon.errors.unresolvedSave,
    'common:validation.speciesInvariantConflict': deCommon.validation.speciesInvariantConflict,
    'crops:form.cropFamily': deCrops.form.cropFamily,
    'crops:form.nutrientDemand': deCrops.form.nutrientDemand,
    'crops:form.rotationBreakYears': deCrops.form.rotationBreakYears,
  };
  // The sync summary nests translated parts; echo them so a test can read which were used.
  const nestedParams: Record<string, string> = {
    'library.sync.summarySingle': 'part',
    'library.publicUpdate.summaryApplyWithOwn': 'own',
  };
  return {
    useTranslation: () => ({
      t: (key: string, params?: Record<string, unknown>) => (key in nestedParams
        ? `${key}(${String(params?.[nestedParams[key]])})`
        : namespaced[key] ?? key),
      i18n: { resolvedLanguage: 'de' },
    }),
  };
});

const { cropDuplicateCheckMock, publicCropListMock, supplierListMock } = vi.hoisted(() => ({
  cropDuplicateCheckMock: vi.fn().mockResolvedValue({ data: { exists: false } }),
  publicCropListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
  supplierListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, duplicateCheck: cropDuplicateCheckMock },
    publicCropAPI: { ...actual.publicCropAPI, list: publicCropListMock },
    supplierAPI: { list: supplierListMock, listAll: async () => (await supplierListMock()).data, create: vi.fn() },
  };
});

const GENERAL_TOMATO = {
  id: 40,
  status: 'published',
  name: 'Tomate',
  display_name: 'Tomate',
  variety: '',
  crop_species: 7,
  crop_family: 'Nachtschattengewächse',
  growth_duration_pre_cultivation_days: 80,
  version: 2,
} as PublicCrop;

const MONEYMAKER = {
  id: 42,
  status: 'published',
  name: 'Tomate',
  display_name: 'Tomate',
  variety: 'Moneymaker',
  crop_species: 7,
  version: 3,
} as PublicCrop;

const mockLibrary = (speciesResults: PublicCrop[]) => {
  publicCropListMock.mockImplementation((params: { q?: string; crop_species?: number }) => Promise.resolve({
    data: { results: params.crop_species === 7 ? speciesResults : [MONEYMAKER] },
  }));
};

const getNameInput = () => screen.getByRole('combobox', { name: /form\.name/ });

describe('CropForm library autocomplete (real BasicInfoSection)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    supplierListMock.mockResolvedValue({ data: { results: [] } });
    publicCropListMock.mockResolvedValue({ data: { results: [] } });
  });

  it('suggests public crop species while typing in the Add-crop dialog', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });

    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { q: 'Toma' },
      expect.any(AbortSignal),
    ));
    const options = await screen.findAllByRole('option');
    // Species-level only — never a "Species · Variety" combination.
    expect(options.map((option) => option.textContent)).toEqual(['Tomate']);
  });

  it('links immediately and fills empty fields when a name suggestion is picked from the list', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

    // A list pick is an explicit choice: the linked state shows right away,
    // without the "Mit Kulturbibliothek verknüpfen" button.
    await screen.findByText('form.publicCropLinkedHint');
    expect(screen.getByRole('button', { name: 'form.publicCropUnlinkAction' })).toBeInTheDocument();
    expect(screen.queryByText('form.publicCropLinkHint')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument();
    expect(getNameInput()).toHaveValue('Tomate');
    expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse');
    expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(80);
    expect(screen.getByText('form.publicCropLinkFilled')).toBeInTheDocument();
  });

  it('suggests only the matched species varieties in the optional first-variety field', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    fireEvent.change(firstVarietyInput, { target: { value: 'Mo' } });

    const listbox = await screen.findByRole('listbox');
    // The general entry carries an empty variety and must not become an option.
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual(['Moneymaker']);
  });

  it('keeps the Kultur link when a free-text first variety name is entered', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

    await screen.findByText('form.publicCropLinkedHint');

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    fireEvent.change(firstVarietyInput, { target: { value: 'Custom' } });

    expect(screen.getByText('form.publicCropLinkedHint')).toBeInTheDocument();
    expect(screen.queryByText('form.publicCropSourceHintVariety')).not.toBeInTheDocument();
  });

  it('labels suggestions as coming from the public crop library while typing', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    await screen.findByRole('option', { name: 'Tomate' });

    expect(screen.getByText('form.publicCropSuggestionsGroupLabel')).toBeInTheDocument();
  });

  it('links the first variety and shows the source hint when its suggestion is picked from the dropdown', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

    await screen.findByText('form.publicCropLinkedHint');

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    fireEvent.change(firstVarietyInput, { target: { value: 'Mo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Moneymaker' }));

    await waitFor(() => expect(screen.getByText('form.publicCropSourceHintVariety')).toBeInTheDocument());
    expect(screen.queryByText('form.publicCropSourceHint')).not.toBeInTheDocument();
  });

  it('offers an explicit apply action instead of silently linking when typed first-variety text matches exactly', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    fireEvent.change(firstVarietyInput, { target: { value: 'Moneymaker' } });
    fireEvent.keyDown(firstVarietyInput, { key: 'Escape' });

    expect(screen.queryByText('form.publicCropSourceHintVariety')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByText('form.publicCropApplyAction'));

    await waitFor(() => expect(screen.getByText('form.publicCropSourceHintVariety')).toBeInTheDocument());
  });

  it('prefills the general crop fields when a Sorte is picked without ever explicitly linking the Name', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    // Exact-matching text alone (no dropdown pick) is enough to unlock the
    // Sorte suggestions, but it does not link crop_species on the draft.
    fireEvent.change(getNameInput(), { target: { value: 'Tomate' } });
    await screen.findByRole('option', { name: 'Tomate' });

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    fireEvent.change(firstVarietyInput, { target: { value: 'Mo' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Moneymaker' }));

    // The parent crop draft must also carry the species' general fields now,
    // not just the (separately saved) variety row.
    await waitFor(() => expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse'));
  });

  it('prefills the general crop fields when a matched Sorte is applied via the explicit apply hint', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Tomate' } });
    await screen.findByRole('option', { name: 'Tomate' });

    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    fireEvent.change(firstVarietyInput, { target: { value: 'Moneymaker' } });
    fireEvent.keyDown(firstVarietyInput, { key: 'Escape' });
    // The untouched Name field's own "apply" hint (offered because its typed
    // text also matches "Tomate" exactly) renders with the same label - the
    // Sorte field's hint is the one that appears last.
    const applyButtons = await screen.findAllByText('form.publicCropApplyAction');
    fireEvent.click(applyButtons[applyButtons.length - 1]);

    await waitFor(() => expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse'));
  });

  it('keeps the first-variety field as plain free text for an unmatched crop name', async () => {
    mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.change(getNameInput(), { target: { value: 'Tomaten' } });
    await screen.findByRole('option', { name: 'Tomate' });

    // "Tomaten" never exactly matched the species, so no variety lookup ran.
    expect(publicCropListMock).not.toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    );
    const firstVarietyInput = screen.getByRole('combobox', { name: /form\.firstVarietyLabel/ });
    fireEvent.change(firstVarietyInput, { target: { value: 'Mo' } });
    expect(firstVarietyInput).toHaveValue('Mo');
    // The name field's own dropdown may still be open, so assert on the
    // variety suggestion specifically rather than on any listbox.
    expect(screen.queryByRole('option', { name: 'Moneymaker' })).not.toBeInTheDocument();
  });

  describe('linking a new Kultur to the crop library', () => {
    const typeMatchingName = async (value = 'Tomate') => {
      fireEvent.change(getNameInput(), { target: { value } });
      return screen.findByRole('button', { name: 'form.publicCropLinkAction' });
    };
    // The library match can arrive before the debounced duplicate-name check
    // has finished, and Create stays disabled until it has.
    const clickCreate = async (): Promise<void> => {
      const createButton = screen.getByRole('button', { name: 'form.create' });
      await waitFor(() => expect(createButton).toBeEnabled());
      fireEvent.click(createButton);
    };

    it('offers the link for typed text that matches an entry and links on the button', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);

      render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);
      const linkButton = await typeMatchingName();

      expect(screen.getByText('form.publicCropLinkHint')).toBeInTheDocument();
      // Typed text alone never links or fills anything.
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('');

      fireEvent.click(linkButton);

      await screen.findByText('form.publicCropLinkedHint');
      expect(screen.queryByText('form.publicCropLinkHint')).not.toBeInTheDocument();
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse');
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(80);
      expect(screen.getByText('form.publicCropLinkFilled')).toBeInTheDocument();

      await clickCreate();
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
        name: 'Tomate',
        link_public_crop: GENERAL_TOMATO.id,
        crop_species: 7,
        growth_duration_pre_cultivation_days: 80,
      }));
      expect(onSave.mock.calls[0][0].source_public_crop).toBeFalsy();
    });

    // Regression: a linked crop showed "Bibliothek aktualisieren" right after
    // creation because the sowing depth was rounded to whole centimetres.
    it('takes a fractional sowing depth from the entry unrounded', async () => {
      mockLibrary([{ ...GENERAL_TOMATO, sowing_depth_m: 0.015 } as PublicCrop, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);

      render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);
      fireEvent.click(await typeMatchingName());
      await screen.findByText('form.publicCropLinkedHint');
      await clickCreate();

      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0].sowing_depth_cm).toBe(1.5);
    });

    // Regression: the old "Werte übernehmen" button was offered for every
    // name match, but for a match it could not apply (no general entry of the
    // species, or a legacy entry without a species) clicking it did nothing.
    it('offers no link for a matched species without a general library entry', async () => {
      mockLibrary([MONEYMAKER]);

      render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
      fireEvent.change(getNameInput(), { target: { value: 'Tomate' } });
      await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
        { crop_species: 7 },
        expect.any(AbortSignal),
      ));

      expect(screen.queryByRole('button', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'form.publicCropApplyAction' })).not.toBeInTheDocument();
    });

    it('offers no dead apply action for a legacy entry without a crop species', async () => {
      publicCropListMock.mockResolvedValue({
        data: { results: [{ ...GENERAL_TOMATO, id: 50, name: 'Topinambur', display_name: 'Topinambur', crop_species: null }] },
      });

      render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
      fireEvent.change(getNameInput(), { target: { value: 'Topinambur' } });
      await screen.findByRole('option', { name: 'Topinambur' });

      expect(screen.queryByRole('button', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'form.publicCropApplyAction' })).not.toBeInTheDocument();
    });

    it('asks per field before overwriting values the user already entered', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);

      render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '60' } });
      fireEvent.click(await typeMatchingName());

      const dialog = await screen.findByRole('dialog', { name: 'form.publicCropLinkAction' });
      expect(within(dialog).getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days')).toBeInTheDocument();
      // Empty fields are no conflict and are not listed.
      expect(within(dialog).queryByTestId('public-crop-sync-row-crop_family')).not.toBeInTheDocument();
      // Nothing changes before the user decides.
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(60);
      expect(screen.queryByText('form.publicCropLinkedHint')).not.toBeInTheDocument();

      // The link flow's preselection takes the library value and says it replaces the own one; keep our own.
      const summary = within(dialog).getByTestId('public-crop-sync-summary');
      expect(summary).toHaveTextContent('library.publicUpdate.summaryReplacesOwn');
      fireEvent.click(within(dialog).getByRole('radio', { name: 'library.linkExisting.keepLocal' }));
      expect(summary).not.toHaveTextContent('library.publicUpdate.summaryReplacesOwn');
      fireEvent.click(within(dialog).getByRole('button', { name: 'form.publicCropLinkConfirm' }));

      await screen.findByText('form.publicCropLinkedHint');
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(60);
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument());

      await clickCreate();
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
        link_public_crop: GENERAL_TOMATO.id,
        growth_duration_pre_cultivation_days: 60,
      }));
    });

    it('cancelling the per-field choice neither links nor changes anything', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

      render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '60' } });
      fireEvent.click(await typeMatchingName());

      const dialog = await screen.findByRole('dialog', { name: 'form.publicCropLinkAction' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'form.cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument());
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(60);
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('');
      expect(screen.getByRole('button', { name: 'form.publicCropLinkAction' })).toBeInTheDocument();
    });

    it('opens the per-field choice for a list pick that conflicts with entered values', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

      render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '60' } });
      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

      const dialog = await screen.findByRole('dialog', { name: 'form.publicCropLinkAction' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'form.publicCropLinkConfirm' }));

      await screen.findByText('form.publicCropLinkedHint');
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(80);
    });

    it('"Verknüpfung aufheben" removes the link and keeps the form values', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);

      render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);
      fireEvent.click(await typeMatchingName());
      fireEvent.click(await screen.findByRole('button', { name: 'form.publicCropUnlinkAction' }));

      expect(screen.queryByText('form.publicCropLinkedHint')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'form.publicCropLinkAction' })).toBeInTheDocument();
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse');

      await clickCreate();
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0].link_public_crop).toBeUndefined();
      expect(onSave.mock.calls[0][0].growth_duration_pre_cultivation_days).toBe(80);
    });

    it('drops the link when the name is edited after a list pick, keeping the values', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

      render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));
      await screen.findByText('form.publicCropLinkedHint');

      fireEvent.change(getNameInput(), { target: { value: 'Tomate gelb' } });

      expect(screen.queryByText('form.publicCropLinkedHint')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'form.publicCropLinkAction' })).not.toBeInTheDocument();
      expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse');
      expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(80);

      // Back to text that matches an entry: the unlinked hint returns.
      fireEvent.change(getNameInput(), { target: { value: 'Tomate' } });
      expect(await screen.findByRole('button', { name: 'form.publicCropLinkAction' })).toBeInTheDocument();
      expect(screen.getByText('form.publicCropLinkHint')).toBeInTheDocument();
      expect(screen.queryByText('form.publicCropLinkedHint')).not.toBeInTheDocument();
    });
  });

  describe('on a page translated by the browser (#2921)', () => {
    const LINKED_SPECIES_CROP: Crop = {
      id: 1,
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      crop_family: 'Solanaceae',
      nutrient_demand: 'high',
      rotation_break_years: 3,
    };
    const LINKED_VARIETY: Crop = {
      id: 2,
      name: 'Tomate',
      variety: 'Moneymaker',
      crop_species: 7,
      general_crop: LINKED_SPECIES_CROP.id,
      inherited_fields: ['crop_family', 'nutrient_demand', 'rotation_break_years'],
      effective_values: {
        crop_family: 'Solanaceae',
        nutrient_demand: 'high',
        rotation_break_years: 3,
      },
    };
    const FREE_TEXT_VARIETY: Crop = {
      id: 3,
      name: 'Eigene Tomate',
      variety: 'Hofsorte',
      crop_species: null,
      crop_family: 'Solanaceae',
      rotation_break_years: 2,
    };

    let stopTranslating = () => {};

    afterEach(() => {
      stopTranslating();
      stopTranslating = () => {};
    });

    it('keeps the form open when a linked variety loses its species link by editing the name', () => {
      render(
        <CropForm
          crop={LINKED_VARIETY}
          crops={[LINKED_SPECIES_CROP, LINKED_VARIETY]}
          formKind="variety"
          onSave={vi.fn()}
          onCancel={() => {}}
        />,
      );

      const rotationBreak = screen.getByRole('textbox', { name: 'form.rotationBreakYears' });
      expect(rotationBreak).toBeDisabled();

      stopTranslating = translatePage({ observe: true });

      fireEvent.change(getNameInput(), { target: { value: 'Tomate X' } });

      expect(getNameInput()).toHaveValue('Tomate X');
      expect(rotationBreak).toBeEnabled();
      expect(screen.getAllByLabelText('form.fieldInfoAriaLabel').length).toBeGreaterThan(0);
    });

    it('keeps the form open when a linked variety loses its species link by clearing the name', () => {
      render(
        <CropForm
          crop={LINKED_VARIETY}
          crops={[LINKED_SPECIES_CROP, LINKED_VARIETY]}
          formKind="variety"
          onSave={vi.fn()}
          onCancel={() => {}}
        />,
      );

      const rotationBreak = screen.getByRole('textbox', { name: 'form.rotationBreakYears' });
      expect(rotationBreak).toBeDisabled();

      stopTranslating = translatePage({ observe: true });

      const nameAutocompleteRoot = getNameInput().closest('.MuiAutocomplete-root') as HTMLElement;
      fireEvent.click(within(nameAutocompleteRoot).getByTitle('Clear'));

      expect(getNameInput()).toHaveValue('');
      expect(rotationBreak).toBeEnabled();
    });

    it('keeps the form open when a free-text variety gains a species link from name suggestions', async () => {
      mockLibrary([GENERAL_TOMATO, MONEYMAKER]);

      render(
        <CropForm
          crop={FREE_TEXT_VARIETY}
          crops={[LINKED_SPECIES_CROP, FREE_TEXT_VARIETY]}
          formKind="variety"
          onSave={vi.fn()}
          onCancel={() => {}}
        />,
      );

      const rotationBreak = screen.getByRole('textbox', { name: 'form.rotationBreakYears' });
      expect(rotationBreak).toBeEnabled();

      stopTranslating = translatePage({ observe: true });

      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

      await waitFor(() => expect(rotationBreak).toBeDisabled());
      expect(getNameInput()).toHaveValue('Tomate');
    });
  });

  describe('linking an existing free-text variety aligns species-invariant fields with the general crop (#3308)', () => {
    const getNutrientDemandDisplay = () => {
      const label = screen.getAllByText('form.nutrientDemand').find((el) => el.tagName === 'LABEL');
      const formControl = label?.closest('.MuiFormControl-root') as HTMLElement | null;
      if (!formControl) throw new Error('nutrient demand FormControl not found');
      return within(formControl).getByRole('combobox');
    };

    const GENERAL_CROP_WITH_VALUES: Crop = {
      id: 101,
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      crop_family: 'Solanaceae',
      nutrient_demand: 'medium',
      rotation_break_years: 3,
    };

    const GENERAL_CROP_EMPTY: Crop = {
      id: 102,
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      crop_family: null,
      nutrient_demand: '',
      rotation_break_years: null,
    };

    const LIBRARY_GENERAL_WITH_OTHER_VALUES = {
      ...GENERAL_TOMATO,
      crop_family: 'Brassicaceae',
      nutrient_demand: 'low',
    } as PublicCrop;

    it('shows the general crop values immediately and strips them on save when a free-text variety held differing values', async () => {
      mockLibrary([LIBRARY_GENERAL_WITH_OTHER_VALUES, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);
      const variety: Crop = {
        id: 201,
        name: 'Tomate',
        variety: 'Harzfeuer',
        crop_species: null,
        crop_family: 'Apiaceae',
        nutrient_demand: 'high',
        rotation_break_years: 5,
      };

      render(
        <CropForm
          crop={variety}
          crops={[GENERAL_CROP_WITH_VALUES, variety]}
          formKind="variety"
          onSave={onSave}
          onCancel={() => {}}
        />,
      );

      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

      // Even after the library general entry loads with different values,
      // the project's general crop wins for all three species-invariant fields.
      await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
        { crop_species: 7 },
        expect.any(AbortSignal),
      ));
      await waitFor(() => {
        expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Solanaceae');
        expect(getNutrientDemandDisplay()).toHaveTextContent('form.nutrientDemandMedium');
        expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toHaveValue('3');
      });
      expect(screen.getByLabelText(/form\.cropFamily/)).toBeDisabled();
      expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
        crop_species: 7,
        crop_family: null,
        nutrient_demand: '',
        rotation_break_years: null,
      }));
    });

    it('lets the project general crop win over the library entry when the variety has no own species-invariant values', async () => {
      mockLibrary([LIBRARY_GENERAL_WITH_OTHER_VALUES, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);
      const variety: Crop = {
        id: 202,
        name: 'Tomate',
        variety: 'San Marzano',
        crop_species: null,
        crop_family: null,
        nutrient_demand: '',
        rotation_break_years: null,
      };

      render(
        <CropForm
          crop={variety}
          crops={[GENERAL_CROP_WITH_VALUES, variety]}
          formKind="variety"
          onSave={onSave}
          onCancel={() => {}}
        />,
      );

      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

      await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
        { crop_species: 7 },
        expect.any(AbortSignal),
      ));
      await waitFor(() => {
        expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Solanaceae');
        expect(getNutrientDemandDisplay()).toHaveTextContent('form.nutrientDemandMedium');
        expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toHaveValue('3');
      });

      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
        crop_species: 7,
        crop_family: null,
        nutrient_demand: '',
        rotation_break_years: null,
      }));
    });

    it('preserves and sends the variety values when the project general crop has none, so they fill the gap', async () => {
      mockLibrary([LIBRARY_GENERAL_WITH_OTHER_VALUES, MONEYMAKER]);
      const onSave = vi.fn().mockResolvedValue(undefined);
      const variety: Crop = {
        id: 203,
        name: 'Tomate',
        variety: 'Ochsenherz',
        crop_species: null,
        crop_family: 'Solanaceae',
        nutrient_demand: 'high',
        rotation_break_years: 4,
      };

      render(
        <CropForm
          crop={variety}
          crops={[GENERAL_CROP_EMPTY, variety]}
          formKind="variety"
          onSave={onSave}
          onCancel={() => {}}
        />,
      );

      fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

      await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
        { crop_species: 7 },
        expect.any(AbortSignal),
      ));
      await waitFor(() => {
        expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Solanaceae');
        expect(getNutrientDemandDisplay()).toHaveTextContent('form.nutrientDemandHigh');
        expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toHaveValue('4');
      });

      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
        crop_species: 7,
        crop_family: 'Solanaceae',
        nutrient_demand: 'high',
        rotation_break_years: 4,
      }));
    });

    it('shows the translated field error without reporting an incident when the server rejects a stale race', async () => {
      mockLibrary([MONEYMAKER]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const onCancel = vi.fn();
      const onSave = vi.fn().mockRejectedValue({
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            nutrient_demand: [
              'This field belongs to the general crop, which already holds a different value. Change it on the general crop instead.',
            ],
            code: 'validation_error',
            field_errors: {
              nutrient_demand: [{ code: 'species_invariant_conflict' }],
            },
          },
          headers: { 'x-save-validation': 'crop_update nutrient_demand:species_invariant_conflict' },
        },
      });
      const variety: Crop = {
        id: 204,
        name: 'Tomate',
        variety: 'StaleRace',
        crop_species: null,
        nutrient_demand: 'high',
      };

      try {
        render(
          <CropForm
            crop={variety}
            crops={[GENERAL_CROP_EMPTY, variety]}
            formKind="variety"
            onSave={onSave}
            onCancel={onCancel}
          />,
        );

        fireEvent.change(getNameInput(), { target: { value: 'Toma' } });
        fireEvent.click(await screen.findByRole('option', { name: 'Tomate' }));

        await waitFor(() => expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toBeDisabled());
        fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

        expect(await screen.findByText(
          'Nährstoffbedarf: Dieser Wert gehört zur allgemeinen Kultur, die bereits einen anderen Wert hat. Ändere ihn stattdessen bei der allgemeinen Kultur.',
        )).toBeInTheDocument();
        expect(screen.queryByText(/automatisch benachrichtigt/)).not.toBeInTheDocument();
        expect(send).not.toHaveBeenCalled();
        expect(onCancel).not.toHaveBeenCalled();
      } finally {
        send.mockRestore();
      }
    });
  });
});

const serve = (...entries: PublicCrop[]) => {
  publicCropListMock.mockImplementation((params: { q?: string; crop_species?: number }) => Promise.resolve({
    data: {
      results: params.crop_species == null ? entries : entries.filter((entry) => entry.crop_species === params.crop_species),
    },
  }));
};

const pickName = async (name: string) => {
  fireEvent.change(getNameInput(), { target: { value: name.slice(0, 4) } });
  fireEvent.click(await screen.findByRole('option', { name }));
};

const save = async (onSave: ReturnType<typeof vi.fn>) => {
  fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  return onSave.mock.calls[0][0] as Crop;
};

describe('CropForm keeps own values the library entry does not have (#3454)', () => {
  const RUCOLA = {
    id: 50, status: 'published', name: 'Rucola', display_name: 'Rucola', variety: '', crop_species: 7,
    crop_family: null, nutrient_demand: '', growth_duration_pre_cultivation_days: 55, version: 1,
  } as unknown as PublicCrop;

  const RAUKE: Crop = {
    id: 301, name: 'Rauke', variety: '', crop_species: null, crop_family: 'Brassicaceae',
    nutrient_demand: 'low', growth_duration_pre_cultivation_days: 30, harvest_duration_days: 20,
    rotation_break_years: 2, notes: 'Own note',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    supplierListMock.mockResolvedValue({ data: { results: [] } });
  });

  const renderRauke = () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={RAUKE} crops={[RAUKE]} formKind="crop" onSave={onSave} onCancel={() => {}} />);
    return onSave;
  };

  it('keeps family and nutrient demand and takes the growth duration when Rauke becomes Rucola', async () => {
    serve(RUCOLA);
    const onSave = renderRauke();

    await pickName('Rucola');
    await screen.findByText('form.publicCropSourceHint');

    expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(55);
    expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Brassicaceae');
    expect(await save(onSave)).toMatchObject({
      crop_species: 7, source_public_crop: 50, crop_family: 'Brassicaceae', nutrient_demand: 'low',
      growth_duration_pre_cultivation_days: 55, harvest_duration_days: 20, rotation_break_years: 2, notes: 'Own note',
    });
  });

  it('keeps those values when the species is removed again', async () => {
    serve(RUCOLA);
    const onSave = renderRauke();

    await pickName('Rucola');
    await screen.findByText('form.publicCropSourceHint');
    fireEvent.change(getNameInput(), { target: { value: 'Rauke neu' } });

    expect(await save(onSave)).toMatchObject({
      crop_species: null, crop_family: 'Brassicaceae', nutrient_demand: 'low', harvest_duration_days: 20,
      growth_duration_pre_cultivation_days: 30,
    });
  });

  it('does not keep the first species values as own ones when a second is picked', async () => {
    serve(
      { ...GENERAL_TOMATO, harvest_duration_days: 99, nutrient_demand: 'high' } as PublicCrop,
      { ...RUCOLA, crop_species: 8 },
    );
    const onSave = renderRauke();

    await pickName('Tomate');
    await waitFor(() => expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Nachtschattengewächse'));
    await pickName('Rucola');
    await waitFor(() => expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(55));

    expect(await save(onSave)).toMatchObject({
      crop_species: 8, crop_family: 'Brassicaceae', nutrient_demand: 'low', harvest_duration_days: 20,
    });
  });

  it.each([
    ['a general library entry', GENERAL_TOMATO],
    ['only a variety entry', MONEYMAKER],
  ])('gives a variety its own species values back after a species with a general crop and %s', async (_label, first) => {
    serve(first, { ...RUCOLA, crop_species: 8 });
    const general: Crop = {
      id: 302, name: 'Tomate', variety: '', crop_species: 7,
      crop_family: 'Solanaceae', nutrient_demand: 'medium', rotation_break_years: 3,
    };
    const variety: Crop = {
      id: 303, name: 'Rauke', variety: 'Wild', crop_species: null,
      crop_family: 'Brassicaceae', nutrient_demand: 'low', rotation_break_years: 5,
    };
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={variety} crops={[general, variety]} formKind="variety" onSave={onSave} onCancel={() => {}} />);

    await pickName('Tomate');
    await waitFor(() => expect(screen.getByLabelText(/form\.cropFamily/)).toHaveValue('Solanaceae'));
    await pickName('Rucola');
    await waitFor(() => expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(55));

    expect(await save(onSave)).toMatchObject({
      crop_species: 8, crop_family: 'Brassicaceae', nutrient_demand: 'low', rotation_break_years: 5,
    });
  });
});

describe('CropForm drops the link of a pick when an own name is typed again (#3502)', () => {
  const RUCOLA = {
    id: 50, status: 'published', name: 'Rucola', display_name: 'Rucola', variety: '', crop_species: 7,
    growth_duration_pre_cultivation_days: 55, version: 4,
  } as unknown as PublicCrop;

  const OWN: Crop = {
    id: 301, name: 'Testkultur', variety: '', crop_species: null, growth_duration_pre_cultivation_days: 30,
    source_public_crop: null, source_public_version: null, origin_type: 'manual',
  };

  const LINKED: Crop = {
    ...OWN, source_public_crop: 60, source_public_version: 2, origin_type: 'imported',
    is_modified_from_source: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    supplierListMock.mockResolvedValue({ data: { results: [] } });
    serve(RUCOLA, { ...GENERAL_TOMATO, crop_species: 8 } as PublicCrop);
  });

  const renderCrop = (crop: Crop, formKind: 'crop' | 'variety' = 'crop') => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(<CropForm crop={crop} crops={[crop]} formKind={formKind} onSave={onSave} onCancel={onCancel} />);
    return { onSave, onCancel };
  };

  const typeName = (value: string) => fireEvent.change(getNameInput(), { target: { value } });
  const sourceHint = () => screen.queryByTestId('crop-library-source-hint');

  const pickRucola = async () => {
    await pickName('Rucola');
    await waitFor(() => expect(sourceHint()).toBeInTheDocument());
  };

  it('leaves an unlinked crop unlinked and removes the note', async () => {
    const { onSave } = renderCrop(OWN);

    await pickRucola();
    typeName('Testkultur neu');

    expect(sourceHint()).not.toBeInTheDocument();
    expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(30);
    expect(await save(onSave)).toMatchObject({
      crop_species: null, source_public_crop: null, source_public_version: null, origin_type: 'manual',
      growth_duration_pre_cultivation_days: 30,
    });
  });

  it('keeps the values of an entry that names its cultivation type', async () => {
    serve({ ...RUCOLA, cultivation_types: ['pre_cultivation'], cultivation_type: 'pre_cultivation' });
    const { onSave } = renderCrop(OWN);

    await pickRucola();
    typeName('Testkultur neu');

    expect(await save(onSave)).toMatchObject({
      source_public_crop: null, growth_duration_pre_cultivation_days: 55,
    });
  });

  it('gives a linked crop its previous link back after another pick', async () => {
    const { onSave } = renderCrop(LINKED);

    await pickRucola();
    await pickName('Tomate');
    await waitFor(() => expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(80));
    typeName('Testkultur neu');

    expect(sourceHint()).not.toBeInTheDocument();
    expect(await save(onSave)).toMatchObject({
      source_public_crop: 60, source_public_version: 2, origin_type: 'imported', is_modified_from_source: true,
    });
  });

  it('keeps the link of a linked crop that is only renamed', async () => {
    const { onSave } = renderCrop(LINKED);

    typeName('Testkultur neu');

    expect(await save(onSave)).toMatchObject({ name: 'Testkultur neu', source_public_crop: 60 });
  });

  it('links again when a suggestion is picked after the own name', async () => {
    const { onSave } = renderCrop(OWN);

    await pickRucola();
    typeName('Testkultur');
    await pickRucola();

    expect(await save(onSave)).toMatchObject({ crop_species: 7, source_public_crop: 50 });
  });

  it('saves a pick that only changes the link', async () => {
    const { onSave, onCancel } = renderCrop({ ...OWN, name: 'Rucola', crop_species: 7, growth_duration_pre_cultivation_days: 55 });

    typeName('Ruco');
    await pickRucola();

    expect(await save(onSave)).toMatchObject({ source_public_crop: 50 });
    expect(onCancel).not.toHaveBeenCalled();
  });

  describe('variety form', () => {
    const VARIETY: Crop = { ...OWN, name: 'Tomate', variety: 'Eigene', crop_species: 7 };
    const getVarietyInput = () => screen.getByRole('combobox', { name: /form\.variety/ });
    const typeVariety = (value: string) => fireEvent.change(getVarietyInput(), { target: { value } });
    const pickVariety = async () => {
      // The Sorte suggestions load once the Name field has been searched.
      typeName('Tomat');
      typeName('Tomate');
      await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith({ crop_species: 7 }, expect.any(AbortSignal)));
      typeVariety('Money');
      fireEvent.click(await screen.findByRole('option', { name: 'Moneymaker' }));
      expect(sourceHint()).toBeInTheDocument();
    };

    beforeEach(() => serve(MONEYMAKER));

    it.each([
      ['an unlinked variety', VARIETY, null],
      ['a linked variety', { ...VARIETY, source_public_crop: 60, source_public_version: 2 }, 60],
    ])('drops the link of a picked Sorte when %s gets its own name again', async (_label, crop, link) => {
      const { onSave } = renderCrop(crop as Crop, 'variety');

      await pickVariety();
      typeVariety('Eigene Zwei');

      expect(sourceHint()).not.toBeInTheDocument();
      expect(await save(onSave)).toMatchObject({ variety: 'Eigene Zwei', source_public_crop: link });
    });

    it('drops it in the Add-variety dialog as well', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm formKind="variety" initialDraft={{ name: 'Tomate', crop_species: 7 }} onSave={onSave} onCancel={() => {}} />);

      await pickVariety();
      typeVariety('Eigene');

      expect(sourceHint()).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'form.create' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0].source_public_crop).toBeFalsy();
    });

    it('drops the link of a picked Sorte when the name is typed again', async () => {
      const { onSave } = renderCrop(VARIETY, 'variety');

      await pickVariety();
      typeName('Eigene Kultur');

      expect(sourceHint()).not.toBeInTheDocument();
      expect(await save(onSave)).toMatchObject({ crop_species: null, source_public_crop: null });
    });

    it('keeps the link of a picked name suggestion while the own Sorte name is typed', async () => {
      serve(GENERAL_TOMATO);
      const { onSave } = renderCrop({ ...VARIETY, crop_species: null, name: 'Eigene Kultur' }, 'variety');

      await pickName('Tomate');
      await waitFor(() => expect(sourceHint()).toBeInTheDocument());
      typeVariety('Eigene Zwei');

      expect(sourceHint()).toBeInTheDocument();
      expect(await save(onSave)).toMatchObject({ source_public_crop: 40 });
    });
  });
});

describe('CropForm places the duration of an entry without cultivation type (#3597)', () => {
  const RUCOLA = {
    id: 50, status: 'published', name: 'Rucola', display_name: 'Rucola', variety: '', crop_species: 7,
    growth_duration_pre_cultivation_days: 55, version: 1,
  } as unknown as PublicCrop;

  const SOWN: Crop = {
    id: 301, name: 'Testkultur', variety: '', crop_species: null,
    cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing',
    growth_duration_pre_cultivation_days: null, growth_duration_direct_sowing_days: 30,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    supplierListMock.mockResolvedValue({ data: { results: [] } });
    serve(RUCOLA);
  });

  const renderSown = () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={SOWN} crops={[SOWN]} formKind="crop" onSave={onSave} onCancel={() => {}} />);
    return onSave;
  };

  const duration = () => screen.getByLabelText('form.growthDurationDays');

  it('fills the visible direct-sowing field, and an own name brings the own value back', async () => {
    const onSave = renderSown();

    await pickName('Rucola');
    await waitFor(() => expect(duration()).toHaveValue(55));
    fireEvent.change(getNameInput(), { target: { value: 'Testkultur neu' } });

    expect(duration()).toHaveValue(30);
    expect(await save(onSave)).toMatchObject({
      growth_duration_pre_cultivation_days: null, growth_duration_direct_sowing_days: 30,
    });
  });

  it('stores only the duration of the shown type', async () => {
    const onSave = renderSown();

    await pickName('Rucola');
    await waitFor(() => expect(duration()).toHaveValue(55));

    expect(await save(onSave)).toMatchObject({
      growth_duration_pre_cultivation_days: null, growth_duration_direct_sowing_days: 55,
    });
  });

  it('does not add the entry’s types to a new crop that links it', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    await pickName('Rucola');
    await screen.findByText('form.publicCropLinkedHint');
    expect(duration()).toHaveValue(55);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /form\.cultivationType/ }));
    fireEvent.click(await screen.findByRole('option', { name: /directSowing|direct_sowing/i }));
    const options = screen.getAllByRole('option');
    fireEvent.click(options.find((option) => option.getAttribute('data-value') === 'pre_cultivation') as HTMLElement);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

    await waitFor(() => expect(duration()).toHaveValue(55));
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      cultivation_types: ['direct_sowing'], link_public_crop: 50,
      growth_duration_pre_cultivation_days: null, growth_duration_direct_sowing_days: 55,
    });
  });
});

describe('CropForm suggests library varieties for a prefilled crop name (#3520)', () => {
  // The crop is stored under a regional name the library entries do not use.
  const OWN_VARIETY: Crop = { id: 401, name: 'Paradeiser', variety: 'Eigene', crop_species: 7 };
  const DIALOGS: [string, { crop?: Crop; initialDraft?: Partial<Crop> }][] = [
    ['the Add-variety dialog', { initialDraft: { name: 'Paradeiser', variety: '', crop_species: 7 } }],
    ['the edit dialog of a variety', { crop: OWN_VARIETY }],
  ];
  const getVarietyInput = () => screen.getByRole('combobox', { name: /form\.variety/ });
  const speciesCalls = () => publicCropListMock.mock.calls.filter(([params]) => 'crop_species' in params);

  beforeEach(() => {
    vi.clearAllMocks();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    supplierListMock.mockResolvedValue({ data: { results: [] } });
    serve(MONEYMAKER);
  });

  it.each(DIALOGS)('suggests them in %s without touching the crop name', async (_label, props) => {
    render(<CropForm {...props} formKind="variety" onSave={vi.fn()} onCancel={() => {}} />);

    fireEvent.focus(getVarietyInput());
    fireEvent.change(getVarietyInput(), { target: { value: 'Money' } });

    expect(await screen.findByRole('option', { name: 'Moneymaker' })).toBeInTheDocument();
    expect(getNameInput()).toHaveValue('Paradeiser');
    expect(publicCropListMock).toHaveBeenCalledTimes(1);
  });

  it.each(DIALOGS)('opens %s without request, list, hint or unsaved change', async (_label, props) => {
    const onCancel = vi.fn();
    render(<CropForm {...props} formKind="variety" onSave={vi.fn()} onCancel={onCancel} />);

    expect(publicCropListMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.queryByText('form.publicCropApplyHint')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('does not ask about unsaved changes after only visiting the variety field', async () => {
    const onCancel = vi.fn();
    render(<CropForm {...DIALOGS[0][1]} formKind="variety" onSave={vi.fn()} onCancel={onCancel} />);

    fireEvent.focus(getVarietyInput());
    await waitFor(() => expect(speciesCalls()).toHaveLength(1));
    fireEvent.blur(getVarietyInput());
    fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('does not request them again when the name is typed afterwards', async () => {
    render(<CropForm {...DIALOGS[0][1]} formKind="variety" onSave={vi.fn()} onCancel={() => {}} />);
    fireEvent.focus(getVarietyInput());
    await waitFor(() => expect(speciesCalls()).toHaveLength(1));

    fireEvent.change(getNameInput(), { target: { value: 'Tomate' } });
    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith({ q: 'Tomate' }, expect.any(AbortSignal)));
    await screen.findByText('form.publicCropApplyHint');
    fireEvent.change(getVarietyInput(), { target: { value: 'Money' } });

    expect(await screen.findByRole('option', { name: 'Moneymaker' })).toBeInTheDocument();
    expect(speciesCalls()).toHaveLength(1);
  });

  it('asks the library nothing for a crop without a crop species', async () => {
    render(
      <CropForm initialDraft={{ name: 'Paradeiser', variety: '' }} formKind="variety" onSave={vi.fn()} onCancel={() => {}} />,
    );

    fireEvent.focus(getVarietyInput());
    fireEvent.change(getVarietyInput(), { target: { value: 'Money' } });
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(publicCropListMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });
});
