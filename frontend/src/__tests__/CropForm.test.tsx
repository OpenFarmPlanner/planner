import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTheme } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cropSpeciesAPI, plantFamilyAPI } from '../api/api';
import { CropForm } from '../crops/CropForm';
import type { Crop, PublicCrop } from '../api/types';
import type { PublicCropSpeciesOption } from '../crops/publicCropNameSuggestions';

vi.mock('../i18n', async () => {
  const { default: auth } = await import('../i18n/locales/de/auth.json');
  const { default: crops } = await import('../i18n/locales/de/crops.json');
  const { default: common } = await import('../i18n/locales/de/common.json');
  const { default: suppliers } = await import('../i18n/locales/de/suppliers.json');
  const translations: Record<string, string> = {
    'auth:error.messages.invalid': auth.error.messages.invalid,
    'form.cropNameConflict': crops.form.cropNameConflict,
    'crops:form.cropNameConflict': crops.form.cropNameConflict,
    'suppliers:duplicateName': suppliers.duplicateName,
    'common:errors.generic': 'Please try again.',
    'common:errors.unresolvedSave': "Saving failed. This shouldn't have happened – we've been notified automatically.",
    'common:validation.minValue': common.validation.minValue,
    'common:validation.maxDecimalPlaces': common.validation.maxDecimalPlaces,
    'common:validation.numberTooLarge': common.validation.numberTooLarge,
    'crops:annualHarvest.window': crops.annualHarvest.window,
    'crops:form.expectedYield': crops.form.expectedYield,
    'crops:form.thousandKernelWeightLabel': crops.form.thousandKernelWeightLabel,
    'crops:form.seedRateDirectValue': crops.form.seedRateDirectValue,
    'crops:form.seedRateDirectUnit': crops.form.seedRateDirectUnit,
    'crops:form.seedRatePreCultivationValue': crops.form.seedRatePreCultivationValue,
    'crops:form.seedRatePreCultivationUnit': crops.form.seedRatePreCultivationUnit,
    'crops:form.seedRateUnitRequired': crops.form.seedRateUnitRequired,
    'crops:form.seedRateValueRequired': crops.form.seedRateValueRequired,
    'crops:form.seedRateUnitUnsupported': crops.form.seedRateUnitUnsupported,
    'crops:form.seedRateValueWholeNumberRequired': crops.form.seedRateValueWholeNumberRequired,
    'crops:form.seedRateValueBelowMinimum': crops.form.seedRateValueBelowMinimum,
    'crops:form.cropSpeciesRetired': crops.form.cropSpeciesRetired,
    'crops:history.fieldLabels.cropSpecies': crops.history.fieldLabels.cropSpecies,
  };
  return {
    useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) => {
        const template = translations[key] ?? key;
        if (!options) return template;
        return Object.entries(options).reduce(
          (result, [name, value]) => result.replaceAll(`{{${name}}}`, String(value)),
          template,
        );
      },
    }),
  };
});

const { cropDuplicateCheckMock, seedRateConstraintsMock, publicCropListMock, supplierCreateMock, supplierListMock } = vi.hoisted(() => ({
  cropDuplicateCheckMock: vi.fn().mockResolvedValue({ data: { exists: false } }),
  seedRateConstraintsMock: vi.fn().mockResolvedValue({
    data: {
      units: {
        g_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
        g_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
        seeds_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
        seeds_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
        seeds_per_plant: { value_type: 'integer', step: 1, minimum: 1 },
      },
    },
  }),
  publicCropListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
  supplierCreateMock: vi.fn(),
  supplierListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
}));

const { companionListMock } = vi.hoisted(() => ({
  companionListMock: vi.fn().mockResolvedValue({ data: [] }),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: {
      ...actual.cropAPI,
      duplicateCheck: cropDuplicateCheckMock,
      seedRateConstraints: seedRateConstraintsMock,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: publicCropListMock,
    },
    supplierAPI: {
      list: supplierListMock,
      listAll: async () => (await supplierListMock()).data,
      create: supplierCreateMock,
    },
    cropCompanionAPI: { listForCrop: companionListMock, list: companionListMock },
  };
});

vi.mock('../crops/sections/BasicInfoSection', () => ({
  BasicInfoSection: ({
    formData,
    errors,
    identityHint,
    onChange,
    showVarietyField = true,
    showFirstVarietyField = false,
    firstVarietyName = '',
    onFirstVarietyNameChange,
    nameOptions = [],
    onNameSearchChange,
    onNameOptionSelect,
    varietyOptions = [],
    onVarietyCommit,
    firstVarietyOptions = [],
    onFirstVarietyCommit,
    identityRowControl,
    existingCropHint,
    botanicalNameFallbackHint,
  }: {
    formData: Partial<Crop>;
    errors: Record<string, string>;
    identityHint?: ReactNode;
    onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
    showVarietyField?: boolean;
    showFirstVarietyField?: boolean;
    firstVarietyName?: string;
    onFirstVarietyNameChange?: (value: string) => void;
    nameOptions?: PublicCropSpeciesOption[];
    onNameSearchChange?: (value: string) => void;
    onNameOptionSelect?: (option: PublicCropSpeciesOption | null) => void;
    varietyOptions?: string[];
    onVarietyCommit?: (variety: string, reason?: 'selectOption') => void;
    firstVarietyOptions?: string[];
    onFirstVarietyCommit?: (variety: string, reason?: 'selectOption') => void;
    identityRowControl?: ReactNode;
    existingCropHint?: ReactNode;
    botanicalNameFallbackHint?: string;
  }) => (
    <div>
      <span data-testid="botanical-fallback-hint">{botanicalNameFallbackHint ?? ''}</span>
      <input
        aria-label="name-input"
        aria-invalid={Boolean(errors.name)}
        value={formData.name ?? ''}
        onChange={(event) => {
          onNameSearchChange?.(event.target.value);
          onChange('name', event.target.value);
          onNameOptionSelect?.(null);
        }}
      />
      {nameOptions[0] ? (
        <button
          type="button"
          onClick={() => {
            onChange('name', nameOptions[0].name);
            onNameOptionSelect?.(nameOptions[0]);
          }}
        >
          select-name-option
        </button>
      ) : null}
      {errors.name ? <span>{errors.name}</span> : null}
      {showVarietyField ? (
        <input
          aria-label="variety-input"
          aria-invalid={Boolean(errors.variety)}
          value={formData.variety ?? ''}
          onChange={(event) => onChange('variety', event.target.value)}
        />
      ) : null}
      {showVarietyField && varietyOptions[0] ? (
        <button type="button" onClick={() => onVarietyCommit?.(varietyOptions[0], 'selectOption')}>
          select-variety-option
        </button>
      ) : null}
      {errors.variety ? <span>{errors.variety}</span> : null}
      {showFirstVarietyField ? (
        <input
          aria-label="first-variety-input"
          value={firstVarietyName}
          onChange={(event) => onFirstVarietyNameChange?.(event.target.value)}
        />
      ) : null}
      {showFirstVarietyField && firstVarietyOptions[0] ? (
        <button type="button" onClick={() => onFirstVarietyCommit?.(firstVarietyOptions[0], 'selectOption')}>
          select-first-variety-option
        </button>
      ) : null}
      {identityRowControl}
      {showFirstVarietyField ? existingCropHint : null}
      {identityHint}
    </div>
  ),
}));

vi.mock('../crops/sections/SpacingSection', () => ({
  SpacingSection: ({ formData, onChange }: { formData: Partial<Crop>; onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void }) => (
    <input
      aria-label="row-spacing-input"
      value={formData.row_spacing_cm ?? ''}
      onChange={(event) => onChange('row_spacing_cm', Number(event.target.value))}
    />
  ),
}));

vi.mock('../crops/sections/GerminationSection', () => ({ GerminationSection: () => null }));
vi.mock('../crops/sections/HarvestSection', () => ({ HarvestSection: () => null }));
vi.mock('../crops/sections/SeedingSection', () => ({
  SeedingSection: ({
    formData,
    errors,
    onChange,
  }: {
    formData: Partial<Crop>;
    errors: Record<string, string>;
    onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  }) => (
    <div>
      <input
        aria-label="thousand-kernel-input"
        aria-invalid={errors.thousand_kernel_weight_g ? 'true' : undefined}
        value={formData.thousand_kernel_weight_g ?? ''}
        onChange={(event) => onChange('thousand_kernel_weight_g', event.target.value === '' ? undefined : Number(event.target.value.replace(',', '.')))}
      />
      {errors.thousand_kernel_weight_g ? (
        <span data-testid="error-thousand_kernel_weight_g">{errors.thousand_kernel_weight_g}</span>
      ) : null}
      <input
        aria-label="seed-rate-pre-cultivation-value-input"
        value={formData.seed_rate_pre_cultivation_value ?? ''}
        onChange={(event) => onChange(
          'seed_rate_pre_cultivation_value',
          event.target.value === '' ? null : Number(event.target.value),
        )}
      />
      {errors.seed_rate_pre_cultivation_value ? (
        <span data-testid="error-seed_rate_pre_cultivation_value">{errors.seed_rate_pre_cultivation_value}</span>
      ) : null}
      <input
        aria-label="seed-rate-pre-cultivation-unit-input"
        value={formData.seed_rate_pre_cultivation_unit ?? ''}
        onChange={(event) => onChange(
          'seed_rate_pre_cultivation_unit',
          (event.target.value || null) as Crop['seed_rate_pre_cultivation_unit'],
        )}
      />
      {errors.seed_rate_pre_cultivation_unit ? (
        <span data-testid="error-seed_rate_pre_cultivation_unit">{errors.seed_rate_pre_cultivation_unit}</span>
      ) : null}
      <input
        aria-label="seed-rate-direct-value-input"
        value={formData.seed_rate_direct_value ?? ''}
        onChange={(event) => onChange(
          'seed_rate_direct_value',
          event.target.value === '' ? null : Number(event.target.value),
        )}
      />
      {errors.seed_rate_direct_value ? (
        <span data-testid="error-seed_rate_direct_value">{errors.seed_rate_direct_value}</span>
      ) : null}
      <input
        aria-label="seed-rate-direct-unit-input"
        value={formData.seed_rate_direct_unit ?? ''}
        onChange={(event) => onChange(
          'seed_rate_direct_unit',
          (event.target.value || null) as Crop['seed_rate_direct_unit'],
        )}
      />
      {errors.seed_rate_direct_unit ? (
        <span data-testid="error-seed_rate_direct_unit">{errors.seed_rate_direct_unit}</span>
      ) : null}
    </div>
  ),
}));
vi.mock('../crops/sections/ColorSection', () => ({ ColorSection: () => null }));
vi.mock('../crops/sections/NotesSection', () => ({ NotesSection: () => null }));

const CROP_A: Crop = {
  id: 1,
  name: 'Karotte',
  variety: 'Nantaise',
  supplier: { id: 10, name: 'Bingenheimer' },
};

const CROP_B: Crop = {
  id: 2,
  name: 'Salat',
  variety: 'Batavia',
  supplier: { id: 11, name: 'Dreschflegel' },
};

const dispatchSaveShortcut = (options: { metaKey?: boolean; repeat?: boolean } = {}): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ctrlKey: !options.metaKey,
    key: 's',
    metaKey: Boolean(options.metaKey),
    repeat: Boolean(options.repeat),
  });
  fireEvent(window, event);
  return event;
};

