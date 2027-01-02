import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CropForm } from '../crops/CropForm';
import type { Crop } from '../api/types';
import { buildCropSavePayload } from '../pages/cropsSaveUtils';
import { buildPublicCropEditChanges } from '../crops/publicCropFormAdapter';
import { testMeasurements } from './helpers/measurements';

import { openCropFormSectionByTitle } from './helpers/cropFormSections';
vi.mock('../i18n', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: 'de' },
  }),
}));

const { cropDuplicateCheckMock, publicCropListMock, supplierListMock } = vi.hoisted(() => ({
  cropDuplicateCheckMock: vi.fn().mockResolvedValue({ data: { exists: false } }),
  publicCropListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
  supplierListMock: vi.fn().mockResolvedValue({ data: { results: [] } }),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropCompanionAPI: { list: vi.fn().mockResolvedValue({ data: [] }) },
    cropAPI: {
      ...actual.cropAPI,
      duplicateCheck: cropDuplicateCheckMock,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: publicCropListMock,
    },
    plantFamilyAPI: {
      list: vi.fn().mockResolvedValue({
        data: [
          { botanical_name: 'Apiaceae', display_name: 'Carrot family', translations: { en: 'Carrot family' }, default_rotation_break_years: 3 },
          { botanical_name: 'Asteraceae', display_name: 'Daisy family', translations: { en: 'Daisy family' }, default_rotation_break_years: 2 },
        ],
      }),
    },
    supplierAPI: {
      list: supplierListMock,
      listAll: async () => (await supplierListMock()).data,
    },
  };
});

const SPECIES_CROP: Crop = {
  id: 1,
  name: 'Karotte',
  variety: '',
  crop_family: 'Apiaceae',
  nutrient_demand: 'medium',
  row_spacing_cm: 30,
};

// A species-linked pair: the general Kultur plus a Sorte that overrides nothing,
// so the API reports every value as resolved from the Kultur
// (see CropSerializer.effective_values).
const LINKED_SPECIES_CROP: Crop = {
  id: 3,
  name: 'Pastinake',
  variety: '',
  crop_species: 7,
  crop_family: 'Apiaceae',
  nutrient_demand: 'medium',
  row_spacing_cm: 30,
};

const INHERITING_VARIETY_CROP: Crop = {
  id: 4,
  name: 'Pastinake',
  variety: 'Halblange',
  crop_species: 7,
  general_crop: LINKED_SPECIES_CROP.id,
  inherited_fields: ['crop_family', 'nutrient_demand', 'row_spacing_cm'],
  effective_values: {
    crop_family: 'Apiaceae',
    nutrient_demand: 'medium',
    row_spacing_cm: 30,
  },
};

const VARIETY_CROP: Crop = {
  id: 2,
  name: 'Karotte',
  variety: 'Nantaise',
  crop_family: 'Asteraceae',
  nutrient_demand: 'medium',
  row_spacing_cm: 40,
};

// The variety highlight paints the outlined input's own background.
const backgroundOf = (input: HTMLElement): string => {
  const root = input.closest('.MuiOutlinedInput-root');
  if (!root) throw new Error('outlined input root not found');
  return window.getComputedStyle(root).backgroundColor;
};

