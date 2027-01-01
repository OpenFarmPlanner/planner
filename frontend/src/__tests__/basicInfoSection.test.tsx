import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BasicInfoSection } from '../crops/sections/BasicInfoSection';
import { CropNamingFields } from '../crops/sections/CropNamingFields';
import { CropRotationSection } from '../crops/sections/CropRotationFields';
import type { ComponentProps, ReactNode } from 'react';
import type { PlantFamily } from '../api/types';

// The sections open and close in CropFormSection, which has tests of its own.
vi.mock('../crops/sections/CropFormSection', () => ({
  CropFormSection: ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
    <section><h6>{title}</h6>{action}{children}</section>
  ),
}));

type SectionProps = ComponentProps<typeof BasicInfoSection>
  & Pick<ComponentProps<typeof CropNamingFields>, 'tagOptions' | 'botanicalNameFallbackHint'>
  & Pick<ComponentProps<typeof CropRotationSection>, 'speciesInvariantFieldsReadOnly'>;

/** The identity, naming and crop-rotation fields, which the crop form places apart. */
function Section(props: SectionProps) {
  return (
    <>
      <BasicInfoSection {...props} />
      <CropNamingFields {...props} />
      <CropRotationSection {...props} onRotationBreakChange={vi.fn()} />
    </>
  );
}

const PLANT_FAMILIES: PlantFamily[] = [
  {
    botanical_name: 'Apiaceae',
    display_name: 'Doldenblütler',
    translations: { de: 'Doldenblütler', en: 'Doldenblütler' },
    default_rotation_break_years: 3,
    is_common: true,
  },
  {
    botanical_name: 'Asteraceae',
    display_name: 'Korbblütler',
    translations: { de: 'Korbblütler', en: 'Korbblütler' },
    default_rotation_break_years: 2,
    is_common: true,
  },
  {
    botanical_name: 'Poaceae',
    display_name: 'Süßgräser',
    translations: { de: 'Süßgräser', en: 'Süßgräser' },
    default_rotation_break_years: null,
    is_common: true,
  },
  {
    botanical_name: 'Aizoaceae',
    display_name: 'Mittagsblumengewächse',
    translations: { de: 'Mittagsblumengewächse', en: 'Ice plant family', nl: 'IJskruidfamilie' },
    default_rotation_break_years: null,
    is_common: true,
  },
  {
    botanical_name: 'Acanthaceae',
    display_name: 'Acanthaceae',
    translations: {},
    default_rotation_break_years: null,
    is_common: false,
  },
  {
    botanical_name: 'Polypodiaceae',
    display_name: 'Tüpfelfarngewächse',
    translations: { de: 'Tüpfelfarngewächse', en: 'Polypody family' },
    default_rotation_break_years: null,
    is_common: false,
  },
];

vi.mock('../api/api', () => ({
  plantFamilyAPI: { list: vi.fn(() => Promise.resolve({ data: PLANT_FAMILIES })) },
}));

// When `t` returns the key, a rendered helper text can be told apart by the
// key and its interpolation values.
const ROTATION_INFO = 'form.fieldInfoAriaLabel:{"field":"form.rotationBreakYears"}';
const HEADING_INFO = 'form.fieldInfoAriaLabel:{"field":"form.sectionCropRotation"}';
const t = ((key: string, options?: Record<string, unknown>) => (
  options ? `${key}:${JSON.stringify(options)}` : key
)) as never;

/** The nutrient-demand select; the plant-family Autocomplete is a combobox too. */
const nutrientCombobox = (): HTMLElement => (
  screen.getAllByRole('combobox').filter((element) => element.tagName !== 'INPUT').at(-1) as HTMLElement
);

const linkedVarietyForm = {
  name: 'Karotte',
  variety: 'Nantaise',
  crop_species: 5,
  crop_family: 'Apiaceae',
  nutrient_demand: 'medium',
  rotation_break_years: 4,
};