describe('CropForm', () => {
  beforeEach(() => {
    cropDuplicateCheckMock.mockReset();
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    seedRateConstraintsMock.mockReset();
    seedRateConstraintsMock.mockResolvedValue({
      data: {
        units: {
          g_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
          g_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_m2: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_lfm: { value_type: 'number', step: 0.001, minimum: 0.001 },
          seeds_per_plant: { value_type: 'integer', step: 1, minimum: 1 },
        },
      },
    });
    publicCropListMock.mockReset();
    publicCropListMock.mockResolvedValue({ data: { results: [] } });
    supplierCreateMock.mockReset();
    supplierCreateMock.mockResolvedValue({
      data: { id: 42, name: 'Reinsaat', homepage_url: 'https://reinsaat.at', allowed_domains: [] },
    });
    supplierListMock.mockReset();
    supplierListMock.mockResolvedValue({ data: { results: [] } });
  });

  it('seeds the Name field from the current species name, not a stale crop.name', async () => {
    render(
      <CropForm
        crop={{ ...CROP_A, name: 'Ackerbohne', crop_species: 5, crop_display_name: '2' }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByLabelText('name-input')).toHaveValue('2');
  });

  it('uses the shared stored-name fallback when the resolved display name is empty', () => {
    render(<CropForm crop={{ ...CROP_A, name: 'Ackerbohne', crop_display_name: '' }} onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByLabelText('name-input')).toHaveValue('Ackerbohne');
  });

  it('saves the untouched canonical name, not the displayed translation, when the Name field was not edited', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm
        crop={{ ...CROP_A, name: 'Kürbis', crop_species: 5, crop_display_name: 'Pumpkin' }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByLabelText('name-input')).toHaveValue('Pumpkin');
    // Touch an unrelated field so the form is dirty and actually submits,
    // without going through the name/variety duplicate-check debounce.
    fireEvent.change(screen.getByLabelText('thousand-kernel-input'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Kürbis' }), undefined);
  });

  const PINNED_CROP = {
    ...CROP_A,
    growth_duration_days: 80,
    harvest_duration_days: 20,
    source_public_crop: 9,
    library_pinned_fields: ['growth_duration_days'],
    library_pinnable_fields: ['growth_duration_days', 'harvest_duration_days'],
    library_pinned_values: { growth_duration_days: 60 },
  };

  it('shows a pin only at pinned fields, without a helper line', () => {
    render(<CropForm crop={PINNED_CROP} onSave={vi.fn()} onCancel={() => {}} />);

    const pins = screen.getAllByTestId('crop-form-library-pin');
    expect(pins).toHaveLength(1);
    expect(pins[0]).toHaveAccessibleName('library.pin.ariaLabel');
    expect(screen.queryByText(/library\.pin\.helper/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'library.pin.pin' })).not.toBeInTheDocument();
  });

  it('opens a popover on the pin and releases the pin only via "Fixierung lösen", applied on save', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={PINNED_CROP} onSave={onSave} onCancel={() => {}} />);

    fireEvent.click(screen.getByTestId('crop-form-library-pin'));
    const popover = await screen.findByTestId('crop-form-library-pin-popover');
    expect(popover).toHaveTextContent('library.pin.popoverTitle');
    // Opening the popover changes nothing yet.
    expect(screen.getByTestId('crop-form-library-pin')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'library.pin.unpin' }));
    await waitFor(() => expect(screen.queryByTestId('crop-form-library-pin')).not.toBeInTheDocument());
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ library_pinned_fields: [] }),
      undefined,
    );
  });

  it('closes the pin popover with Escape and keeps the pin', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={PINNED_CROP} onSave={onSave} onCancel={() => {}} />);

    fireEvent.click(screen.getByTestId('crop-form-library-pin'));
    const popover = await screen.findByTestId('crop-form-library-pin-popover');
    fireEvent.keyDown(popover, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('crop-form-library-pin-popover')).not.toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('thousand-kernel-input'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ library_pinned_fields: ['growth_duration_days'] }),
      undefined,
    );
  });

  it('never shows a pin on an inherited field', () => {
    render(
      <CropForm
        crop={{
          ...PINNED_CROP,
          inherited_fields: ['growth_duration_days'],
        }}
        onSave={vi.fn()}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByTestId('crop-form-library-pin')).not.toBeInTheDocument();
  });

  it('offers no pin for a crop without a library link', () => {
    render(
      <CropForm
        crop={{ ...CROP_A, growth_duration_days: 80, library_pinnable_fields: [] }}
        onSave={vi.fn()}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByTestId('crop-form-library-pin')).not.toBeInTheDocument();
  });

  it('saves an actual edit to the Name field verbatim', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm
        crop={{ ...CROP_A, name: 'Kürbis', crop_species: 5, crop_display_name: 'Pumpkin' }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Butternut' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Butternut', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Butternut' }), undefined);
  });

  it('shows the species scientific name as the Latin-name hint only while that species is linked', async () => {
    render(
      <CropForm
        crop={{
          ...CROP_A, name: 'Karotte', crop_species: 5, crop_display_name: 'Karotte',
          botanical_name: '', crop_species_scientific_name: 'Daucus carota',
        }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByTestId('botanical-fallback-hint')).toHaveTextContent('Daucus carota');

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Pastinake' } });

    await waitFor(() => expect(screen.getByTestId('botanical-fallback-hint')).toHaveTextContent(''));
    expect(screen.getByTestId('botanical-fallback-hint')).toBeEmptyDOMElement();
  });

  it('shows the Latin-name hint of a crop passed in later without remounting', async () => {
    const props = { onSave: vi.fn().mockResolvedValue(undefined), onCancel: () => {} };
    const { rerender } = render(
      <CropForm crop={{ ...CROP_A, crop_species: 5, crop_species_scientific_name: 'Daucus carota' }} {...props} />,
    );
    expect(screen.getByTestId('botanical-fallback-hint')).toHaveTextContent('Daucus carota');

    rerender(
      <CropForm
        crop={{ ...CROP_B, crop_species: 9, botanical_name: '', crop_species_scientific_name: 'Pisum sativum' }}
        {...props}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('botanical-fallback-hint')).toHaveTextContent('Pisum sativum'));
  });

  it('falls back to crop.name when there is no linked species', async () => {
    render(
      <CropForm
        crop={{ ...CROP_A, name: 'Karotte', crop_species: null, crop_display_name: undefined }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(screen.getByLabelText('name-input')).toHaveValue('Karotte');
  });

  it('renders supplier selection states based on supplier availability', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(supplierListMock).toHaveBeenCalled());
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('form.noSuppliers')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));
    expect(await screen.findByRole('heading', { name: 'form.createSuppliers' })).toBeInTheDocument();
  });

  it('hides the empty state and create-supplier button while suppliers are still loading (#2186)', async () => {
    let resolveSuppliers: (value: { data: { results: { id: number; name: string }[] } }) => void = () => {};
    supplierListMock.mockReturnValueOnce(new Promise((resolve) => { resolveSuppliers = resolve; }));

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByText('form.noSuppliers')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.createSuppliers' })).not.toBeInTheDocument();

    resolveSuppliers({ data: { results: [{ id: 1, name: 'Samenhof' }] } });

    await waitFor(() => expect(screen.getByRole('combobox')).toBeEnabled());
    expect(screen.queryByText('form.noSuppliers')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.createSuppliers' })).not.toBeInTheDocument();
  });

  it('exits supplier loading state when loading suppliers fails (#2186)', async () => {
    let rejectSuppliers: (reason?: unknown) => void = () => {};
    supplierListMock.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectSuppliers = reject; }));

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(screen.queryByText('form.noSuppliers')).not.toBeInTheDocument();

    rejectSuppliers(new Error('network error'));

    expect(await screen.findByText('form.noSuppliers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument();
  });

  it('opens supplier creation without navigation and preserves the supplier editor on cancel', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));

    expect(await screen.findByRole('heading', { name: 'form.createSuppliers' })).toBeInTheDocument();
    expect(screen.queryByLabelText('name-input')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Reinsaat' } });
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'form.createSuppliers' })).not.toBeInTheDocument();
    });

    expect(supplierCreateMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('name-input')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('creates a supplier inline, selects it, and marks the supplier draft dirty', async () => {
    supplierListMock
      .mockResolvedValueOnce({ data: { results: [] } })
      .mockResolvedValueOnce({
        data: { results: [{ id: 42, name: 'Reinsaat', homepage_url: 'https://reinsaat.at', allowed_domains: [] }] },
      });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));
    fireEvent.change(await screen.findByLabelText('name'), { target: { value: 'Reinsaat' } });
    fireEvent.change(screen.getByLabelText('homepage'), { target: { value: 'reinsaat.at' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));

    await waitFor(() => expect(supplierCreateMock).toHaveBeenCalledTimes(1));
    expect(supplierCreateMock).toHaveBeenCalledWith('Reinsaat', 'https://reinsaat.at', []);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'form.createSuppliers' })).not.toBeInTheDocument());

    const supplierSelect = await screen.findByRole('combobox', { name: 'form.supplier' });
    await waitFor(() => expect(supplierSelect).toHaveTextContent('Reinsaat'));
    expect(screen.queryByLabelText('name-input')).not.toBeInTheDocument();
    expect(screen.getByText('messages.unsavedChanges')).toBeInTheDocument();

    const saveButton = screen.getByRole('button', { name: 'form.save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
      name: CROP_A.name,
      supplier_data: [
        expect.objectContaining({
          supplier_id: 42,
          supplier: expect.objectContaining({ id: 42, name: 'Reinsaat' }),
          supplier_name: 'Reinsaat',
        }),
      ],
    }));
  });

  it('keeps supplier creation open with entered values after an API error', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [] } });
    supplierCreateMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 400, data: { code: 'duplicate_supplier_name', name: ['Ein Lieferant mit diesem Namen existiert bereits.'] } },
    });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));
    fireEvent.change(await screen.findByLabelText('name'), { target: { value: 'Reinsaat' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));

    expect(await screen.findByText('Ein Lieferant mit diesem Namen existiert bereits.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'form.createSuppliers' })).toBeInTheDocument();
    expect(screen.getByLabelText('name')).toHaveValue('Reinsaat');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('prevents duplicate supplier creation from double submit clicks', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [] } });
    let resolveCreate: (value: { data: { id: number; name: string; homepage_url: string; allowed_domains: string[] } }) => void = () => {};
    supplierCreateMock.mockReturnValueOnce(new Promise((resolve) => {
      resolveCreate = resolve;
    }));

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));
    fireEvent.change(await screen.findByLabelText('name'), { target: { value: 'Reinsaat' } });
    const submitButton = screen.getByRole('button', { name: 'form.createSuppliers' });
    fireEvent.click(submitButton);
    fireEvent.click(submitButton);

    expect(supplierCreateMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate({ data: { id: 42, name: 'Reinsaat', homepage_url: '', allowed_domains: [] } });
    });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'form.createSuppliers' })).not.toBeInTheDocument());
  });

  it('closes only the supplier dialog on Escape', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'form.createSuppliers' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'form.createSuppliers' }));
    expect(await screen.findByRole('heading', { name: 'form.createSuppliers' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'form.createSuppliers' })).not.toBeInTheDocument());
    // CROP_A has a variety, so this is a variety-level edit (formKind
    // defaults to 'variety' for backward compatibility with callers that
    // don't pass it, which is correct here).
    expect(screen.getByRole('heading', { name: 'form.editVarietyTitle' })).toBeInTheDocument();
  });

  it('shows only real suppliers in the supplier dropdown when supplier options are available', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 99, name: 'New Supplier' }] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox')).toBeInTheDocument());
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: 'New Supplier' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'form.supplierPlaceholder' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'form.newSupplierOption' })).not.toBeInTheDocument();
  });

  it('falls back to empty supplier selection when saved supplier is not in options', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 99, name: 'Different Supplier' }] } });

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [{ supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [] }],
        }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox')).toBeInTheDocument());
    expect(screen.getByRole('combobox')).toHaveTextContent('form.supplierPlaceholder');
  });

  it('saves the newly selected supplier in supplier data rows', async () => {
    supplierListMock.mockResolvedValueOnce({
      data: {
        results: [
          { id: 10, name: 'Lieferant2' },
          { id: 11, name: 'Reinsaat' },
        ],
      },
    });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [
            {
              id: 77,
              supplier: { id: 10, name: 'Lieferant2' },
              supplier_id: 10,
              supplier_name: 'Lieferant2',
              packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
            },
          ],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    const supplierSelect = await screen.findByRole('combobox', { name: 'form.supplier' });
    await waitFor(() => expect(supplierSelect).toHaveTextContent('Lieferant2'));
    fireEvent.mouseDown(supplierSelect);
    fireEvent.click(screen.getByRole('option', { name: 'Reinsaat' }));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      supplier_data: [
        expect.objectContaining({
          id: 77,
          supplier: { id: 11, name: 'Reinsaat' },
          supplier_id: 11,
          supplier_name: 'Reinsaat',
        }),
      ],
    }), undefined);
  });

  it('loads all existing supplier rows when editing a crop', async () => {
    supplierListMock.mockResolvedValueOnce({
      data: {
        results: [
          { id: 10, name: 'Bingenheimer' },
          { id: 11, name: 'Dreschflegel' },
        ],
      },
    });

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [
            { supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [{ size_value: 25, size_unit: 'g' }] },
            { supplier_id: 11, supplier_name: 'Dreschflegel', packaging_sizes: [{ size_value: 50, size_unit: 'g' }] },
          ],
        }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Bingenheimer')).toBeInTheDocument();
      expect(screen.getByText('Dreschflegel')).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue('25')).toBeInTheDocument();
    expect(screen.getByDisplayValue('50')).toBeInTheDocument();
  });

  it('omits supplier fields from the general crop editor', () => {
    render(<CropForm crop={CROP_A} onSave={vi.fn().mockResolvedValue(undefined)} onCancel={() => {}} />);

    expect(screen.getByText('form.generalInfoSectionTitle')).toBeInTheDocument();
    expect(screen.queryByText('form.supplierDataSectionTitle')).not.toBeInTheDocument();
  });

  it('shows each supplier entry under a header with the supplier and its package count, the first one expanded', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }, { id: 11, name: 'Dreschflegel' }] } });

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [
            { id: 1, supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [{ size_value: 25, size_unit: 'g' }] },
            { id: 2, supplier_id: 11, supplier_name: 'Dreschflegel', packaging_sizes: [] },
          ],
        }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    const [first, second] = await screen.findAllByTestId('crop-supplier-data-row');
    const firstHeader = within(first).getByRole('heading', { level: 3 });
    await waitFor(() => expect(firstHeader).toHaveTextContent('Bingenheimer'));
    expect(firstHeader).toHaveTextContent('form.packageCount');
    expect(within(firstHeader).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(within(within(second).getByRole('heading', { level: 3 })).getByRole('button')).toHaveAttribute('aria-expanded', 'false');
    // Supplier data is removed per entry from its header, packages one by one in their rows.
    expect(within(first).getByRole('button', { name: 'form.removeSupplierDataNamed' })).toBeInTheDocument();
    expect(within(first).getAllByRole('button', { name: 'form.removeSeedPackageAriaLabel' })).toHaveLength(1);
  });

  it('keeps the draft values of a collapsed entry and saves them', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ id: 5, supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [] }] }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    const article = await screen.findByLabelText('form.supplierProductNameLabel');
    fireEvent.change(article, { target: { value: 'Draft article' } });
    const toggle = within(screen.getByRole('heading', { level: 3 })).getByRole('button');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(article).not.toBeVisible());
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('form.supplierProductNameLabel')).toHaveValue('Draft article');

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      supplier_data: [expect.objectContaining({ id: 5, supplier_product_name: 'Draft article' })],
    }), undefined));
  });

  it('adds and removes package rows, moving focus to the new amount and back to the add action', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [{
            id: 5, supplier_id: 10, supplier_name: 'Bingenheimer', package_currency: 'CHF',
            packaging_sizes: [{ size_value: 25, size_unit: 'g', price: 0 }],
          }],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    // The offer currency stays visible beside the packages and on every price.
    const currency = await screen.findByRole('combobox', { name: 'form.offerCurrency' });
    expect((currency as HTMLInputElement).value).toMatch(/^CHF/);
    const firstPrice = screen.getByRole('textbox', { name: 'form.offerPackagePrice' });
    expect(firstPrice.closest('.MuiInputBase-root')).toHaveTextContent('CHF');

    fireEvent.click(screen.getByRole('button', { name: 'form.addSeedPackage' }));
    const amounts = screen.getAllByRole('textbox', { name: 'form.seedAmountLabel' });
    expect(amounts).toHaveLength(2);
    await waitFor(() => expect(amounts[1]).toHaveFocus());
    fireEvent.change(amounts[1], { target: { value: '100' } });

    fireEvent.click(screen.getAllByRole('button', { name: 'form.removeSeedPackageAriaLabel' })[0]);
    expect(screen.getAllByRole('textbox', { name: 'form.seedAmountLabel' })).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.addSeedPackage' })).toHaveFocus());

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      supplier_data: [expect.objectContaining({
        package_currency: 'CHF', packaging_sizes: [expect.objectContaining({ size_value: 100, size_unit: 'g' })],
      })],
    }), undefined));
  });

  it('opens a collapsed entry whose prices lack a currency when saving', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }, { id: 11, name: 'Dreschflegel' }] } });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData" hasExternalChanges
        crop={{
          ...CROP_A,
          supplier_data: [
            { id: 1, supplier_id: 10, supplier_name: 'Bingenheimer', package_currency: 'EUR', packaging_sizes: [] },
            { id: 2, supplier_id: 11, supplier_name: 'Dreschflegel', packaging_sizes: [{ size_value: 5, size_unit: 'g', price: 2 }] },
          ],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    const [, second] = await screen.findAllByTestId('crop-supplier-data-row');
    const secondToggle = within(within(second).getByRole('heading', { level: 3 })).getByRole('button');
    expect(secondToggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(within(second).getByRole('heading', { level: 3 })).toHaveTextContent('Dreschflegel'));

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect((await screen.findAllByText('form.offerCurrencyRequired')).length).toBeGreaterThan(0);
    expect(secondToggle).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(within(second).getByRole('combobox', { name: 'form.offerCurrency' })).toHaveFocus());
    expect(onSave).not.toHaveBeenCalled();
  });

  it('opens a collapsed entry without a supplier when saving', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData" hasExternalChanges
        crop={{
          ...CROP_A,
          supplier_data: [
            { supplier_name_input: 'Typed supplier', packaging_sizes: [] },
            { supplier_product_name: 'Article without supplier', packaging_sizes: [] },
          ],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    const [, second] = await screen.findAllByTestId('crop-supplier-data-row');
    const secondToggle = within(within(second).getByRole('heading', { level: 3 })).getByRole('button');
    expect(secondToggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(supplierListMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(await screen.findByText('form.supplierDataMissingSupplier')).toBeInTheDocument();
    expect(secondToggle).toHaveAttribute('aria-expanded', 'true');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('adds another supplier entry expanded, collapses the others and discards it again', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });

    render(
      <CropForm section="supplierData" defaultOfferCurrency="EUR"
        crop={{ ...CROP_A, supplier_data: [{ id: 1, supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    await screen.findByLabelText('form.supplierProductNameLabel');
    fireEvent.click(screen.getByRole('button', { name: 'form.addAnotherSupplier' }));
    const [first, added] = screen.getAllByTestId('crop-supplier-data-row');
    expect(within(within(first).getByRole('heading', { level: 3 })).getByRole('button')).toHaveAttribute('aria-expanded', 'false');
    expect(within(added).getByRole('heading', { level: 3 })).toHaveTextContent('form.supplierEntryUnselected');
    await waitFor(() => expect(within(added).getByRole('combobox', { name: 'form.supplier' })).toHaveFocus());

    fireEvent.click(within(added).getByRole('button', { name: 'form.discardSupplierEntryNamed' }));
    expect(screen.getAllByTestId('crop-supplier-data-row')).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.addAnotherSupplier' })).toHaveFocus());
  });

  it('shows only a compact hint instead of supplier fields while no supplier is selected', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    expect(await screen.findByTestId('crop-supplier-data-hint')).toHaveTextContent('form.supplierDataSelectSupplierHint');
    expect(screen.queryByLabelText('form.supplierProductNameLabel')).not.toBeInTheDocument();
    expect(screen.queryByText('form.packageSizesGroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.addSeedPackage' })).not.toBeInTheDocument();
    // The requested new draft has nothing to remove; Cancel leaves it.
    expect(screen.queryByRole('button', { name: 'form.removeSupplierDataNamed' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.discardSupplierEntryNamed' })).not.toBeInTheDocument();
  });

  it('reveals the supplier fields once a supplier is selected', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    const supplierSelect = await screen.findByRole('combobox', { name: 'form.supplier' });
    fireEvent.mouseDown(supplierSelect);
    fireEvent.click(screen.getByRole('option', { name: 'Bingenheimer' }));

    expect(await screen.findByLabelText('form.supplierProductNameLabel')).toBeInTheDocument();
    expect(screen.getByText('form.packageSizesGroup')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'form.addSeedPackage' })).toBeInTheDocument();
    expect(screen.queryByTestId('crop-supplier-data-hint')).not.toBeInTheDocument();
  });

  it('lays out the supplier section vertically without reserving extra height', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ supplier_id: 10, supplier_name: 'Bingenheimer', packaging_sizes: [] }] }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />,
    );

    const section = await screen.findByTestId('crop-supplier-data-section');
    expect(section).toHaveStyle({
      display: 'flex',
      flexDirection: 'column',
      gap: '12px',
    });
    expect(section).not.toHaveStyle({ height: '100%' });
  });

  it('shows duplicate crop validation and blocks saving on submit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    cropDuplicateCheckMock.mockResolvedValueOnce({ data: { exists: true } });

    render(<CropForm onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Karotte', variety: 'Nantaise', exclude_id: undefined },
      expect.any(AbortSignal),
    ));
    expect(await screen.findByText('form.duplicateNameVariety')).toBeInTheDocument();
    const createButton = screen.getByRole('button', { name: 'form.create' });
    expect(createButton).toBeEnabled();

    fireEvent.click(createButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText('variety-input')).toHaveFocus());
  });

  it('keeps create enabled while a crop name already exists and focuses the name field on submit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    cropDuplicateCheckMock.mockResolvedValueOnce({ data: { exists: false, name_exists: true } });

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Bohne' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Bohne', variety: '', exclude_id: undefined },
      expect.any(AbortSignal),
    ));
    expect(await screen.findByText(/Diese Kultur existiert bereits in diesem Projekt/)).toBeInTheDocument();
    const createButton = screen.getByRole('button', { name: 'form.create' });
    expect(createButton).toBeEnabled();

    fireEvent.click(createButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText('name-input')).toHaveFocus());
  });

  it('allows saving an existing crop name when a first variety is entered', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    cropDuplicateCheckMock.mockResolvedValueOnce({ data: { exists: false, name_exists: true } });

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Bohne' } });
    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: 'Faraday' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Bohne', variety: '', exclude_id: undefined },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.create' })).not.toBeDisabled());
    expect(screen.queryByText(/Diese Kultur existiert bereits in diesem Projekt/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it('keeps free-text crop names private without requiring a public match', async () => {
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    publicCropListMock.mockResolvedValue({ data: { results: [] } });

    render(
      <CropForm
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });

    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { q: 'Karotte' },
      expect.any(AbortSignal),
    ));
    expect(screen.queryByText('form.publicCropSourceHint')).not.toBeInTheDocument();
  });

  it('offers no variety suggestions until the name matches an existing public crop species', async () => {
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 42,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: 'Moneymaker',
        crop_species: 7,
        version: 3,
      } as PublicCrop] },
    });

    render(
      <CropForm
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    await screen.findByRole('button', { name: 'select-name-option' });
    // Typed text ("Tomaten") does not exactly match the suggested species
    // ("Tomate") yet, so the variety field must stay free text.
    expect(screen.queryByRole('button', { name: 'select-variety-option' })).not.toBeInTheDocument();
    expect(publicCropListMock).not.toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    );
  });

  it('shows no library source hint when editing an already linked Kultur or Sorte', () => {
    const linked = { ...CROP_A, source_public_crop: 9, source_public_version: 2, origin_type: 'imported' as const };
    const { unmount } = render(<CropForm formKind="crop" crop={{ ...linked, variety: '' }} onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.queryByTestId('crop-library-source-hint')).not.toBeInTheDocument();
    unmount();

    render(<CropForm formKind="variety" crop={linked} onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.queryByTestId('crop-library-source-hint')).not.toBeInTheDocument();
  });

  it('shows the Kultur source hint after an entry is picked while editing a Kultur', async () => {
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 41,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: '',
        crop_species: 7,
        version: 3,
      } as PublicCrop] },
    });

    render(<CropForm formKind="crop" crop={{ ...CROP_A, name: 'Tomate', variety: '' }} onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.queryByTestId('crop-library-source-hint')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    fireEvent.click(await screen.findByRole('button', { name: 'select-name-option' }));

    const hint = await screen.findByTestId('crop-library-source-hint');
    expect(hint).toHaveTextContent('form.publicCropSourceHint');
    expect(hint).not.toHaveTextContent('form.publicCropSourceHintVariety');
  });

  it('copies public crop base values when a suggestion is selected', async () => {
    cropDuplicateCheckMock.mockResolvedValue({ data: { exists: false } });
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 42,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: 'Moneymaker',
        crop_species: 7,
        crop_family: 'Nachtschattengewächse',
        growth_duration_days: 90,
        row_spacing_m: 0.5,
        version: 3,
      } as PublicCrop] },
    });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    await screen.findByRole('button', { name: 'select-name-option' });
    fireEvent.click(screen.getByRole('button', { name: 'select-name-option' }));
    await screen.findByRole('button', { name: 'select-variety-option' });
    fireEvent.click(screen.getByRole('button', { name: 'select-variety-option' }));
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Tomate', variety: 'Moneymaker', exclude_id: undefined },
      expect.any(AbortSignal),
    ));
    const saveButton = screen.getByRole('button', { name: 'form.create' });
    await waitFor(() => expect(saveButton).not.toBeDisabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Tomate',
      variety: 'Moneymaker',
      crop_species: 7,
      source_public_crop: 42,
      source_public_version: 3,
      crop_family: 'Nachtschattengewächse',
      growth_duration_days: 90,
      row_spacing_cm: 50,
      origin_type: 'imported',
    }), undefined);
    // The Add-variety dialog names the variety, as a neutral info (not the green highlight).
    const hint = screen.getByTestId('crop-library-source-hint');
    expect(hint).toHaveTextContent('form.publicCropSourceHintVariety');
    // Rendered without the app theme here, so the defaults stand in for the tokens.
    const { palette } = createTheme();
    expect(hint).toHaveStyle({ backgroundColor: palette.action.hover, color: palette.text.primary });
  });

  // Regression guard for the "Add crop" dialog, where no variety field exists
  // to select from: picking a Name suggestion must itself prefill and link,
  // otherwise the public library is unreachable from that dialog entirely.
  it('links the new Kultur to the species general entry when a name suggestion is selected', async () => {
    publicCropListMock.mockImplementation((params: { q?: string; crop_species?: number }) => Promise.resolve({
      data: {
        results: params.crop_species === 7
          ? [
            {
              id: 40,
              status: 'published',
              name: 'Tomate',
              display_name: 'Tomate',
              variety: '',
              crop_species: 7,
              crop_family: 'Nachtschattengewächse',
              growth_duration_days: 80,
              row_spacing_m: 0.6,
              version: 2,
            } as PublicCrop,
            {
              id: 42,
              status: 'published',
              name: 'Tomate',
              display_name: 'Tomate',
              variety: 'Moneymaker',
              crop_species: 7,
              version: 3,
            } as PublicCrop,
          ]
          : [{
            id: 42,
            status: 'published',
            name: 'Tomate',
            display_name: 'Tomate',
            variety: 'Moneymaker',
            crop_species: 7,
            version: 3,
          } as PublicCrop],
      },
    }));
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    await screen.findByRole('button', { name: 'select-name-option' });
    fireEvent.click(screen.getByRole('button', { name: 'select-name-option' }));

    await waitFor(() => expect(screen.getByLabelText('row-spacing-input')).toHaveValue('60'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.create' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      link_public_crop: 40,
      crop_family: 'Nachtschattengewächse',
      growth_duration_days: 80,
      row_spacing_cm: 60,
    }), undefined);
    // The link is created with the crop, not copied in as an import.
    expect(onSave.mock.calls[0][0].source_public_crop).toBeFalsy();
  });

  it('links only crop_species when the matched species has no general entry', async () => {
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 42,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: 'Moneymaker',
        crop_species: 7,
        crop_family: 'Nachtschattengewächse',
        version: 3,
      } as PublicCrop] },
    });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    await screen.findByRole('button', { name: 'select-name-option' });
    fireEvent.click(screen.getByRole('button', { name: 'select-name-option' }));

    await waitFor(() => expect(publicCropListMock).toHaveBeenCalledWith(
      { crop_species: 7 },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.create' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [savedCrop] = onSave.mock.calls[0] as [Crop];
    expect(savedCrop.crop_species).toBe(7);
    expect(savedCrop.source_public_crop).toBeFalsy();
    expect(savedCrop.crop_family).toBeNull();
    expect(screen.queryByText('form.publicCropSourceHint')).not.toBeInTheDocument();
  });

  it('links the first variety to the library when its suggestion is selected', async () => {
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 42,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: 'Moneymaker',
        crop_species: 7,
        growth_duration_days: 95,
        version: 3,
      } as PublicCrop] },
    });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomate' } });
    await screen.findByRole('button', { name: 'select-first-variety-option' });
    const duplicateCheckCallsBeforeVarietySelect = cropDuplicateCheckMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'select-first-variety-option' }));
    // Picking the first-variety suggestion flips `hasFirstVarietyName`, which
    // re-triggers the debounced duplicate-name check (it factors into the
    // crop-name-conflict rule). Depending on timing, this either cancels an
    // in-flight name-only check and replaces it, or runs after it — either
    // way, wait for a check that reflects the post-selection state to land
    // before asserting the Create button is enabled. Otherwise a stale
    // "not disabled" read from the tail end of the superseded check can pass
    // a moment before the new debounce cycle disables it again.
    await waitFor(() => expect(cropDuplicateCheckMock.mock.calls.length).toBeGreaterThan(duplicateCheckCallsBeforeVarietySelect));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.create' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.anything(), {
      name: 'Moneymaker',
      draft: expect.objectContaining({
        variety: 'Moneymaker',
        source_public_crop: 42,
        source_public_version: 3,
        growth_duration_days: 95,
        origin_type: 'imported',
      }),
    });
  });

  it('offers no first-variety suggestions while the crop name is unmatched free text', async () => {
    publicCropListMock.mockResolvedValue({
      data: { results: [{
        id: 42,
        status: 'published',
        name: 'Tomate',
        display_name: 'Tomate',
        variety: 'Moneymaker',
        crop_species: 7,
        version: 3,
      } as PublicCrop] },
    });

    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Tomaten' } });
    await screen.findByRole('button', { name: 'select-name-option' });
    expect(screen.queryByRole('button', { name: 'select-first-variety-option' })).not.toBeInTheDocument();
    // The field itself stays usable as free text.
    expect(screen.getByLabelText('first-variety-input')).toBeInTheDocument();
  });

  it('offers switching to the add-variety flow when the crop name already exists privately', async () => {
    const onSwitchToAddVariety = vi.fn();

    render(
      <CropForm
        formKind="crop"
        crops={[CROP_A, { id: 9, name: 'Karotte', variety: '' } as Crop]}
        onSave={vi.fn()}
        onCancel={() => {}}
        onSwitchToAddVariety={onSwitchToAddVariety}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: ' karotte ' } });

    const hint = await screen.findByTestId('crop-existing-crop-hint');
    expect(hint).toBeInTheDocument();
    expect(hint).toHaveTextContent('form.existingCropHint');
    fireEvent.click(screen.getByRole('button', { name: 'form.existingCropAddVarietyAction' }));

    // The species-level row is the correct parent for the add-variety flow.
    expect(onSwitchToAddVariety).toHaveBeenCalledWith(expect.objectContaining({ id: 9, variety: '' }));
  });

  it('turns the existing-crop hint into confirmation once a first variety is entered', async () => {
    render(
      <CropForm
        formKind="crop"
        crops={[{ id: 9, name: 'Karotte', variety: '' } as Crop]}
        onSave={vi.fn()}
        onCancel={() => {}}
        onSwitchToAddVariety={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });

    const hint = await screen.findByTestId('crop-existing-crop-hint');
    expect(hint).toHaveTextContent('form.existingCropHint');
    expect(screen.getByRole('button', { name: 'form.existingCropAddVarietyAction' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: 'Faraday' } });

    expect(await screen.findByTestId('crop-existing-crop-hint')).toHaveTextContent('form.existingCropFirstVarietyHint');
    expect(screen.queryByRole('button', { name: 'form.existingCropAddVarietyAction' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: '' } });

    expect(await screen.findByTestId('crop-existing-crop-hint')).toHaveTextContent('form.existingCropHint');
    expect(screen.getByRole('button', { name: 'form.existingCropAddVarietyAction' })).toBeInTheDocument();
  });

  it('shows no existing-crop hint for a name the project does not use yet', async () => {
    render(
      <CropForm
        formKind="crop"
        crops={[CROP_A]}
        onSave={vi.fn()}
        onCancel={() => {}}
        onSwitchToAddVariety={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Pastinake' } });

    await waitFor(() => expect(publicCropListMock).toHaveBeenCalled());
    expect(screen.queryByTestId('crop-existing-crop-hint')).not.toBeInTheDocument();
  });

  it('saves changed form data when editing a crop', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Neue Karotte' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Neue Karotte', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      name: 'Neue Karotte',
      variety: 'Nantaise',
    }), undefined);
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('supplier_data');
    expect(onSave.mock.calls[0][0]).not.toHaveProperty('supplier');
  });

  it('opens the independent companion editor without exposing inline controls', async () => {
    const onSave = vi.fn();
    const onEditCompanions = vi.fn();
    const kultur = { ...CROP_A, variety: '' };
    render(<CropForm crop={kultur} crops={[kultur]} formKind="crop" onSave={onSave} onCancel={vi.fn()} onEditCompanions={onEditCompanions} />);
    fireEvent.click(await screen.findByRole('button', { name: 'companions.addNeighbors' }));
    expect(onEditCompanions).toHaveBeenCalledWith(kultur);
    expect(screen.queryByRole('combobox', { name: /companions\.form\.neighbor/ })).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('hides the variety field and saves without one when formKind is crop', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    expect(screen.queryByLabelText('variety-input')).not.toBeInTheDocument();

    // A crop-level entry has no variety, so the name+variety duplicate check
    // (which requires both to be non-empty) never fires here — save directly.
    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Karotte', variety: '' }), undefined);
  });

  it('shows the optional first-variety field only when adding a new crop', () => {
    const { rerender } = render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.getByLabelText('first-variety-input')).toBeInTheDocument();

    rerender(<CropForm formKind="variety" onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.queryByLabelText('first-variety-input')).not.toBeInTheDocument();

    rerender(<CropForm formKind="crop" crop={CROP_A} onSave={vi.fn()} onCancel={() => {}} />);
    expect(screen.queryByLabelText('first-variety-input')).not.toBeInTheDocument();
  });

  it('saves the crop without a variety name when the first-variety field is left empty', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Karotte', variety: '' }), undefined);
  });

  it('passes the entered variety name alongside the crop when the first-variety field is filled in', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: 'Nantaise' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Karotte', variety: '' }),
      { name: 'Nantaise', draft: undefined },
    );
  });

  it('keeps the copy-defaults checkbox disabled in the crop form until a first variety was entered', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="crop" onSave={onSave} onCancel={() => {}} />);

    const copyCheckbox = screen.getByRole('checkbox', { name: 'form.copyValuesToCrop' });
    expect(copyCheckbox).toBeDisabled();
    fireEvent.mouseOver(screen.getByText('form.copyValuesToCrop'));
    expect(await screen.findByText('form.copyValuesToCropDisabledTooltip')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: 'Nantaise' } });

    expect(copyCheckbox).not.toBeDisabled();
    expect(copyCheckbox).not.toBeChecked();
    fireEvent.click(copyCheckbox);
    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Karotte', variety: '' }),
      { name: 'Nantaise', draft: undefined, copyValuesToCrop: true },
    );
  });

  it('preserves the checked copy-defaults value when the first variety is cleared', () => {
    render(<CropForm formKind="crop" onSave={vi.fn()} onCancel={() => {}} />);

    const copyCheckbox = screen.getByRole('checkbox', { name: 'form.copyValuesToCrop' });
    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: 'Nantaise' } });
    fireEvent.click(copyCheckbox);
    expect(copyCheckbox).toBeChecked();

    fireEvent.change(screen.getByLabelText('first-variety-input'), { target: { value: '' } });

    expect(copyCheckbox).toBeDisabled();
    expect(copyCheckbox).toBeChecked();
  });

  it('shows and still requires the variety field when formKind is variety', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="variety" onSave={onSave} onCancel={() => {}} />);

    expect(screen.getByLabelText('variety-input')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(await screen.findByText('form.varietyRequired')).toBeInTheDocument();
  });

  it('only requests copying variety values to the general crop after explicit opt-in', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm formKind="variety" onSave={onSave} onCancel={() => {}} />);

    const copyCheckbox = screen.getByRole('checkbox', { name: 'form.copyValuesToCrop' });
    expect(copyCheckbox).not.toBeChecked();
    expect(copyCheckbox).toBeDisabled();
    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });
    expect(copyCheckbox).not.toBeDisabled();
    fireEvent.click(copyCheckbox);
    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Karotte' } });
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ copy_values_to_crop: true }),
      undefined,
    );
  });

  it('pre-fills crop_species and name from initialDraft when adding a variety', () => {
    render(
      <CropForm
        formKind="variety"
        initialDraft={{ crop_species: 7, name: 'Karotte', variety: '' }}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    expect(screen.getByLabelText('name-input')).toHaveValue('Karotte');
    expect(screen.getByLabelText('variety-input')).toHaveValue('');
  });

  it('clears a variety field left matching its crop-prefilled baseline value on save, so it keeps inheriting from the crop', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm
        formKind="variety"
        initialDraft={{ crop_species: 7, name: 'Karotte', variety: '', row_spacing_cm: 30 }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    expect(screen.getByLabelText('row-spacing-input')).toHaveValue('30');
    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].row_spacing_cm).toBeUndefined();
  });

  it('keeps a variety field the user changed away from its crop-prefilled baseline value', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm
        formKind="variety"
        initialDraft={{ crop_species: 7, name: 'Karotte', variety: '', row_spacing_cm: 30 }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });
    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.create' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].row_spacing_cm).toBe(40);
  });

  it('closes without saving when an edited crop has no effective changes', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    render(<CropForm crop={{ ...CROP_A, life_cycle: 'biennial' }} onSave={onSave} onCancel={onCancel} />);

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  // The public library editor's primary action reads "Update library" (#2417).
  const saveLabel = (variant: 'project' | 'publicLibrary') => (
    variant === 'project' ? 'form.save' : 'library.page.edit.updateLibrary'
  );

  it.each(['project', 'publicLibrary'] as const)('offers every life cycle and planning tabs without a planning-type dropdown in a new %s form', (variant) => {
    render(<CropForm variant={variant} onSave={vi.fn()} onCancel={() => {}} />);
    const selector = screen.getByRole('combobox', { name: 'siteHealth.fields.life_cycle' });
    fireEvent.mouseDown(selector);
    const options = within(screen.getByRole('listbox'));
    expect(options.getAllByRole('option').map(option => option.textContent)).toEqual([
      'noData', 'siteHealth.values.life_cycle.annual', 'siteHealth.values.life_cycle.biennial',
      'siteHealth.values.life_cycle.perennial',
    ]);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });

    // The planning-type dropdown was replaced by tabs inside Zeitplanung (#2797).
    expect(screen.queryByRole('combobox', { name: 'siteHealth.fields.planning_type' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'siteHealth.fields.recommended_planning_type' })).not.toBeInTheDocument();

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    if (variant === 'project') {
      expect(tabs[0]).toHaveAccessibleName('siteHealth.values.planning_type.single_cycle timingTabs.defaultBadge');
      expect(tabs[1]).toHaveAccessibleName('siteHealth.values.planning_type.perennial');
      expect(screen.getByText('timingTabs.defaultForNewPlans')).toBeVisible();
    } else {
      // Without a recommendation, neither tab carries the label and the form opens on single-cycle.
      expect(tabs[0]).toHaveAccessibleName('siteHealth.values.planning_type.single_cycle');
      expect(tabs[1]).toHaveAccessibleName('siteHealth.values.planning_type.perennial');
      expect(screen.getByRole('button', { name: 'timingTabs.useAsRecommendation' })).toBeVisible();
    }
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('saves a biennial life cycle without changing the planning type', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'siteHealth.fields.life_cycle' }));
    fireEvent.click(screen.getByRole('option', { name: 'siteHealth.values.life_cycle.biennial' }));
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].life_cycle).toBe('biennial');
    expect(onSave.mock.calls[0][0].planning_type ?? '').toBe('');
  });

  it('asks for the standing time once the default turns perennial and preserves life cycle', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={{ ...CROP_A, life_cycle: '' }} onSave={onSave} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsDefault' }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'siteHealth.fields.life_cycle' }));
    fireEvent.click(screen.getByRole('option', { name: 'siteHealth.values.life_cycle.annual' }));
    // Annual crop with perennial default keeps both tabs visible.
    expect(screen.getByRole('tablist')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    expect(screen.getByText('siteHealth.standingTimeRequired')).toBeVisible();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' }), {
      target: { value: '6' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      life_cycle: 'annual', planning_type: 'perennial', standing_time_years: 6,
    });
  });

  it.each(['project', 'publicLibrary'] as const)('edits perennial harvest timing in the %s form', async (variant) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const crop = { ...CROP_A, life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 15 } as Crop;
    render(<CropForm crop={crop} variant={variant} onSave={onSave} onCancel={() => {}} />);

    expect(screen.queryByLabelText('form.growthDurationDays')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('form.harvestDurationDays')).not.toBeInTheDocument();
    const start = screen.getByRole('textbox', { name: 'annualHarvest.start', exact: true });
    const end = screen.getByRole('textbox', { name: 'annualHarvest.end', exact: true });
    const delay = screen.getByRole('spinbutton', { name: 'annualHarvest.delay', exact: true });
    for (const field of [start, end, delay]) {
      expect(within(field.closest('.MuiInputBase-root')!).queryByTestId('field-info-button')).not.toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'annualHarvest.openStartPicker' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'annualHarvest.openEndPicker' })).toBeEnabled();
    const standing = screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' });
    expect(standing).not.toHaveAccessibleDescription();
    expect(screen.queryByText('siteHealth.standingTimeHelp')).not.toBeInTheDocument();
    fireEvent.click(within(standing.closest('.MuiInputBase-root')!).getByTestId('field-info-button'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('siteHealth.standingTimeHelp');
    fireEvent.change(standing, { target: { value: '0' } });
    expect(standing).toHaveAccessibleDescription('siteHealth.standingTimeRequired');
    fireEvent.change(standing, { target: { value: '15' } });
    fireEvent.change(start, { target: { value: '12/15' } });
    expect(start).toHaveAttribute('aria-invalid', 'false');
    expect(end).toHaveAccessibleDescription('annualHarvest.missingEnd');
    const saveButton = screen.getByRole('button', { name: saveLabel(variant) });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(end).toHaveFocus());
    fireEvent.change(end, { target: { value: '02/' } });
    expect(end).toHaveValue('02/');
    fireEvent.change(end, { target: { value: '02/30' } });
    expect(end).toHaveAccessibleDescription('annualHarvest.invalidDate');
    expect(start).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(start, { target: { value: '13/15' } });
    expect(start).toHaveAccessibleDescription('annualHarvest.invalidDate');
    fireEvent.change(start, { target: { value: '12/15' } });
    fireEvent.change(end, { target: { value: '02/29' } });
    fireEvent.change(start, { target: { value: '' } });
    expect(start).toHaveAccessibleDescription('annualHarvest.missingStart');
    expect(end).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(start, { target: { value: '12/15' } });
    fireEvent.change(delay, { target: { value: '-1' } });
    expect(screen.getByText('annualHarvest.invalidDelay')).toBeVisible();
    fireEvent.change(delay, { target: { value: '0.5' } });
    expect(delay).toHaveAccessibleDescription('annualHarvest.invalidDelay');
    fireEvent.change(delay, { target: { value: '0' } });
    await waitFor(() => expect(screen.getByRole('button', { name: saveLabel(variant) })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: saveLabel(variant) }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      annual_harvest_window: '12-15/02-29', first_harvest_delay_years: 0,
    });
  });

  it.each(['project', 'publicLibrary'] as const)('keeps life cycle above timing, puts standing time in the perennial tab and preserves unsaved input across tab and default switches in the %s form', async (variant) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const crop: Crop = {
      ...CROP_A, life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 15,
      annual_harvest_window: '09-01/10-15', first_harvest_delay_years: 2,
      growth_duration_days: 70, harvest_duration_days: 20,
    };
    render(<CropForm crop={crop} variant={variant} onSave={onSave} onCancel={vi.fn()} />);

    const group = within(screen.getByRole('group', { name: 'form.generalInfoSectionTitle' }));
    const lifeCycle = group.getByRole('combobox', { name: 'siteHealth.fields.life_cycle' });
    const timing = screen.getByRole('heading', { name: 'form.sectionTiming' });
    const tablist = screen.getByRole('tablist');
    const standing = screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' });
    expect(lifeCycle.compareDocumentPosition(timing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(timing.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tablist.compareDocumentPosition(standing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(timing.compareDocumentPosition(screen.getByRole('heading', { name: 'siteHealth.title' }))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('combobox', { name: 'siteHealth.fields.life_cycle' })).toHaveLength(1);

    // Edit perennial draft values, switch to single-cycle and change default back and forth:
    // no unsaved input is ever reset.
    fireEvent.change(standing, { target: { value: '16' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.start' }), { target: { value: '04/15' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.end' }), { target: { value: '10/20' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'annualHarvest.delay' }), { target: { value: '1' } });

    const useButtonName = variant === 'project' ? 'timingTabs.useAsDefault' : 'timingTabs.useAsRecommendation';
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }));
    fireEvent.click(screen.getByRole('button', { name: useButtonName }));
    fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '75' } });
    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '71' } });

    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    fireEvent.click(screen.getByRole('button', { name: useButtonName }));
    expect(screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' })).toHaveValue(16);
    expect(screen.getByRole('textbox', { name: 'annualHarvest.start' })).toHaveValue('04/15');
    expect(screen.getByRole('textbox', { name: 'annualHarvest.end' })).toHaveValue('10/20');
    expect(screen.getByRole('spinbutton', { name: 'annualHarvest.delay' })).toHaveValue(1);
    expect(screen.queryByLabelText('form.growthDurationDays')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: saveLabel(variant) }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 16,
      annual_harvest_window: '04-15/10-20', first_harvest_delay_years: 1,
      growth_duration_days: 75, row_spacing_cm: 71,
    });
  });

  it('shows inherited perennial default and standing-time placeholder for a variety and allows overriding and returning to inherited (#2797)', async () => {
    const parent: Crop = {
      ...CROP_A, id: 8, variety: '', crop_species: 7, life_cycle: 'annual', planning_type: 'perennial', standing_time_years: 15,
    };
    const variety: Crop = { ...CROP_A, crop_species: 7, life_cycle: '', planning_type: '', standing_time_years: null };
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={variety} formKind="variety" crops={[parent, variety]} onSave={onSave} onCancel={vi.fn()} />);

    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.defaultBadge' }))
      .toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('timingTabs.defaultInherited')).toBeVisible();
    const standing = screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' });
    expect(standing).toHaveAttribute('placeholder', '15');
    expect(within(standing.closest('.MuiInputBase-root')!).getByTestId('field-info-button')).toBeEnabled();
    expect(standing).not.toHaveAccessibleDescription();
    expect(screen.getByRole('textbox', { name: 'annualHarvest.start' })).toBeVisible();
    expect(screen.queryByLabelText('form.growthDurationDays')).not.toBeInTheDocument();

    // Override to single-cycle, then return to inherited default.
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }));
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsDefault' }));
    expect(screen.getByText('timingTabs.defaultForNewPlans')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useInheritedDefault' }));
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.defaultBadge' })).toBeVisible();

    // Saving after returning to inherited saves an empty planning_type (still inheriting).
    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ planning_type: '', row_spacing_cm: 42 });
  });

  it('does not mark the form dirty or change the default when only viewing the other tab (#2797)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    render(<CropForm crop={{ ...CROP_A, life_cycle: 'perennial', planning_type: 'single_cycle' }} onSave={onSave} onCancel={onCancel} />);

    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    expect(screen.queryByText('messages.unsavedChanges')).not.toBeInTheDocument();

    // Cancel closes directly without a discard dialog.
    fireEvent.click(screen.getByRole('button', { name: 'form.cancel' }));
    expect(screen.queryByText('form.discardChangesTitle')).not.toBeInTheDocument();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // An unrelated edit while viewing the other tab keeps the default unchanged.
    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '55' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ planning_type: 'single_cycle', row_spacing_cm: 55 });
  });

  it('saves both single-cycle (including seasonal harvest windows) and perennial values in one session with either default (#2797)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const chives: Crop = {
      ...CROP_A,
      name: 'Schnittlauch',
      variety: 'Staro',
      life_cycle: 'perennial',
      planning_type: 'single_cycle',
      timing_windows: [],
    };
    render(<CropForm crop={chives} onSave={onSave} onCancel={vi.fn()} />);

    // Enter single-cycle durations and a seasonal harvest window in the Satzkultur tab.
    fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '70' } });
    fireEvent.change(screen.getByLabelText('form.harvestDurationDays'), { target: { value: '30' } });
    const harvestGroup = screen.getByRole('group', { name: 'timingWindows.kinds.harvest' });
    expect(screen.getByRole('tabpanel')).toContainElement(harvestGroup);
    fireEvent.click(within(harvestGroup).getByRole('button', { name: /common:actions\.add/ }));
    fireEvent.change(within(harvestGroup).getByLabelText('timingWindows.from: timingWindows.decade'), { target: { value: 'early' } });
    fireEvent.change(within(harvestGroup).getByLabelText('timingWindows.from: timingWindows.month'), { target: { value: '4' } });
    fireEvent.change(within(harvestGroup).getByLabelText('timingWindows.to: timingWindows.decade'), { target: { value: 'late' } });
    fireEvent.change(within(harvestGroup).getByLabelText('timingWindows.to: timingWindows.month'), { target: { value: '10' } });

    // Switch to Dauerkultur tab, enter perennial values, and make Dauerkultur the default.
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' }), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'annualHarvest.delay' }), { target: { value: '1' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.start' }), { target: { value: '04/01' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.end' }), { target: { value: '10/31' } });
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsDefault' }));

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      planning_type: 'perennial',
      growth_duration_days: 70,
      harvest_duration_days: 30,
      standing_time_years: 5,
      first_harvest_delay_years: 1,
      annual_harvest_window: '04-01/10-31',
      timing_windows: [
        expect.objectContaining({
          kind: 'harvest',
          unit: 'decade',
          start_month: 4,
          start_decade: 'early',
          end_month: 10,
          end_decade: 'late',
        }),
      ],
    });
  });

  it('hides tabs for annual and biennial crops unless perennial is default or any perennial value exists (#2797)', () => {
    const { rerender } = render(
      <CropForm crop={{ ...CROP_A, life_cycle: 'annual', planning_type: '' }} onSave={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByLabelText('form.growthDurationDays')).toBeVisible();
    expect(screen.getByRole('group', { name: 'timingWindows.kinds.harvest' })).toBeVisible();

    rerender(<CropForm crop={{ ...CROP_A, life_cycle: 'biennial', planning_type: '' }} onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    // Any stored perennial value keeps both tabs visible even for an annual crop.
    rerender(
      <CropForm
        crop={{ ...CROP_A, life_cycle: 'annual', planning_type: 'single_cycle', first_harvest_delay_years: 0 }}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('tablist')).toBeVisible();

    rerender(
      <CropForm
        crop={{ ...CROP_A, life_cycle: 'annual', planning_type: 'single_cycle', standing_time_years: 3 }}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('tablist')).toBeVisible();

    rerender(
      <CropForm
        crop={{ ...CROP_A, life_cycle: 'annual', planning_type: 'single_cycle', annual_harvest_window: '05-01/06-30' }}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('tablist')).toBeVisible();
  });

  it('supports setting, removing and inheriting recommendations in the crop library form (#2797)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const general: Crop = { ...CROP_A, id: 10, variety: '', crop_species: 7, life_cycle: 'perennial', planning_type: '' };
    const { rerender } = render(
      <CropForm crop={general} variant="publicLibrary" onSave={onSave} onCancel={vi.fn()} />,
    );

    // No recommendation: neither tab has the badge, opens on Satzkultur.
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }))
      .toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }))
      .toHaveAttribute('aria-selected', 'false');

    // Set perennial as recommendation, then remove it again.
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsRecommendation' }));
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.recommendedBadge' }))
      .toBeVisible();
    expect(screen.getByText('timingTabs.recommendedForNewPlans')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.removeRecommendation' }));
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'timingTabs.useAsRecommendation' })).toBeVisible();

    // Library variety inherits recommendation from the general entry and can override/reset it.
    const generalPerennial: Crop = { ...general, planning_type: 'perennial', standing_time_years: 10 };
    const libVariety: Crop = { ...CROP_A, id: 11, variety: 'Staro', crop_species: 7, life_cycle: 'perennial', planning_type: '' };
    rerender(
      <CropForm crop={libVariety} crops={[generalPerennial, libVariety]} variant="publicLibrary" onSave={onSave} onCancel={vi.fn()} />,
    );
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.recommendedBadge' }))
      .toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('timingTabs.recommendedInherited')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }));
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsRecommendation' }));
    expect(screen.getByRole('button', { name: 'timingTabs.useInheritedRecommendation' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useInheritedRecommendation' }));
    expect(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.recommendedBadge' })).toBeVisible();
  });

  it('opens the closed tab and focuses its invalid field on submit for both client and server errors (#2797, #2711)', async () => {
    const onSave = vi.fn().mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          annual_harvest_window: ['Invalid harvest window.'],
          code: 'validation_error',
          field_errors: {
            annual_harvest_window: [{ code: 'invalid' }],
          },
        },
      },
    });

    // 1. Client error in closed Dauerkultur tab (missing standing time for perennial default)
    //    triggered via keyboard Ctrl+S while viewing Satzkultur tab.
    render(<CropForm crop={{ ...CROP_A, life_cycle: 'perennial', planning_type: '' }} onSave={onSave} onCancel={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('name-input')).toHaveFocus());
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial' }));
    fireEvent.click(screen.getByRole('button', { name: 'timingTabs.useAsDefault' }));
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }));
    expect(screen.queryByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' })).not.toBeInTheDocument();

    dispatchSaveShortcut();
    const standing = await screen.findByRole('spinbutton', { name: 'siteHealth.fields.standing_time_years' });
    expect(standing).toHaveAccessibleDescription('siteHealth.standingTimeRequired');
    await waitFor(() => expect(standing).toHaveFocus());
    expect(onSave).not.toHaveBeenCalled();

    // Fix standing time, then create an incomplete harvest window in Satzkultur tab,
    // switch back to Dauerkultur tab, and submit: opens Satzkultur tab and focuses the incomplete window.
    fireEvent.change(standing, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.single_cycle' }));
    const harvestGroup = screen.getByRole('group', { name: 'timingWindows.kinds.harvest' });
    fireEvent.click(within(harvestGroup).getByRole('button', { name: /common:actions\.add/ }));
    fireEvent.change(within(harvestGroup).getByLabelText('timingWindows.from: timingWindows.month'), { target: { value: '5' } });

    fireEvent.click(screen.getByRole('tab', { name: 'siteHealth.values.planning_type.perennial timingTabs.defaultBadge' }));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    const reopenedHarvest = await screen.findByRole('group', { name: 'timingWindows.kinds.harvest' });
    expect(within(reopenedHarvest).getByText('timingWindows.incomplete')).toBeVisible();
    await waitFor(() => expect(reopenedHarvest.contains(document.activeElement)).toBe(true));

    // Remove the incomplete harvest window and submit from Satzkultur tab -> server rejects
    // annual_harvest_window on the closed Dauerkultur tab -> opens Dauerkultur and focuses start.
    fireEvent.click(within(reopenedHarvest).getByRole('button', { name: /timingWindows\.removeWindow/ }));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    const annualStart = await screen.findByRole('textbox', { name: 'annualHarvest.start' });
    await waitFor(() => expect(annualStart).toHaveFocus());
  });

  it('saves both harvest dates and the delay as optional when cleared', async () => {
    const crop: Crop = {
      ...CROP_A, life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 15,
      annual_harvest_window: '09-01/10-15', first_harvest_delay_years: 0,
    };
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={crop} onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.start' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'annualHarvest.end' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'annualHarvest.delay' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ annual_harvest_window: '', first_harvest_delay_years: null });
  });

  it('keeps the harvest window and zero delay inherited after an unrelated variety edit', async () => {
    const variety: Crop = {
      ...CROP_A, general_crop: 8,
      inherited_fields: [
        'life_cycle', 'planning_type', 'standing_time_years', 'annual_harvest_window', 'first_harvest_delay_years',
      ],
      effective_values: {
        life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 15,
        annual_harvest_window: '09-01/10-15', first_harvest_delay_years: 0,
      },
    };
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={variety} formKind="variety" onSave={onSave} onCancel={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'annualHarvest.start' })).toHaveValue('09/01');
    expect(screen.getByRole('textbox', { name: 'annualHarvest.end' })).toHaveValue('10/15');
    expect(screen.getByRole('spinbutton', { name: 'annualHarvest.delay' })).toHaveValue(0);
    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '71' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ annual_harvest_window: '', first_harvest_delay_years: null });
  });

  it('treats trim-only text edits as unchanged when saving an edited crop', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={onCancel} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: '  Karotte  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('saves exactly once after a real edit and then treats the saved data as unchanged when reopened', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const { rerender } = render(<CropForm crop={CROP_A} onSave={onSave} onCancel={onCancel} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Neue Karotte' } });

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Neue Karotte', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    rerender(
      <CropForm
        crop={{ ...CROP_A, name: 'Neue Karotte' }}
        onSave={onSave}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('saves the active crop edit dialog with Ctrl+S', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    const nameInput = screen.getByLabelText('name-input');
    fireEvent.change(nameInput, { target: { value: 'Neue Karotte' } });
    nameInput.focus();

    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Neue Karotte', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).not.toBeDisabled());
    const event = dispatchSaveShortcut();

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      name: 'Neue Karotte',
      variety: 'Nantaise',
    }), undefined);
  });

  it('saves the active crop edit dialog with Cmd+S', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    const varietyInput = screen.getByLabelText('variety-input');
    fireEvent.change(varietyInput, { target: { value: 'Nantaise 2' } });
    varietyInput.focus();
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Karotte', variety: 'Nantaise 2', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).not.toBeDisabled());
    const event = dispatchSaveShortcut({ metaKey: true });

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it('prevents browser save but does not submit when Ctrl+S save is disabled', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    cropDuplicateCheckMock.mockResolvedValueOnce({ data: { exists: true } });

    render(<CropForm onSave={onSave} onCancel={() => {}} />);

    const nameInput = screen.getByLabelText('name-input');
    fireEvent.change(nameInput, { target: { value: 'Karotte' } });
    fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Nantaise' } });
    nameInput.focus();

    await screen.findByText('form.duplicateNameVariety');
    const event = dispatchSaveShortcut();

    expect(event.defaultPrevented).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('prevents browser save before any field receives focus in the edit dialog', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={onCancel} />);

    (document.activeElement as HTMLElement | null)?.blur();
    const event = dispatchSaveShortcut();

    expect(event.defaultPrevented).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('does not start duplicate saves when Ctrl+S is pressed repeatedly', async () => {
    let resolveSave: () => void = () => {};
    const onSave = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveSave = resolve;
    }));

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    const nameInput = screen.getByLabelText('name-input');
    fireEvent.change(nameInput, { target: { value: 'Neue Karotte' } });
    nameInput.focus();
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Neue Karotte', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).not.toBeDisabled());
    const firstEvent = dispatchSaveShortcut();
    const secondEvent = dispatchSaveShortcut();

    expect(firstEvent.defaultPrevented).toBe(true);
    expect(secondEvent.defaultPrevented).toBe(true);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    resolveSave();
  });

  it('keeps Enter behavior unchanged in crop edit inputs', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    const nameInput = screen.getByLabelText('name-input');
    nameInput.focus();
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves spacing values for crop edit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_B} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 2,
      name: 'Salat',
      variety: 'Batavia',
      row_spacing_cm: 35,
    }), undefined);
  });

  it('saves thousand-kernel weight directly on crop data', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('thousand-kernel-input'), { target: { value: '4.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      thousand_kernel_weight_g: 4.2,
    }), undefined);
  });

  it('omits legacy supplier writes when saving unrelated crop fields', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={{ id: 3, name: 'Mangold', variety: 'Rainbow', seed_supplier: 'Legacy Seeds' }} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 3,
      row_spacing_cm: 40,
    }), undefined);
  });

  it('resets form state when a different crop is opened for editing', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Zwischenstand' } });

    rerender(<CropForm crop={CROP_B} onSave={onSave} onCancel={() => {}} />);

    expect(screen.getByLabelText('name-input')).toHaveValue('Salat');
    expect(screen.getByLabelText('variety-input')).toHaveValue('Batavia');

    fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '42' } });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      id: 2,
      name: 'Salat',
      variety: 'Batavia',
      row_spacing_cm: 42,
    }), undefined);
  });

  it('renders save error inline instead of snackbar overlap', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('boom'));

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Neue Karotte' } });
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Neue Karotte', variety: 'Nantaise', exclude_id: 1 },
      expect.any(AbortSignal),
    ));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('messages.updateError')).toBeInTheDocument();
  });

  it('keeps the typed draft and reports an unresolved rotation rejection without technical text', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unreachable reporter'));
    const onCancel = vi.fn();
    try {
      render(<CropForm crop={CROP_A} onSave={vi.fn().mockRejectedValue({
        isAxiosError: true, response: { status: 400, data: { rotation_break_years: ['A valid integer is required.'] } },
      })} onCancel={onCancel} />);
      fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Unsaved name' } });
      await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
        { name: 'Unsaved name', variety: 'Nantaise', exclude_id: 1 }, expect.any(AbortSignal),
      ));
      await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      expect(await screen.findByText(
        "Saving failed. This shouldn't have happened – we've been notified automatically.",
      )).toBeInTheDocument();
      expect(screen.getByLabelText('name-input')).toHaveValue('Unsaved name');
      expect(screen.queryByText(/rotation_break_years|A valid integer/)).not.toBeInTheDocument();
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({ operation: 'crop_save', field: 'rotation_break_years' });
      expect(onCancel).not.toHaveBeenCalled();
    } finally { send.mockRestore(); }
  });

  it('keeps a rejected variety rename open and shows the localized name-conflict hint', async () => {
    const onSave = vi.fn().mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: 'crop_name_conflict', detail: 'A general crop with this name already exists in this project.' } },
    });
    const onCancel = vi.fn();
    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={onCancel} />);
    fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Existing crop' } });
    await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalledWith(
      { name: 'Existing crop', variety: 'Nantaise', exclude_id: 1 }, expect.any(AbortSignal),
    ));
    await waitFor(() => expect(screen.getByRole('button', { name: 'form.save' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    expect(await screen.findByText(/Diese Kultur existiert bereits in diesem Projekt/)).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('name-input')).toHaveValue('Existing crop');
    expect(screen.getByRole('button', { name: 'form.save' })).toBeEnabled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('ignores empty supplier information rows when detecting changes', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();

    render(
      <CropForm section="supplierData"
        crop={{ ...CROP_A, supplier_data: [{ packaging_sizes: [] }] }}
        onSave={onSave}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('form.supplierDataMissingSupplier')).not.toBeInTheDocument();
  });

  it('blocks partially filled supplier information rows without a supplier', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData" hasExternalChanges
        crop={{ ...CROP_A, supplier_data: [{ supplier_product_name: 'Artikel ohne Lieferant', packaging_sizes: [] }] }}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(await screen.findByText('form.supplierDataMissingSupplier')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps focus inside the dialog when opened', async () => {
    render(<CropForm crop={CROP_A} onSave={vi.fn().mockResolvedValue(undefined)} onCancel={() => {}} />);

    const dialogRoot = document.querySelector('.MuiDialog-root') as HTMLElement | null;
    expect(dialogRoot).toBeTruthy();
    await waitFor(() => expect(dialogRoot).toContainElement(document.activeElement as HTMLElement));
  });

  it('keeps normal input keyboard handling without scrolling dialog content', () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);
    const content = document.querySelector('.MuiDialogContent-root') as HTMLDivElement | null;
    expect(content).toBeTruthy();
    Object.defineProperty(content, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(content, 'scrollHeight', { value: 500, configurable: true });

    const nameInput = screen.getByLabelText('name-input');
    (nameInput as HTMLInputElement).focus();

    fireEvent.keyDown(nameInput, { key: 'ArrowDown' });
    fireEvent.keyDown(nameInput, { key: 'PageDown' });
    fireEvent.keyDown(nameInput, { key: ' ' });

    expect(content?.scrollTop).toBe(0);
  });


  it('edits and saves supplier seed statuses without another crop change', async () => {
    supplierListMock.mockResolvedValue({ data: { results: [{ id: 10, name: 'Reinsaat', allowed_domains: [] }] } });
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm section="supplierData" crop={{ ...CROP_A, supplier_data: [{ supplier_id: 10 }] }} onSave={onSave} onCancel={() => {}} />);
    const seedSelect = await screen.findByRole('combobox', { name: 'form.seedStatus' });
    expect(seedSelect).toHaveTextContent('form.seedStatusOptions.unknown');
    fireEvent.mouseDown(seedSelect);
    fireEvent.click(await screen.findByRole('option', { name: 'form.seedStatusOptions.conventional' }));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'form.seedExemptionStatus' }));
    fireEvent.click(await screen.findByRole('option', { name: 'form.seedExemptionStatusOptions.approved' }));
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      supplier_data: [expect.objectContaining({ seed_status: 'conventional', seed_exemption_status: 'approved' })],
    }), undefined));
  });

  it('saves a variety pre-cultivation seed rate with its inherited unit instead of stripping the unit', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const varietyCrop: Crop = {
      id: 21,
      name: 'Salat',
      variety: 'Lollo Bionda',
      general_crop: 10,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: null,
      inherited_fields: ['seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit'],
      effective_values: {
        seed_rate_pre_cultivation_value: null,
        seed_rate_pre_cultivation_unit: 'g_per_m2',
      },
    };

    render(<CropForm crop={varietyCrop} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('seed-rate-pre-cultivation-value-input'), {
      target: { value: '0.25' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      seed_rate_pre_cultivation_value: 0.25,
      seed_rate_pre_cultivation_unit: 'g_per_m2',
    }), undefined));
  });

  it('saves a variety direct-sowing seed rate with its inherited unit and keeps unchanged pairs inherited', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const varietyCrop: Crop = {
      id: 22,
      name: 'Karotte',
      variety: 'Nantaise',
      general_crop: 11,
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
      seed_rate_direct_value: null,
      seed_rate_direct_unit: null,
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: null,
      inherited_fields: [
        'seed_rate_direct_value',
        'seed_rate_direct_unit',
        'seed_rate_pre_cultivation_value',
        'seed_rate_pre_cultivation_unit',
      ],
      effective_values: {
        seed_rate_direct_value: null,
        seed_rate_direct_unit: 'g_per_m2',
        seed_rate_pre_cultivation_value: null,
        seed_rate_pre_cultivation_unit: 'g_per_m2',
      },
    };

    render(<CropForm crop={varietyCrop} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('seed-rate-direct-value-input'), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      seed_rate_direct_value: 0.5,
      seed_rate_direct_unit: 'g_per_m2',
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: null,
    }), undefined));
  });

  it('explains a crop species merged or replaced meanwhile instead of the generic error (#2762)', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const onSave = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            crop_species: ['This crop species was merged into or replaced by another one.'],
            code: 'validation_error',
            field_errors: { crop_species: [{ code: 'crop_species_retired' }] },
          },
          headers: { 'x-save-validation': 'crop_update crop_species:crop_species_retired' },
        },
      });

      render(<CropForm crop={CROP_A} onSave={onSave} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('seed-rate-direct-value-input'), { target: { value: '2' } });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Diese Kulturart wurde zusammengeführt oder ersetzt und ist für neue Kulturen nicht mehr wählbar. '
        + 'Wähle eine andere Kulturart.',
      );
      expect(screen.queryByText(
        "Saving failed. This shouldn't have happened – we've been notified automatically.",
      )).not.toBeInTheDocument();
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });

  it('shows a localized field error at the affected seed-rate field instead of the generic error and clears it on edit', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const onSave = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            seed_rate_pre_cultivation_unit: ['Pre-cultivation seed rate unit is required when pre-cultivation value is set.'],
            code: 'validation_error',
            field_errors: {
              seed_rate_pre_cultivation_unit: [{ code: 'seed_rate_unit_required' }],
            },
          },
          headers: { 'x-save-validation': 'crop_update seed_rate_pre_cultivation_unit:seed_rate_unit_required' },
        },
      });
      const crop: Crop = {
        ...CROP_A,
        cultivation_types: ['pre_cultivation'],
        seed_rate_pre_cultivation_value: 1,
        seed_rate_pre_cultivation_unit: 'g_per_m2',
      };

      render(<CropForm crop={crop} onSave={onSave} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('seed-rate-pre-cultivation-value-input'), {
        target: { value: '2' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      expect(await screen.findByTestId('error-seed_rate_pre_cultivation_unit')).toHaveTextContent(
        'Wenn eine Menge angegeben wird, muss auch eine Einheit gewählt werden.',
      );
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Pflanzung: Einheit: Wenn eine Menge angegeben wird, muss auch eine Einheit gewählt werden.',
      );
      expect(screen.queryByText('Please try again.')).not.toBeInTheDocument();
      expect(screen.queryByText(
        "Saving failed. This shouldn't have happened – we've been notified automatically.",
      )).not.toBeInTheDocument();
      expect(send).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText('seed-rate-pre-cultivation-unit-input'), {
        target: { value: 'seeds_per_plant' },
      });
      await waitFor(() => expect(screen.queryByTestId('error-seed_rate_pre_cultivation_unit')).not.toBeInTheDocument());
    } finally {
      send.mockRestore();
    }
  });

  it.each([
    { label: 'Kultur create', formKind: 'crop' as const, crop: undefined },
    {
      label: 'Kultur edit',
      formKind: 'crop' as const,
      crop: {
        ...CROP_A,
        variety: '',
        harvest_method: 'per_sqm' as const,
        expected_yield: 2.5,
        thousand_kernel_weight_g: 3.5,
      },
    },
    { label: 'Sorte create', formKind: 'variety' as const, crop: undefined },
    {
      label: 'Sorte edit',
      formKind: 'variety' as const,
      crop: {
        ...CROP_A,
        crop_species: 7,
        harvest_method: 'per_sqm' as const,
        expected_yield: 2.5,
        thousand_kernel_weight_g: 3.5,
        rotation_break_years: null,
        effective_rotation_break_years: 4,
        cultivation_types: ['pre_cultivation' as const],
        seed_rate_pre_cultivation_value: 1,
        seed_rate_pre_cultivation_unit: 'seeds_per_plant' as const,
        inherited_fields: ['rotation_break_years'],
        effective_values: { rotation_break_years: 4 },
      },
    },
  ])('validates expected_yield and thousand_kernel_weight_g decimal limits inline ($label)', async ({ formKind, crop }) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={crop} formKind={formKind} onSave={onSave} onCancel={() => {}} />);

    if (!crop) {
      fireEvent.change(screen.getByLabelText('name-input'), { target: { value: 'Rote Bete' } });
      if (formKind === 'variety') {
        fireEvent.change(screen.getByLabelText('variety-input'), { target: { value: 'Robuschka' } });
      }
      const yieldUnitControl = screen.getByText('form.yieldUnit', { selector: 'label' }).closest('.MuiFormControl-root') as HTMLElement;
      fireEvent.mouseDown(within(yieldUnitControl).getByRole('combobox'));
      fireEvent.click(screen.getByRole('option', { name: 'form.yieldUnitPerSqm' }));
    }

    const saveButton = screen.getByRole('button', { name: crop ? 'form.save' : 'form.create' });
    const yieldInput = screen.getByLabelText('form.expectedYieldPerSqm');
    const weightInput = screen.getByLabelText('thousand-kernel-input');

    // Expected yield: > 3 decimals and > 8 whole digits show inline error and keep save enabled, blocking submit with focus.
    fireEvent.change(yieldInput, { target: { value: '1,2345' } });
    expect(yieldInput).toHaveValue('1,2345');
    expect(yieldInput).toHaveAttribute('aria-invalid', 'true');
    expect(yieldInput).toHaveAccessibleDescription('Gib höchstens 3 Nachkommastellen ein.');
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(yieldInput).toHaveFocus());

    fireEvent.change(yieldInput, { target: { value: '123456789' } });
    expect(yieldInput).toHaveValue('123456789');
    expect(yieldInput).toHaveAttribute('aria-invalid', 'true');
    expect(yieldInput).toHaveAccessibleDescription('Diese Zahl ist zu groß.');
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(yieldInput).toHaveFocus());

    // Valid values (0, cleared, 0,012, 0,004, 1,234) clear the inline error.
    fireEvent.change(yieldInput, { target: { value: '0' } });
    expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(yieldInput, { target: { value: '' } });
    expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(yieldInput, { target: { value: '0,012' } });
    expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(yieldInput, { target: { value: '0,004' } });
    expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(yieldInput, { target: { value: '1,234' } });
    expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true');

    // Thousand-kernel weight: > 2 decimals and > 4 whole digits show inline error and keep save enabled, blocking submit with focus.
    fireEvent.change(weightInput, { target: { value: '4,234' } });
    expect(weightInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('error-thousand_kernel_weight_g')).toHaveTextContent('Gib höchstens 2 Nachkommastellen ein.');
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(weightInput).toHaveFocus());

    fireEvent.change(weightInput, { target: { value: '10000' } });
    expect(weightInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('error-thousand_kernel_weight_g')).toHaveTextContent('Diese Zahl ist zu groß.');
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(weightInput).toHaveFocus());

    // Clearing optional weight and entering 4,23 both clear the error.
    fireEvent.change(weightInput, { target: { value: '' } });
    expect(screen.queryByTestId('error-thousand_kernel_weight_g')).not.toBeInTheDocument();
    fireEvent.change(weightInput, { target: { value: '4,23' } });
    expect(screen.queryByTestId('error-thousand_kernel_weight_g')).not.toBeInTheDocument();

    if (!crop) {
      await waitFor(() => expect(cropDuplicateCheckMock).toHaveBeenCalled());
    }
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as Crop;
    expect(saved.expected_yield).toBe(1.234);
    expect(saved.thousand_kernel_weight_g).toBe(4.23);
    if (crop?.inherited_fields?.includes('rotation_break_years')) {
      expect(saved.rotation_break_years).toBeNull();
      expect(saved.seed_rate_pre_cultivation_value).toBe(1);
      expect(saved.seed_rate_pre_cultivation_unit).toBe('seeds_per_plant');
    }
  });

  it('uses noValidate, shows all missing required fields on submit, focuses the first one, and saves after fixing (#2711)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm formKind="variety" onSave={onSave} onCancel={() => {}} />);

    const form = screen.getByRole('dialog').querySelector('form');
    expect(form).toHaveAttribute('novalidate');

    const nameInput = screen.getByLabelText('name-input');
    const varietyInput = screen.getByLabelText('variety-input');
    const createButton = screen.getByRole('button', { name: 'form.create' });

    // Nothing is red when the form opens.
    expect(nameInput).toHaveAttribute('aria-invalid', 'false');
    expect(varietyInput).toHaveAttribute('aria-invalid', 'false');
    expect(createButton).toBeEnabled();

    fireEvent.click(createButton);
    expect(onSave).not.toHaveBeenCalled();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(varietyInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('form.nameRequired')).toBeVisible();
    expect(screen.getByText('form.varietyRequired')).toBeVisible();
    await waitFor(() => expect(nameInput).toHaveFocus());

    // Fixing name clears only the name error; submitting again moves focus to variety.
    fireEvent.change(nameInput, { target: { value: 'Tomate' } });
    expect(screen.queryByText('form.nameRequired')).not.toBeInTheDocument();
    expect(screen.getByText('form.varietyRequired')).toBeVisible();

    fireEvent.click(createButton);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(varietyInput).toHaveFocus());

    fireEvent.change(varietyInput, { target: { value: 'Harzfeuer' } });
    expect(screen.queryByText('form.varietyRequired')).not.toBeInTheDocument();

    fireEvent.click(createButton);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it('shows server-side decimal-limit rejections inline at expected_yield and thousand_kernel_weight_g without reporting an incident', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    try {
      const onSave = vi.fn().mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: {
            expected_yield: ['Ensure that there are no more than 8 digits before the decimal point.'],
            thousand_kernel_weight_g: ['Ensure that there are no more than 2 decimal places.'],
            code: 'validation_error',
            field_errors: {
              expected_yield: [{ code: 'max_whole_digits' }],
              thousand_kernel_weight_g: [{ code: 'max_decimal_places', limit: 2 }],
            },
          },
          headers: {
            'x-save-validation': 'crop_update expected_yield:max_whole_digits thousand_kernel_weight_g:max_decimal_places',
          },
        },
      });

      render(
        <CropForm
          crop={{ ...CROP_A, harvest_method: 'per_sqm', expected_yield: 1.5, thousand_kernel_weight_g: 4.2 }}
          onSave={onSave}
          onCancel={() => {}}
        />,
      );
      const yieldInput = screen.getByLabelText('form.expectedYieldPerSqm');
      fireEvent.change(yieldInput, { target: { value: '2,5' } });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

      await waitFor(() => {
        expect(yieldInput).toHaveAttribute('aria-invalid', 'true');
        expect(yieldInput).toHaveAccessibleDescription('Diese Zahl ist zu groß.');
        expect(screen.getByTestId('error-thousand_kernel_weight_g')).toHaveTextContent(
          'Gib höchstens 2 Nachkommastellen ein.',
        );
      });
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Erwarteter Ertrag: Diese Zahl ist zu groß.');
      expect(alert).toHaveTextContent('1000-Korn-Gewicht (g): Gib höchstens 2 Nachkommastellen ein.');
      expect(screen.queryByText('Please try again.')).not.toBeInTheDocument();
      expect(screen.queryByText(
        "Saving failed. This shouldn't have happened – we've been notified automatically.",
      )).not.toBeInTheDocument();
      expect(send).not.toHaveBeenCalled();

      // Editing each field clears its server error.
      fireEvent.change(yieldInput, { target: { value: '1,23' } });
      await waitFor(() => expect(yieldInput).not.toHaveAttribute('aria-invalid', 'true'));
      fireEvent.change(screen.getByLabelText('thousand-kernel-input'), { target: { value: '4,2' } });
      await waitFor(() => expect(screen.queryByTestId('error-thousand_kernel_weight_g')).not.toBeInTheDocument());
    } finally {
      send.mockRestore();
    }
  });

  it('expands a collapsed supplier entry with an invalid germination rate and focuses it on save (#2805)', async () => {
    supplierListMock.mockResolvedValueOnce({
      data: { results: [{ id: 10, name: 'Bingenheimer' }, { id: 11, name: 'Dreschflegel' }] },
    });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData" hasExternalChanges
        crop={{
          ...CROP_A,
          supplier_data: [
            { id: 1, supplier_id: 10, supplier_name: 'Bingenheimer', package_currency: 'EUR', packaging_sizes: [] },
            { id: 2, supplier_id: 11, supplier_name: 'Dreschflegel', germination_rate: 120, packaging_sizes: [] },
          ],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    const [, second] = await screen.findAllByTestId('crop-supplier-data-row');
    const secondToggle = within(within(second).getByRole('heading', { level: 3 })).getByRole('button');
    expect(secondToggle).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(within(second).getByRole('heading', { level: 3 })).toHaveTextContent('Dreschflegel'));

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(secondToggle).toHaveAttribute('aria-expanded', 'true');
    const germinationInput = within(second).getByRole('textbox', { name: 'form.germinationRate' });
    expect(germinationInput).toHaveAttribute('aria-invalid', 'true');
    expect(germinationInput).toHaveAccessibleDescription('form.germinationRateError');
    await waitFor(() => expect(germinationInput).toHaveFocus());
  });

  it('starts a new package row blank without an error until submit and flags duplicate priced sizes (#2805)', async () => {
    supplierListMock.mockResolvedValueOnce({ data: { results: [{ id: 10, name: 'Bingenheimer' }] } });
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm section="supplierData"
        crop={{
          ...CROP_A,
          supplier_data: [{
            id: 5,
            supplier_id: 10,
            supplier_name: 'Bingenheimer',
            package_currency: 'EUR',
            packaging_sizes: [{ size_value: 10, size_unit: 'g', price: 3.5 }],
          }],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );

    await screen.findByRole('button', { name: 'form.addSeedPackage' });
    fireEvent.click(screen.getByRole('button', { name: 'form.addSeedPackage' }));
    const amounts = screen.getAllByRole('textbox', { name: 'form.seedAmountLabel' });
    expect(amounts).toHaveLength(2);
    expect(amounts[1]).toHaveValue('');
    expect(amounts[1]).not.toHaveAttribute('aria-invalid', 'true');

    // Submitting with the empty row explains the missing positive amount and does not save.
    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(amounts[1]).toHaveAttribute('aria-invalid', 'true');
    expect(amounts[1]).toHaveAccessibleDescription('form.seedRateValueRequired');

    // Entering the same size & unit as the priced 10 g package flags duplicate on both rows.
    fireEvent.change(amounts[1], { target: { value: '10' } });
    expect(amounts[0]).toHaveAttribute('aria-invalid', 'true');
    expect(amounts[1]).toHaveAttribute('aria-invalid', 'true');
    expect(amounts[1]).toHaveAccessibleDescription('form.offerPackageSizeDuplicate');

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    expect(onSave).not.toHaveBeenCalled();

    // Changing the duplicate to a distinct amount clears the error and saves cleanly.
    fireEvent.change(amounts[1], { target: { value: '25' } });
    expect(amounts[0]).not.toHaveAttribute('aria-invalid', 'true');
    expect(amounts[1]).not.toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      supplier_data: [expect.objectContaining({
        packaging_sizes: [
          expect.objectContaining({ size_value: 10, size_unit: 'g', price: 3.5 }),
          expect.objectContaining({ size_value: 25, size_unit: 'g' }),
        ],
      })],
    }), undefined));
  });

  it('saves a neighbour name typed in the library form as the species group while the field has focus (#2933)', async () => {
    const species = vi.spyOn(cropSpeciesAPI, 'list').mockResolvedValue({ data: { results: [{
      id: 90, name: 'Lauch', display_name: 'Lauch', family: '', is_species_group: true,
    }] } } as unknown as Awaited<ReturnType<typeof cropSpeciesAPI.list>>);
    const families = vi.spyOn(plantFamilyAPI, 'list')
      .mockResolvedValue({ data: [] } as unknown as Awaited<ReturnType<typeof plantFamilyAPI.list>>);
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm crop={{ ...CROP_A, id: 10, variety: '', crop_species: 7 }} variant="publicLibrary" onSave={onSave} onCancel={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'companions.form.addGood' }));
    const input = screen.getByRole('combobox', { name: /companions\.form\.neighbor/ });
    fireEvent.mouseDown(input);
    await screen.findByRole('option', { name: 'companions.speciesGroupLabel' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Lauch' } });

    fireEvent.keyDown(input, { key: 's', ctrlKey: true });

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.anything(), undefined, [
      expect.objectContaining({ target: expect.objectContaining({ type: 'species', speciesId: 90 }) }),
    ]));
    species.mockRestore();
    families.mockRestore();
  });

  describe('CropForm growing methods (#2912)', () => {
    const ONION: Crop = {
      id: 5, name: 'Zwiebel', variety: '', cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'], growth_duration_days: 100, harvest_duration_days: 10,
      growing_methods: [
        { id: 51, name: 'Saatzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 140,
          harvest_duration_days: null, propagation_duration_days: null, row_spacing_cm: 25,
          distance_within_row_cm: null, timing_windows: [] },
        { id: 52, name: 'Perlzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 80,
          harvest_duration_days: null, propagation_duration_days: null, row_spacing_cm: null,
          distance_within_row_cm: null, timing_windows: [] },
      ],
    };
    const card = (name: string) => screen.getByRole('group', { name });
    const save = async (onSave: ReturnType<typeof vi.fn>) => {
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      return onSave.mock.calls[0][0] as Crop;
    };

    it('shows only the add button for a crop without methods and never writes them', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={{ ...ONION, growing_methods: [] }} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      expect(screen.queryByText('growingMethods.sectionTitle')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'growingMethods.add' })).toBeVisible();

      fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '30' } });
      expect(await save(onSave)).not.toHaveProperty('growing_methods');
    });

    it('adds a method with its own values and windows', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={{ ...ONION, growing_methods: [] }} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: 'growingMethods.add' }));
      const name = within(screen.getByTestId('growing-method-card')).getByRole('textbox', { name: 'form.name' });
      expect(name).toHaveFocus();
      fireEvent.change(name, { target: { value: 'Winterzwiebel' } });
      const method = card('Winterzwiebel');
      fireEvent.change(within(method).getByRole('spinbutton', { name: 'form.growthDurationDays' }), { target: { value: '270' } });
      expect(within(method).getByRole('spinbutton', { name: 'form.harvestDurationDays' })).toHaveAttribute('placeholder', 'growingMethods.cropValue');
      const sowing = within(method).getByRole('group', { name: 'timingWindows.kinds.direct_sowing' });
      expect(within(method).queryByRole('group', { name: 'timingWindows.kinds.planting' })).not.toBeInTheDocument();
      fireEvent.click(within(sowing).getByRole('button', { name: /common:actions\.add/ }));
      fireEvent.change(within(sowing).getByLabelText('timingWindows.from: timingWindows.decade'), { target: { value: 'early' } });
      fireEvent.change(within(sowing).getByLabelText('timingWindows.from: timingWindows.month'), { target: { value: '8' } });
      fireEvent.change(within(sowing).getByLabelText('timingWindows.to: timingWindows.decade'), { target: { value: 'late' } });
      fireEvent.change(within(sowing).getByLabelText('timingWindows.to: timingWindows.month'), { target: { value: '9' } });

      expect((await save(onSave)).growing_methods).toEqual([expect.objectContaining({
        name: 'Winterzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 270,
        timing_windows: [expect.objectContaining({ kind: 'direct_sowing', start_month: 8, end_month: 9 })],
      })]);
    });

    it('reorders and removes methods and keeps the ids of the others', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={ONION} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      expect(screen.getByText('growingMethods.sectionTitle')).toBeVisible();
      fireEvent.click(screen.getAllByRole('button', { name: 'growingMethods.moveDown' })[0]);
      expect(screen.getAllByTestId('growing-method-card')
        .map(card => (within(card).getByRole('textbox', { name: 'form.name' }) as HTMLInputElement).value))
        .toEqual(['Perlzwiebel', 'Saatzwiebel']);
      fireEvent.click(within(card('Saatzwiebel')).getByRole('button', { name: 'growingMethods.remove' }));
      expect(screen.getByRole('button', { name: 'growingMethods.add' })).toHaveFocus();

      expect((await save(onSave)).growing_methods).toEqual([
        expect.objectContaining({ id: 52, name: 'Perlzwiebel' }),
      ]);
    });

    it('keeps the keyboard focus on a method moved to the first or last place', () => {
      const third = { ...ONION.growing_methods![1], id: 53, name: 'Lauchzwiebel' };
      render(<CropForm crop={{ ...ONION, growing_methods: [...ONION.growing_methods!, third] }} formKind="crop"
        onSave={vi.fn()} onCancel={vi.fn()} />);
      const cards = () => screen.getAllByTestId('growing-method-card');
      const middleDown = within(cards()[1]).getByRole('button', { name: 'growingMethods.moveDown' });
      middleDown.focus();
      fireEvent.click(middleDown);
      // The moved method is last: its down arrow is disabled, so its up arrow takes the focus.
      expect(within(cards()[2]).getByRole('textbox', { name: 'form.name' })).toHaveValue('Perlzwiebel');
      expect(within(cards()[2]).getByRole('button', { name: 'growingMethods.moveUp' })).toHaveFocus();

      const middleUp = within(cards()[1]).getByRole('button', { name: 'growingMethods.moveUp' });
      middleUp.focus();
      fireEvent.click(middleUp);
      expect(within(cards()[0]).getByRole('textbox', { name: 'form.name' })).toHaveValue('Lauchzwiebel');
      expect(within(cards()[0]).getByRole('button', { name: 'growingMethods.moveDown' })).toHaveFocus();
    });

    it('does not write unchanged methods', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={ONION} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '30' } });
      expect(await save(onSave)).not.toHaveProperty('growing_methods');
    });

    it('refuses a missing or duplicate name at the method', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={ONION} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      fireEvent.change(within(card('Perlzwiebel')).getByRole('textbox', { name: 'form.name' }), {
        target: { value: ' saatzwiebel ' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'growingMethods.add' }));
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      expect(await screen.findByText('growingMethods.errors.nameDuplicate')).toBeVisible();
      expect(screen.getByText('growingMethods.errors.nameRequired')).toBeVisible();
      expect(onSave).not.toHaveBeenCalled();
    });

    it('shows a rejected method value at the method, not at the crop', async () => {
      const onSave = vi.fn().mockRejectedValue({
        isAxiosError: true,
        response: { status: 400, data: {
          growing_methods: { 1: { name: ['This field may not be blank.'] } },
          code: 'validation_error',
          field_errors: { growing_methods: { 1: { name: [{ code: 'blank' }] } } },
        } },
      });
      render(<CropForm crop={ONION} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);
      fireEvent.change(within(card('Perlzwiebel')).getByRole('spinbutton', { name: 'form.growthDurationDays' }), {
        target: { value: '90' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      const method = card('Perlzwiebel');
      expect(await within(method).findByText('crops:growingMethods.errors.nameRequired')).toBeVisible();
      expect(screen.getAllByText('crops:growingMethods.errors.nameRequired')).toHaveLength(1);
    });

    it('shows the inherited methods of a linked Sorte read-only and never writes them', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      const sorte: Crop = {
        id: 6, name: 'Zwiebel', variety: 'Rote', crop_species: 9, cultivation_types: ['direct_sowing'],
        growing_methods: [],
        effective_growing_methods: ONION.growing_methods!.map(method => ({ ...method, id: method.id!, inherited: true })),
      };
      render(<CropForm crop={sorte} formKind="variety" onSave={onSave} onCancel={vi.fn()} />);
      const inherited = screen.getByTestId('inherited-growing-methods');
      expect(within(inherited).getByText(/Saatzwiebel/)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'growingMethods.add' })).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('row-spacing-input'), { target: { value: '30' } });
      expect(await save(onSave)).not.toHaveProperty('growing_methods');
    });
  });
});