describe('CropForm variety override highlighting', () => {
  beforeEach(() => {
    cropDuplicateCheckMock.mockClear();
    publicCropListMock.mockClear();
    supplierListMock.mockClear();
    supplierListMock.mockResolvedValue({ data: { results: [] } });
  });

  it('shows the legend and highlights only fields that override the species crop, without hover tooltips', async () => {
    const user = userEvent.setup({ delay: null });

    render(
      <CropForm
        crop={VARIETY_CROP}
        crops={[SPECIES_CROP, VARIETY_CROP]}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    expect(screen.getByText('hierarchy.ownValueLegendSample')).toBeInTheDocument();

    const cropFamilyField = screen.getByLabelText('form.cropFamily');
    const rowSpacingField = screen.getByLabelText('form.rowSpacingCm');
    const nutrientDemandLabel = screen.getAllByText('form.nutrientDemand').find((el) => el.tagName === 'LABEL');
    const nutrientDemandFormControl = nutrientDemandLabel?.closest('.MuiFormControl-root');
    if (!nutrientDemandFormControl) {
      throw new Error('nutrient demand FormControl not found');
    }
    const nutrientDemandField = within(nutrientDemandFormControl as HTMLElement).getByRole('combobox');

    // Overridden fields (family 'Asteraceae', row spacing 40) carry the
    // highlight; the inherited nutrient demand does not.
    const highlight = backgroundOf(cropFamilyField);
    expect(highlight).not.toBe(backgroundOf(nutrientDemandField));
    expect(backgroundOf(rowSpacingField)).toBe(highlight);

    // Neither an overridden nor an inherited field explains itself on hover.
    for (const field of [cropFamilyField, rowSpacingField, nutrientDemandField]) {
      await user.hover(field);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  }, 20000);

  it('does not show the legend or any override tooltip when editing a species-level crop', async () => {
    render(
      <CropForm
        crop={SPECIES_CROP}
        crops={[SPECIES_CROP, VARIETY_CROP]}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    expect(screen.queryByText('hierarchy.ownValueLegendSample')).not.toBeInTheDocument();
  });

  it('does not show the legend when no crops list is provided (e.g. public library form)', async () => {
    render(
      <CropForm
        crop={VARIETY_CROP}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    expect(screen.queryByText('hierarchy.ownValueLegendSample')).not.toBeInTheDocument();
  });

  it('shows the general crop value in a field the variety does not override, without highlighting it', async () => {
    const user = userEvent.setup({ delay: null });

    render(
      <CropForm
        crop={INHERITING_VARIETY_CROP}
        crops={[LINKED_SPECIES_CROP, INHERITING_VARIETY_CROP]}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    // A non-invariant inherited field (row spacing) still shows the Kultur's
    // value as a real field value (no placeholder), without the highlight.
    const rowSpacingField = screen.getByLabelText('form.rowSpacingCm');
    expect(rowSpacingField).toHaveValue(30);
    expect(rowSpacingField).not.toHaveAttribute('placeholder', '30');
    expect(rowSpacingField).toBeEnabled();
    expect(backgroundOf(rowSpacingField)).toBe(backgroundOf(screen.getByLabelText('form.distanceWithinRowCm')));

    await user.click(rowSpacingField);
    await user.hover(rowSpacingField);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  }, 20000);

  it('renders the species-invariant fields read-only for a species-linked Sorte', async () => {
    render(
      <CropForm
        crop={INHERITING_VARIETY_CROP}
        crops={[LINKED_SPECIES_CROP, INHERITING_VARIETY_CROP]}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    const cropFamilyField = screen.getByLabelText('form.cropFamily');
    await waitFor(() => expect(cropFamilyField).toHaveValue('Apiaceae'));
    expect(cropFamilyField).toBeDisabled();
    expect(screen.getByLabelText('form.rotationBreakYears')).toBeDisabled();
    expect(screen.getByRole('button', { description: 'form.cropRotationInheritedTooltip' })).toBeEnabled();
  }, 20000);

  it('does not turn a displayed inherited value into an own override on save', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm
        crop={INHERITING_VARIETY_CROP}
        crops={[LINKED_SPECIES_CROP, INHERITING_VARIETY_CROP]}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    // Set an own value in a field the Kultur does not supply, so the form is
    // dirty and actually submits.
    fireEvent.change(screen.getByLabelText('form.propagationDurationDays'), { target: { value: '14' } });
    const saveButton = screen.getByRole('button', { name: 'form.save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({
      propagation_duration_days: 14,
      crop_family: null,
      nutrient_demand: '',
      row_spacing_cm: undefined,
    }));
  });

  it('keeps an inherited list field a list when it stays inherited on save (#905)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const variety: Crop = {
      ...INHERITING_VARIETY_CROP,
      inherited_fields: [...(INHERITING_VARIETY_CROP.inherited_fields ?? []), 'tags'],
      effective_values: { ...INHERITING_VARIETY_CROP.effective_values, tags: ['Wurzelgemüse'] },
    };

    render(
      <CropForm
        crop={variety}
        crops={[LINKED_SPECIES_CROP, variety]}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
    fireEvent.change(screen.getByLabelText('form.propagationDurationDays'), { target: { value: '14' } });
    const saveButton = screen.getByRole('button', { name: 'form.save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].tags).toEqual([]);
  });

  it.each(['project', 'publicLibrary'] as const)('keeps a variety’s explicitly selected light choices when they equal the culture (%s)', async (variant) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const light: Crop['light_requirement'] = ['full_sun', 'partial_shade'];
    const general = { ...LINKED_SPECIES_CROP, light_requirement: light };
    const variety: Crop = {
      ...INHERITING_VARIETY_CROP,
      inherited_fields: [...(INHERITING_VARIETY_CROP.inherited_fields ?? []), 'light_requirement'],
      effective_values: { ...INHERITING_VARIETY_CROP.effective_values, light_requirement: light },
    };
    render(<CropForm crop={variety} crops={[general, variety]} variant={variant} onSave={onSave} onCancel={() => {}} />);

    const field = screen.getByRole('combobox', { name: 'siteHealth.fields.light_requirement' });
    expect(field).toHaveAccessibleDescription('siteHealth.inheritedLight');
    fireEvent.mouseDown(field);
    fireEvent.click(screen.getByRole('option', { name: 'siteHealth.values.light_requirement.full_sun' }));
    fireEvent.click(screen.getByRole('option', { name: 'siteHealth.values.light_requirement.partial_shade' }));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    const save = await screen.findByRole('button', { name: variant === 'project' ? 'form.save' : 'library.page.edit.updateLibrary' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].light_requirement).toEqual(light);
  });

  describe('cultivation type and safety margin inherited by a variety', () => {
    const DIRECT_SOWN_GENERAL: Crop = {
      ...LINKED_SPECIES_CROP,
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'],
      sowing_calculation_safety_percent: 15,
    };
    const DIRECT_SOWN_VARIETY: Crop = {
      ...INHERITING_VARIETY_CROP,
      cultivation_type: '',
      cultivation_types: [],
      sowing_calculation_safety_percent: undefined,
      inherited_fields: ['cultivation_type', 'cultivation_types', 'sowing_calculation_safety_percent'],
      effective_values: {
        cultivation_type: 'direct_sowing',
        cultivation_types: ['direct_sowing'],
        sowing_calculation_safety_percent: 15,
      },
    };

    const saveAfterChangingGrowthDuration = async (onSave: ReturnType<typeof vi.fn>) => {
      render(
        <CropForm
          crop={DIRECT_SOWN_VARIETY}
          crops={[DIRECT_SOWN_GENERAL, DIRECT_SOWN_VARIETY]}
          onSave={onSave}
          onCancel={() => {}}
        />
      );
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
      fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '70' } });
      const saveButton = screen.getByRole('button', { name: 'form.save' });
      await waitFor(() => expect(saveButton).toBeEnabled());
      fireEvent.click(saveButton);
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    };

    it('keeps cultivation types and safety margin inheriting on a form save (#2664)', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      await saveAfterChangingGrowthDuration(onSave);

      const payload = buildCropSavePayload(onSave.mock.calls[0][0]);
      expect(payload).toMatchObject({ growth_duration_direct_sowing_days: 70, cultivation_type: '', cultivation_types: [] });
      expect(payload.sowing_calculation_safety_percent ?? null).toBeNull();
    });

    it('stores a chosen cultivation type as the variety\'s own value', async () => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(
        <CropForm
          crop={DIRECT_SOWN_VARIETY}
          crops={[DIRECT_SOWN_GENERAL, DIRECT_SOWN_VARIETY]}
          onSave={onSave}
          onCancel={() => {}}
        />
      );
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'form.cultivationType' }));
      fireEvent.click(screen.getByRole('option', { name: 'form.cultivationTypePreCultivation' }));
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
      const saveButton = await screen.findByRole('button', { name: 'form.save' });
      await waitFor(() => expect(saveButton).toBeEnabled());
      fireEvent.click(saveButton);
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

      const payload = buildCropSavePayload(onSave.mock.calls[0][0]);
      expect(payload.cultivation_types).toEqual(['direct_sowing', 'pre_cultivation']);
    });
  });

  describe('emptied durations (#3508)', () => {
    const DURATION_LABELS = {
      growth_duration_pre_cultivation_days: 'form.growthDurationDays',
      harvest_duration_days: 'form.harvestDurationDays',
      propagation_duration_days: 'form.propagationDurationDays',
    } as const;
    const DURATION_FIELDS = Object.keys(DURATION_LABELS) as (keyof typeof DURATION_LABELS)[];
    const GENERAL: Crop = {
      ...LINKED_SPECIES_CROP,
      growth_duration_pre_cultivation_days: 40,
      harvest_duration_days: 40,
      propagation_duration_days: 20,
    };
    const VARIETY: Crop = {
      ...INHERITING_VARIETY_CROP,
      growth_duration_pre_cultivation_days: 90,
      harvest_duration_days: 50,
      propagation_duration_days: 30,
    };

    const emptyAndSave = async (crop: Crop, typed: Partial<Record<keyof typeof DURATION_LABELS, string>>) => {
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(
        <CropForm
          crop={crop}
          crops={[GENERAL, VARIETY]}
          formKind={crop.variety ? 'variety' : 'crop'}
          onSave={onSave}
          onCancel={() => {}}
        />
      );
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
      for (const field of DURATION_FIELDS) {
        const value = typed[field];
        if (value === undefined) continue;
        const input = screen.getByLabelText(DURATION_LABELS[field]);
        fireEvent.change(input, { target: { value } });
        expect(input).toHaveDisplayValue(value);
      }
      fireEvent.click(screen.getByRole('button', { name: 'form.save' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      return JSON.parse(JSON.stringify(buildCropSavePayload(onSave.mock.calls[0][0]))) as Record<string, unknown>;
    };

    it.each([
      ['variety', VARIETY],
      ['crop', GENERAL],
    ])('keeps the fields of a %s blank and saves them as not set', async (_name, crop) => {
      const payload = await emptyAndSave(crop, {
        growth_duration_pre_cultivation_days: '', harvest_duration_days: '', propagation_duration_days: '',
      });

      expect(payload).toMatchObject({
        growth_duration_pre_cultivation_days: null, harvest_duration_days: null, propagation_duration_days: null,
      });
    });

    it('drops the own-value highlight of an emptied field', async () => {
      render(<CropForm crop={VARIETY} crops={[GENERAL, VARIETY]} onSave={vi.fn()} onCancel={() => {}} />);
      const growth = screen.getByLabelText('form.growthDurationDays');
      const harvest = screen.getByLabelText('form.harvestDurationDays');
      const highlight = backgroundOf(harvest);
      expect(backgroundOf(growth)).toBe(highlight);

      fireEvent.change(growth, { target: { value: '' } });

      expect(backgroundOf(growth)).not.toBe(highlight);
    });

    it('keeps a typed 0 as the variety\'s own value', async () => {
      const payload = await emptyAndSave(VARIETY, { harvest_duration_days: '0' });

      expect(payload.harvest_duration_days).toBe(0);
    });

    it('removes the growth duration from a library entry instead of publishing 0', async () => {
      const entry: Crop = { id: 9, name: 'Karotte', variety: '', growth_duration_pre_cultivation_days: 80 };
      const onSave = vi.fn().mockResolvedValue(undefined);
      render(<CropForm crop={entry} variant="publicLibrary" onSave={onSave} onCancel={() => {}} />);
      fireEvent.change(screen.getByLabelText('form.growthDurationDays'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'library.page.edit.updateLibrary' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

      expect(buildPublicCropEditChanges(entry, onSave.mock.calls[0][0], 1, testMeasurements()))
        .toEqual({ growth_duration_pre_cultivation_days: null });
    });
  });

  it('keeps an edited non-invariant inherited field as the variety\'s own value', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <CropForm
        crop={INHERITING_VARIETY_CROP}
        crops={[LINKED_SPECIES_CROP, INHERITING_VARIETY_CROP]}
        onSave={onSave}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    fireEvent.change(screen.getByLabelText('form.rowSpacingCm'), { target: { value: '55' } });
    const saveButton = screen.getByRole('button', { name: 'form.save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({ row_spacing_cm: 55 }));
  });
});

describe('CropForm section order', () => {
  const SECTION_HEADINGS = [
    'form.generalInfoSectionTitle',
    'form.sectionTiming',
    'form.sectionPlanting',
    'form.sectionYield',
    'form.seedRateSectionTitle',
    'form.moreDetailsSectionTitle',
    'form.sectionCropRotation',
    'timingWindows.sectionTitle',
    'germination.title',
    'siteHealth.title',
    'companions.title',
    'form.displayColor',
    'form.notes',
  ];

  const renderedSectionHeadings = (): string[] => screen.getAllByRole('heading', { level: 6 })
    .map((heading) => heading.textContent ?? '')
    .filter((text) => SECTION_HEADINGS.includes(text));

  it.each([
    ['variety', VARIETY_CROP],
    ['crop', SPECIES_CROP],
  ] as const)('shows the same section order in the %s form', async (formKind, crop) => {
    render(
      <CropForm
        crop={crop}
        crops={[SPECIES_CROP, VARIETY_CROP]}
        formKind={formKind}
        onEditCompanions={vi.fn()}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
    expect(renderedSectionHeadings()).toEqual(SECTION_HEADINGS);
  });

  it.each([
    ['create', undefined],
    ['edit', VARIETY_CROP],
  ] as const)('places all three durations in Time planning in the %s form', async (_mode, crop) => {
    render(
      <CropForm
        crop={crop}
        formKind={crop ? 'variety' : 'crop'}
        crops={[SPECIES_CROP, VARIETY_CROP]}
        onSave={vi.fn().mockResolvedValue(undefined)}
        onCancel={() => {}}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
    openCropFormSectionByTitle('germination.title');
    const ordered = [
      screen.getByRole('heading', { name: 'form.sectionTiming' }),
      screen.getByRole('combobox', { name: 'form.cultivationType' }),
      screen.getByLabelText('form.propagationDurationDays'),
      screen.getByLabelText('form.growthDurationDays'),
      screen.getByLabelText('form.harvestDurationDays'),
      screen.getByRole('heading', { name: 'form.sectionPlanting' }),
      screen.getByRole('heading', { name: 'germination.title' }),
      screen.getByRole('combobox', { name: 'germination.fields.germination_temperature_requirement' }),
      screen.getByRole('combobox', { name: 'germination.fields.germination_light_requirement' }),
      screen.getByLabelText('germination.fields.germination_pretreatment'),
    ];
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index - 1].compareDocumentPosition(ordered[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByText('form.sectionHarvest')).not.toBeInTheDocument();
  });

  it.each([
    ['crop', undefined, ''],
    ['crop', { ...SPECIES_CROP, life_cycle: 'annual' }, ''],
    ['variety', INHERITING_VARIETY_CROP, ''],
    ['variety', { ...INHERITING_VARIETY_CROP, life_cycle: 'perennial', estimated_canopy_diameter_m: '4.75' }, '4,75'],
  ] as const)('shows the optional canopy in the project %s form', (formKind, crop, expectedValue) => {
    const parent = { ...LINKED_SPECIES_CROP, estimated_canopy_diameter_m: '3.50' };
    render(<CropForm crop={crop} formKind={formKind} crops={[parent]} onSave={vi.fn()} onCancel={vi.fn()} />);

    openCropFormSectionByTitle('form.moreDetailsSectionTitle');
    const canopy = screen.getByRole('textbox', { name: 'form.canopyDiameter' });
    expect(canopy).not.toBeRequired();
    expect(canopy).toHaveValue(expectedValue);
    if (formKind === 'variety') expect(canopy).toHaveAttribute('placeholder', '3,5');
    expect(screen.getAllByLabelText('form.canopyDiameter')).toHaveLength(1);
  });

  it('keeps the public library editor limited to its supported spacing fields', () => {
    render(<CropForm crop={SPECIES_CROP} variant="publicLibrary" onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByLabelText('form.sowingDepthMaxCm')).toBeInTheDocument();
    expect(screen.queryByLabelText('form.canopyDiameter')).not.toBeInTheDocument();
  });

  it('saves the existing propagation duration after switching to direct sowing only', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const crop: Crop = {
      ...SPECIES_CROP,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      growth_duration_pre_cultivation_days: 60,
      propagation_duration_days: 28,
    };
    render(<CropForm crop={crop} crops={[crop]} formKind="crop" onSave={onSave} onCancel={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
    const propagation = screen.getByLabelText('form.propagationDurationDays');
    expect(propagation).toBeEnabled();
    expect(propagation).toHaveValue(28);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'form.cultivationType' }));
    fireEvent.click(screen.getByRole('option', { name: 'form.cultivationTypeDirectSowing' }));
    fireEvent.click(screen.getByRole('option', { name: 'form.cultivationTypePreCultivation' }));
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(propagation).toBeDisabled();
    expect(propagation).toHaveValue(28);

    const save = await screen.findByRole('button', { name: 'form.save' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'], propagation_duration_days: 28,
    });
  });

  it('shows inherited values on a species-less variety, keeps taxonomy editable, and saves without copying inherited values (#3387)', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const general: Crop = {
      id: 30,
      name: 'Mangold',
      variety: '',
      crop_species: null,
      crop_family: 'Apiaceae',
      nutrient_demand: 'medium',
      rotation_break_years: 3,
      row_spacing_cm: 35,
      growth_duration_direct_sowing_days: 50,
      harvest_duration_days: 30,
      cultivation_types: ['direct_sowing'],
      cultivation_type: 'direct_sowing',
    };
    const variety: Crop = {
      id: 31,
      name: 'Mangold',
      variety: 'Bright Lights',
      crop_species: null,
      general_crop: general.id,
      crop_family: 'Asteraceae',
      nutrient_demand: '',
      rotation_break_years: null,
      row_spacing_cm: undefined,
      growth_duration_direct_sowing_days: undefined,
      harvest_duration_days: undefined,
      cultivation_types: [],
      inherited_fields: [
        'nutrient_demand',
        'rotation_break_years',
        'row_spacing_cm',
        'growth_duration_direct_sowing_days',
        'harvest_duration_days',
        'cultivation_types',
      ],
      effective_values: {
        crop_family: 'Asteraceae',
        nutrient_demand: 'medium',
        rotation_break_years: 3,
        row_spacing_cm: 35,
        growth_duration_direct_sowing_days: 50,
        harvest_duration_days: 30,
        cultivation_types: ['direct_sowing'],
      },
    };

    render(
      <CropForm
        crop={variety}
        crops={[general, variety]}
        onSave={onSave}
        onCancel={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    // Inherited values display like a species-linked variety.
    expect(screen.getByLabelText('form.rowSpacingCm')).toHaveValue(35);
    expect(screen.getByLabelText('form.growthDurationDays')).toHaveValue(50);
    expect(screen.getByLabelText('form.harvestDurationDays')).toHaveValue(30);

    // Without a crop species, crop family and rotation break stay editable (own value wins).
    const cropFamilyField = screen.getByLabelText('form.cropFamily');
    await waitFor(() => expect(cropFamilyField).toHaveValue('Asteraceae'));
    expect(cropFamilyField).toBeEnabled();
    expect(screen.getByLabelText('form.rotationBreakYears', { selector: 'input' })).toBeEnabled();

    // Edit an unrelated own field and save: inherited values must not be stored as own values,
    // and empty cultivation_types must stay [] instead of defaulting to pre_cultivation.
    fireEvent.change(screen.getByLabelText('form.distanceWithinRowCm'), { target: { value: '25' } });
    const saveButton = screen.getByRole('button', { name: 'form.save' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0];
    expect(saved).toMatchObject({
      distance_within_row_cm: 25,
      crop_family: 'Asteraceae',
      nutrient_demand: '',
      rotation_break_years: null,
      row_spacing_cm: undefined,
      growth_duration_direct_sowing_days: null,
      harvest_duration_days: undefined,
      cultivation_types: [],
    });

    const apiPayload = buildCropSavePayload(saved);
    expect(apiPayload.cultivation_types).toEqual([]);
  }, 20000);
});

describe('CropForm optional sections (#3327)', () => {
  const toggle = (title: string): HTMLElement => screen.getByRole('button', { name: title });
  const OPTIONAL_SECTIONS = [
    'form.moreDetailsSectionTitle',
    'form.sectionCropRotation',
    'timingWindows.sectionTitle',
    'germination.title',
    'siteHealth.title',
    'form.notes',
  ];
  const GERMINATING_CROP: Crop = {
    id: 5,
    name: 'Feldsalat',
    germination_temperature_min_c: 5,
  };

  const renderForm = (crop?: Crop, props: Partial<Parameters<typeof CropForm>[0]> = {}) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<CropForm crop={crop} onSave={onSave} onCancel={() => {}} {...props} />);
    return onSave;
  };

  it('shows the planning values of a new crop and keeps the other sections closed', () => {
    renderForm();

    for (const label of [
      'form.name',
      'form.harvestDurationDays',
      'form.distanceWithinRowCm',
      'form.rowSpacingCm',
      'form.expectedYield',
    ]) {
      expect(screen.getByLabelText(new RegExp(`^${label.replace('.', '\\.')}`))).toBeVisible();
    }
    for (const title of OPTIONAL_SECTIONS) {
      expect(toggle(title)).toHaveAttribute('aria-expanded', 'false');
    }
    expect(screen.queryByRole('combobox', { name: 'form.cropFamily' })).not.toBeInTheDocument();
  });

  it('opens the section that holds values and no other', () => {
    renderForm(GERMINATING_CROP);

    expect(toggle('germination.title')).toHaveAttribute('aria-expanded', 'true');
    for (const title of OPTIONAL_SECTIONS.filter((name) => name !== 'germination.title')) {
      expect(toggle(title)).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it('opens a section for values a variety inherits from its crop', () => {
    renderForm(INHERITING_VARIETY_CROP, { crops: [LINKED_SPECIES_CROP, INHERITING_VARIETY_CROP] });

    expect(toggle('form.sectionCropRotation')).toHaveAttribute('aria-expanded', 'true');
    expect(toggle('germination.title')).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the colour closed for a crop, whose colour is assigned automatically', () => {
    renderForm({ ...SPECIES_CROP, display_color: '#336699' }, { formKind: 'crop' });

    expect(toggle('form.displayColor')).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps a section open when its last value is deleted and lets the keyboard close it', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm(GERMINATING_CROP);
    const section = toggle('germination.title');
    const temperature = screen.getByDisplayValue('5');
    // The dialog's initial focus would otherwise take the keyboard away later.
    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());

    await user.clear(temperature);
    expect(section).toHaveAttribute('aria-expanded', 'true');

    section.focus();
    await user.keyboard('{Enter}');
    expect(section).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard(' ');
    expect(section).toHaveAttribute('aria-expanded', 'true');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('opens the section of a linked field and focuses it', async () => {
    renderForm(GERMINATING_CROP, { demandFocus: 'crop_family' });

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'form.cropFamily' })).toHaveFocus());
    expect(toggle('form.sectionCropRotation')).toHaveAttribute('aria-expanded', 'true');
  });

  it('opens a closed section holding an error on submit', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm({ ...SPECIES_CROP, rotation_break_years: 3 }, { formKind: 'crop' });
    const section = toggle('form.sectionCropRotation');
    const rotationBreak = screen.getByRole('textbox', { name: /^form\.rotationBreakYears/ });

    await user.clear(rotationBreak);
    await user.type(rotationBreak, '1.5');
    await user.click(section);
    expect(section).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: /^form\.(save|create)/ }));

    await waitFor(() => expect(rotationBreak).toHaveFocus());
    expect(section).toHaveAttribute('aria-expanded', 'true');
    expect(onSave).not.toHaveBeenCalled();
  }, 20000);
});