describe('BasicInfoSection', () => {
  it('disables variety identity editing when requested', () => {
    render(
      <Section
        formData={{ variety: 'Nantaise' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        showIdentityFields={false}
        varietyReadOnly
      />
    );

    expect(screen.getByPlaceholderText('form.varietyPlaceholder')).toBeDisabled();
  });

  it('shows the seed type on a Sorte and defaults to unknown', async () => {
    const onChange = vi.fn();
    render(<Section formData={{ name: 'Tomate', variety: 'Sacher' }} errors={{}} onChange={onChange} t={t} />);

    const select = screen.getByRole('combobox', { name: 'form.seedType' });
    expect(select).toHaveTextContent('form.seedTypeUnknown');

    await userEvent.click(select);
    await userEvent.click(await screen.findByRole('option', { name: 'form.seedTypeF1Hybrid' }));

    expect(onChange).toHaveBeenCalledWith('seed_type', 'f1_hybrid');
  });

  it('has no seed type on a Kultur row', () => {
    render(<Section formData={{ name: 'Tomate', variety: '' }} errors={{}} onChange={vi.fn()} t={t} showVarietyField={false} />);

    expect(screen.queryByRole('combobox', { name: 'form.seedType' })).not.toBeInTheDocument();
  });

  it('hides the seed type on a species-level library entry', () => {
    render(<Section formData={{ name: 'Tomate', variety: '' }} errors={{}} onChange={vi.fn()} t={t} varietyRequired={false} />);

    expect(screen.queryByRole('combobox', { name: 'form.seedType' })).not.toBeInTheDocument();
  });

  it('hints the species name as the Latin name placeholder without filling the field', () => {
    render(
      <Section
        formData={{ name: 'Mangold', variety: '' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        botanicalNameFallbackHint="Beta vulgaris"
      />
    );

    const field = screen.getByLabelText('form.botanicalName');
    expect(field).toHaveAttribute('placeholder', 'Beta vulgaris');
    expect(field).toHaveValue('');
  });

  it('updates basic text fields', () => {
    const onChange = vi.fn();

    render(
      <Section
        formData={{ name: 'Karotte', variety: 'Nantaise', crop_family: 'Apiaceae' }}
        errors={{}}
        onChange={onChange}
        t={t}
      />
    );

    fireEvent.change(screen.getByPlaceholderText('form.namePlaceholder'), { target: { value: 'Möhre' } });
    fireEvent.change(screen.getByPlaceholderText('form.varietyPlaceholder'), { target: { value: 'Paris' } });

    expect(onChange).toHaveBeenCalledWith('name', 'Möhre');
    expect(onChange).toHaveBeenCalledWith('variety', 'Paris');
  });

  it('selects the plant family from the list and stores its botanical name', async () => {
    const onChange = vi.fn();

    render(
      <Section
        formData={{ crop_family: 'Apiaceae' }}
        errors={{}}
        onChange={onChange}
        t={t}
      />
    );

    const familyInput = screen.getByPlaceholderText('form.cropFamilyPlaceholder');
    expect(await screen.findByDisplayValue('Doldenblütler')).toBe(familyInput);

    const user = userEvent.setup();
    await user.clear(familyInput);
    // Searchable by the botanical name as well as by the display name.
    await user.type(familyInput, 'aster');
    const option = await screen.findByRole('option', { name: /Korbblütler/ });
    // The botanical name is the secondary text of each option.
    expect(within(option).getByText('Asteraceae')).toBeInTheDocument();
    await user.click(option);

    expect(onChange).toHaveBeenCalledWith('crop_family', 'Asteraceae');
  });

  it('groups common families ahead of other vascular families and shows scientific-only families cleanly once', async () => {
    const onChange = vi.fn();
    render(
      <Section
        formData={{ crop_family: null }}
        errors={{}}
        onChange={onChange}
        t={t}
      />,
    );

    const familyInput = screen.getByPlaceholderText('form.cropFamilyPlaceholder');
    const user = userEvent.setup();
    await user.click(familyInput);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('form.cropFamilyGroupCommon')).toBeInTheDocument();
    expect(within(listbox).getByText('form.cropFamilyGroupAll')).toBeInTheDocument();

    // Scientific-only family renders its botanical name once without redundant subtitle.
    const acanthOption = within(listbox).getByRole('option', { name: 'Acanthaceae' });
    expect(within(acanthOption).getAllByText('Acanthaceae')).toHaveLength(1);

    // Search finds Aizoaceae by scientific name or Dutch vernacular name and Polypodiaceae by scientific name.
    await user.type(familyInput, 'ijskruid');
    const aizoOption = await screen.findByRole('option', { name: /Aizoaceae/ });
    await user.click(aizoOption);
    expect(onChange).toHaveBeenCalledWith('crop_family', 'Aizoaceae');

    await user.clear(familyInput);
    await user.type(familyInput, 'Polypodi');
    const fernOption = await screen.findByRole('option', { name: /Polypodiaceae/ });
    await user.click(fernOption);
    expect(onChange).toHaveBeenCalledWith('crop_family', 'Polypodiaceae');
  });

  it('does not show a fabricated 0-year placeholder for a new family with unknown rotation default, while preserving explicit 0', async () => {
    const { rerender } = render(
      <Section
        formData={{ crop_family: 'Aizoaceae', rotation_break_years: null }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />,
    );
    await screen.findByDisplayValue(/Mittagsblumengewächse|Ice plant family/);
    const input = screen.getByRole('textbox', { name: 'form.rotationBreakYears' });
    expect(input).toHaveValue('');
    expect(input).not.toHaveAttribute('placeholder');

    rerender(
      <Section
        formData={{ crop_family: 'Aizoaceae', rotation_break_years: 0 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />,
    );
    expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toHaveValue('0');
  });

  it('moves the break definition and the family default into the label info tooltip', async () => {
    render(
      <Section
        formData={{ crop_family: 'Apiaceae', rotation_break_years: null }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );
    await screen.findByDisplayValue('Doldenblütler');

    const input = screen.getByRole('textbox', { name: 'form.rotationBreakYears' });
    expect(input).toHaveAttribute('placeholder', '3');
    // No helper text below the field any more.
    expect(screen.queryByText('form.rotationBreakYearsTooltip')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-describedby');

    const expected = 'form.rotationBreakYearsTooltip form.rotationBreakYearsFamilyDefault:{"family":"Doldenblütler","count":3}';
    const icon = screen.getByRole('button', { name: ROTATION_INFO });
    expect(icon).toHaveAccessibleDescription(expected);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => icon.focus());
    expect(await screen.findByRole('tooltip')).toHaveTextContent(expected);
  });

  it('drops the default sentence from the tooltip when the family has none or none is chosen', async () => {
    const { rerender } = render(
      <Section
        formData={{ crop_family: 'Poaceae', rotation_break_years: null }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );
    await screen.findByDisplayValue('Süßgräser');
    expect(screen.getByRole('button', { name: ROTATION_INFO })).toHaveAccessibleDescription('form.rotationBreakYearsTooltip');
    expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).not.toHaveAttribute('placeholder');

    rerender(
      <Section
        formData={{ crop_family: null, rotation_break_years: 2 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );
    expect(screen.getByRole('button', { name: ROTATION_INFO })).toHaveAccessibleDescription('form.rotationBreakYearsTooltip');
  });

  it('shows no field info icon when the rotation fields are read-only', async () => {
    render(
      <Section
        formData={{ crop_family: 'Apiaceae', rotation_break_years: null }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        speciesInvariantFieldsReadOnly
      />
    );
    await screen.findByDisplayValue('Doldenblütler');
    expect(screen.queryByRole('button', { name: ROTATION_INFO })).not.toBeInTheDocument();
    // The heading's info icon still explains the read-only fields.
    expect(screen.getByRole('button', { name: HEADING_INFO })).toHaveAccessibleDescription('form.cropRotationInheritedTooltip');
    expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toHaveAttribute('placeholder', '3');
  });

  it('points at the old free text when a migrated crop has no family yet', () => {
    render(
      <Section
        formData={{ crop_family: null, legacy_crop_family: 'Liliengewächse' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );

    expect(screen.getByText('form.cropFamilyLegacyHint:{"value":"Liliengewächse"}')).toBeInTheDocument();
  });

  it('updates nutrient demand via select', () => {
    const onChange = vi.fn();

    render(
      <Section
        formData={{ nutrient_demand: '' }}
        errors={{}}
        onChange={onChange}
        t={t}
      />
    );

    fireEvent.mouseDown(nutrientCombobox());
    fireEvent.click(screen.getByRole('option', { name: 'form.nutrientDemandHigh' }));

    expect(onChange).toHaveBeenCalledWith('nutrient_demand', 'high');
  });

  it('keeps the rotation-break label inside the empty field like the other fields', async () => {
    const { rerender } = render(
      <Section formData={{ name: 'Roggen' }} errors={{}} onChange={vi.fn()} t={t} />,
    );

    const label = (): HTMLElement => document.querySelector(
      `label[for="${screen.getByRole('textbox', { name: 'form.rotationBreakYears' }).id}"]`,
    ) as HTMLElement;
    expect(label()).toHaveAttribute('data-shrink', 'false');
    // The info icon stays reachable inside the floating label.
    const infoIcon = screen.getByRole('button', { name: ROTATION_INFO });
    expect(infoIcon).toHaveStyle({ pointerEvents: 'auto' });
    fireEvent.mouseOver(infoIcon);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('form.rotationBreakYearsTooltip');

    // The family default shown as placeholder counts as content: the label shrinks.
    rerender(
      <Section formData={{ name: 'Möhre', crop_family: 'Apiaceae' }} errors={{}} onChange={vi.fn()} t={t} />,
    );
    await screen.findByRole('textbox', { name: 'form.rotationBreakYears' });
    await vi.waitFor(() => expect(label()).toHaveAttribute('data-shrink', 'true'));
  });

  it('keeps the crop-rotation fields editable with no info icon by default', () => {
    render(
      <Section
        formData={{ crop_family: 'Apiaceae', nutrient_demand: 'medium', rotation_break_years: 2 }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
      />
    );

    expect(screen.getByText('form.sectionCropRotation')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('form.cropFamilyPlaceholder')).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'form.rotationBreakYears' })).toBeEnabled();
    expect(nutrientCombobox()).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: HEADING_INFO })).not.toBeInTheDocument();
  });

  it('renders the crop-rotation fields read-only with an info icon for a linked Sorte', async () => {
    const onChange = vi.fn();

    render(
      <Section
        formData={linkedVarietyForm}
        errors={{}}
        onChange={onChange}
        t={t}
        speciesInvariantFieldsReadOnly
      />
    );

    const cropFamilyInput = screen.getByPlaceholderText('form.cropFamilyPlaceholder');
    expect(cropFamilyInput).toBeDisabled();
    expect(await screen.findByDisplayValue('Doldenblütler')).toBe(cropFamilyInput);
    expect(screen.getByLabelText('form.rotationBreakYears')).toBeDisabled();
    expect(nutrientCombobox()).toHaveAttribute('aria-disabled', 'true');

    // The help stays usable while the fields it explains are disabled.
    expect(screen.getByRole('button', { name: HEADING_INFO })).toBeEnabled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the info-icon tooltip on hover and on keyboard focus', async () => {
    render(
      <Section
        formData={linkedVarietyForm}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        speciesInvariantFieldsReadOnly
      />
    );

    const infoIcon = screen.getByRole('button', { name: HEADING_INFO });

    fireEvent.mouseOver(infoIcon);
    expect(await screen.findByRole('tooltip'))
      .toHaveTextContent('form.cropRotationInheritedTooltip');
    fireEvent.mouseLeave(infoIcon);

    fireEvent.focus(infoIcon);
    expect(await screen.findByRole('tooltip'))
      .toHaveTextContent('form.cropRotationInheritedTooltip');
  });

  it('keeps helper texts for validation errors only', () => {
    const { rerender } = render(
      <Section
        formData={{ name: 'Kamille' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        tagOptions={[]}
        showVarietyField={false}
        nameOptions={[]}
        onNameSearchChange={vi.fn()}
        onNameOptionSelect={vi.fn()}
      />,
    );

    expect(document.querySelector('.MuiFormHelperText-root')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'form.tags' })).toHaveAttribute('placeholder', 'form.tagsPlaceholder');

    rerender(
      <Section
        formData={{ name: '' }}
        errors={{ name: 'Pflichtfeld' }}
        onChange={vi.fn()}
        t={t}
        tagOptions={[]}
        showVarietyField={false}
        nameOptions={[]}
        onNameSearchChange={vi.fn()}
        onNameOptionSelect={vi.fn()}
      />,
    );

    expect(screen.getByText('Pflichtfeld')).toHaveClass('MuiFormHelperText-root');
  });

  it('shows no hover or focus tooltip on the identity fields', async () => {
    render(
      <Section
        formData={{ name: 'Karotte' }}
        errors={{}}
        onChange={vi.fn()}
        t={t}
        showVarietyField={false}
        showFirstVarietyField
        firstVarietyName=""
        onFirstVarietyNameChange={vi.fn()}
      />,
    );

    const fields = [
      screen.getByPlaceholderText('form.firstVarietyPlaceholder'),
      screen.getByLabelText(/^form\.name/),
      screen.getByLabelText('form.botanicalName'),
    ];
    for (const field of fields) {
      fireEvent.mouseOver(field);
      fireEvent.focus(field);
    }
    // MUI opens a tooltip after its enter delay; wait past it.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  describe('the tag field', () => {
    it('adds typed tags, a known one in the project\'s spelling', () => {
      const onChange = vi.fn();
      render(
        <Section
          formData={{ name: 'Kamille', tags: ['Blumen'] }}
          errors={{}}
          onChange={onChange}
          t={t}
          tagOptions={['Blumen', 'Kräuter']}
        />,
      );

      const tags = screen.getByRole('combobox', { name: 'form.tags' });
      fireEvent.change(tags, { target: { value: 'kräuter' } });
      fireEvent.keyDown(tags, { key: 'Enter' });

      expect(onChange).toHaveBeenLastCalledWith('tags', ['Blumen', 'Kräuter']);
    });

    it('drops a list marker from a new tag', () => {
      const onChange = vi.fn();
      render(
        <Section formData={{ name: 'Roggen' }} errors={{}} onChange={onChange} t={t} tagOptions={[]} />,
      );

      const tags = screen.getByRole('combobox', { name: 'form.tags' });
      fireEvent.change(tags, { target: { value: '• Getreide' } });
      fireEvent.keyDown(tags, { key: 'Enter' });

      expect(onChange).toHaveBeenLastCalledWith('tags', ['Getreide']);
    });

    it('suggests a known tag for input in another case', () => {
      render(
        <Section formData={{ name: 'Salbei' }} errors={{}} onChange={vi.fn()} t={t} tagOptions={['Kräuter', 'Blumen']} />,
      );

      fireEvent.change(screen.getByRole('combobox', { name: 'form.tags' }), { target: { value: 'KRÄU' } });

      expect(screen.getByRole('option', { name: 'Kräuter' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: 'Blumen' })).not.toBeInTheDocument();
    });

    it('is left out without tag options (the library form)', () => {
      render(<Section formData={{ name: 'Roggen' }} errors={{}} onChange={vi.fn()} t={t} />);

      expect(screen.queryByRole('combobox', { name: 'form.tags' })).not.toBeInTheDocument();
    });
  });
});