describe('CropForm variety cultivation types (#2705)', () => {
  const GENERAL: Crop = {
    id: 10,
    name: 'Möhre',
    variety: '',
    crop_species: 11,
    cultivation_types: ['pre_cultivation'],
    cultivation_type: 'pre_cultivation',
    growth_duration_pre_cultivation_days: 60,
  };
  const OWN_VARIETY: Crop = {
    id: 12,
    name: 'Möhre',
    variety: 'Nantaise',
    crop_species: 11,
    general_crop: GENERAL.id,
    cultivation_types: ['direct_sowing'],
    cultivation_type: 'direct_sowing',
    inherited_fields: ['growth_duration_pre_cultivation_days'],
    effective_values: {
      cultivation_types: ['direct_sowing'],
      cultivation_type: 'direct_sowing',
      growth_duration_pre_cultivation_days: 60,
    },
  };
  const INHERITING_VARIETY: Crop = {
    ...OWN_VARIETY,
    cultivation_types: [],
    cultivation_type: '',
    inherited_fields: ['cultivation_types', 'cultivation_type', 'growth_duration_pre_cultivation_days'],
    effective_values: {
      cultivation_types: ['pre_cultivation'],
      cultivation_type: 'pre_cultivation',
      growth_duration_pre_cultivation_days: 60,
    },
  };
  const DIRECT = 'form.cultivationTypeDirectSowing';
  const PLANTING = 'form.cultivationTypePreCultivation';

  const renderForm = (crop: Crop) => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <CropForm crop={crop} crops={[...new Set([GENERAL, crop])]} formKind={crop.variety ? 'variety' : 'crop'}
        onSave={onSave} onCancel={() => {}} />,
    );
    return onSave;
  };
  const typeSelect = () => screen.getByRole('combobox', { name: 'form.cultivationType' });
  const resetButton = () => screen.queryByRole('button', { name: 'hierarchy.useCropValue' });
  const toggleTypes = async (user: ReturnType<typeof userEvent.setup>, ...options: string[]) => {
    await user.click(typeSelect());
    for (const option of options) {
      await user.click(screen.getByRole('option', { name: option }));
    }
    await user.keyboard('{Escape}');
  };
  const savedPayload = async (user: ReturnType<typeof userEvent.setup>, onSave: ReturnType<typeof vi.fn>) => {
    await user.click(screen.getByRole('button', { name: /^form\.save/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    return buildCropSavePayload(onSave.mock.calls[0][0]);
  };

  it.each([
    ['an inheriting variety', INHERITING_VARIETY],
    ['the general crop', GENERAL],
  ])('offers no reset for %s', (_label, crop) => {
    renderForm(crop);

    expect(typeSelect()).toHaveTextContent(PLANTING);
    expect(resetButton()).not.toBeInTheDocument();
  });

  it('resets own types with the keyboard and saves them as inherited', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm(OWN_VARIETY);
    await waitFor(() => expect(screen.getByRole('combobox', { name: /^form\.name/ })).toHaveFocus());
    expect(screen.queryByLabelText(/^form\.growthDurationDays/)).toHaveValue(null);

    resetButton()?.focus();
    await user.keyboard('{Enter}');

    expect(typeSelect()).toHaveTextContent(PLANTING);
    expect(typeSelect()).toHaveFocus();
    expect(resetButton()).not.toBeInTheDocument();
    // The duration shown is the one of the inherited type.
    expect(screen.getByLabelText(/^form\.growthDurationDays/)).toHaveValue(60);

    const payload = await savedPayload(user, onSave);
    expect(payload.cultivation_types).toEqual([]);
    expect(payload.cultivation_type).toBe('');
    expect(payload.growth_duration_pre_cultivation_days).toBeNull();
  }, 20000);

  it('keeps a type chosen after the reset as the variety\'s own', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm(OWN_VARIETY);

    await user.click(resetButton() as HTMLElement);
    await toggleTypes(user, DIRECT);

    expect(resetButton()).toBeInTheDocument();
    const payload = await savedPayload(user, onSave);
    expect(payload.cultivation_types).toEqual(['pre_cultivation', 'direct_sowing']);
  }, 20000);

  it('does not turn an emptied selection into the planting default', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm(INHERITING_VARIETY);

    await toggleTypes(user, PLANTING);
    await user.click(screen.getByRole('button', { name: /^form\.save/ }));

    expect(await screen.findByText('form.cultivationTypeRequired')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    // Restoring the crop's types leaves nothing to save.
    await user.click(resetButton() as HTMLElement);
    expect(typeSelect()).toHaveTextContent(PLANTING);
    expect(resetButton()).not.toBeInTheDocument();
  }, 20000);

  it('saves the reset of own types that equal the crop\'s', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm({ ...OWN_VARIETY, cultivation_types: ['pre_cultivation'], cultivation_type: 'pre_cultivation' });

    await user.click(resetButton() as HTMLElement);

    const payload = await savedPayload(user, onSave);
    expect(payload.cultivation_types).toEqual([]);
    expect(payload.cultivation_type).toBe('');
  }, 20000);

  it('keeps the planting default for a crop without a general crop', async () => {
    const user = userEvent.setup({ delay: null });
    const onSave = renderForm({ ...GENERAL, cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing' });

    await toggleTypes(user, DIRECT);

    const payload = await savedPayload(user, onSave);
    expect(payload.cultivation_types).toEqual(['pre_cultivation']);
  }, 20000);
});
