import { useCallback, useState } from 'react';
import { Autocomplete, Box, FormControl, InputLabel, MenuItem, TextField } from '@mui/material';
import type { TFunction } from 'i18next';
import type { Crop, PlantFamily } from '../../api/types';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { CropSpeciesOptionContent } from '../CropSpeciesOptionContent';
import { FieldInfoButton } from '../FieldInfoButton';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { usePlantFamilies } from '../plantFamilies';
import { hasCropRotationValues } from '../cropFormSectionContent';
import { CropFormSection } from './CropFormSection';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { formGridFieldSx, formGridSx } from './styles.tsx';

interface CropRotationFieldsProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  invalidRotationBreakText?: string | null;
  onRotationBreakChange: (value: string) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  /**
   * Render the species-invariant crop-rotation fields (crop family, nutrient
   * demand, rotation break) read-only. Set for a Sorte linked to a crop
   * species: those three fields describe the crop species and are edited only
   * on the general Kultur. The section heading gets an info icon then.
   */
  speciesInvariantFieldsReadOnly?: boolean;
}

/** A family key the list does not (yet) contain, shown as its botanical name. */
function unlistedPlantFamily(botanicalName: string): PlantFamily {
  return {
    botanical_name: botanicalName,
    display_name: botanicalName,
    translations: {},
    default_rotation_break_years: null,
  };
}

/** Crop family, nutrient demand and rotation break. */
function CropRotationFields({
  formData,
  errors,
  onChange,
  invalidRotationBreakText,
  onRotationBreakChange,
  t,
  getFieldHighlightSx,
  getFieldPinProps,
  speciesInvariantFieldsReadOnly = false,
}: CropRotationFieldsProps) {
  const plantFamilies = usePlantFamilies();
  const [familySearchActive, setFamilySearchActive] = useState(false);
  const getPlantFamilyLabel = useCallback(
    (family: PlantFamily) => plantFamilies.getName(family.botanical_name),
    [plantFamilies],
  );
  const plantFamilyFilter = useCallback(
    (options: PlantFamily[], state: { inputValue: string }) => (
      plantFamilies.filter(options, familySearchActive ? state.inputValue : '')
    ),
    [familySearchActive, plantFamilies],
  );
  const groupPlantFamily = useCallback(
    (family: PlantFamily) => (
      plantFamilies.isCommon(family.botanical_name)
        ? t('form.cropFamilyGroupCommon')
        : t('form.cropFamilyGroupAll')
    ),
    [plantFamilies, t],
  );
  const selectedFamily = formData.crop_family
    ? plantFamilies.getFamily(formData.crop_family) ?? unlistedPlantFamily(formData.crop_family)
    : null;
  const legacyCropFamily = !formData.crop_family ? formData.legacy_crop_family?.trim() : '';
  const familyDefaultBreakYears = plantFamilies.getDefaultBreakYears(formData.crop_family);
  const hasRotationBreakValue = formData.rotation_break_years !== null && formData.rotation_break_years !== undefined;
  const rotationBreakPlaceholder = !hasRotationBreakValue && familyDefaultBreakYears !== null
    ? String(familyDefaultBreakYears)
    : undefined;
  const rotationBreakTooltip = [
    t('form.rotationBreakYearsTooltip'),
    familyDefaultBreakYears !== null
      ? t('form.rotationBreakYearsFamilyDefault', {
        family: plantFamilies.getName(formData.crop_family),
        count: familyDefaultBreakYears,
      })
      : null,
  ].filter(Boolean).join(' ');
  // A read-only field (linked Sorte) gets no info icon: the heading's icon explains it.
  const showRotationBreakInfo = !speciesInvariantFieldsReadOnly;
  const nutrientDemandPin = speciesInvariantFieldsReadOnly ? null : getFieldPinProps?.('nutrient_demand');

  return (
    <Box sx={formGridSx}>
      <Autocomplete<PlantFamily, false, false, false>
        data-demand-field="crop_family"
        sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('crop_family'))}
        options={plantFamilies.families}
        value={selectedFamily}
        onChange={(_, family) => {
          setFamilySearchActive(false);
          onChange('crop_family', family?.botanical_name ?? null);
        }}
        onInputChange={(_, value, reason) => {
          if (reason === 'input') {
            setFamilySearchActive(value.trim().length > 0);
          } else if (reason === 'clear' || reason === 'reset') {
            setFamilySearchActive(false);
          }
        }}
        onClose={() => setFamilySearchActive(false)}
        getOptionLabel={getPlantFamilyLabel}
        isOptionEqualToValue={(option, value) => option.botanical_name === value.botanical_name}
        filterOptions={plantFamilyFilter}
        groupBy={!familySearchActive && plantFamilies.hasMixedCommonGroups ? groupPlantFamily : undefined}
        slotProps={{
          listbox: {
            sx: {
              // MUI's ListSubheader defaults to line-height: 48px, which turns wrapped
              // localized headers into tall gaps on tablet and phone-landscape widths.
              '& .MuiAutocomplete-groupLabel': {
                lineHeight: 1.35,
                py: 1,
                fontSize: '0.75rem',
                fontWeight: 600,
              },
            },
          },
        }}
        noOptionsText={t('form.cropFamilyNoOptions')}
        loading={!plantFamilies.loaded}
        disabled={speciesInvariantFieldsReadOnly}
        renderOption={({ key, ...optionProps }, family) => {
          const label = plantFamilies.getName(family.botanical_name);
          return (
            <li key={key} {...optionProps}>
              <CropSpeciesOptionContent
                officialName={label}
                scientificName={label === family.botanical_name ? undefined : family.botanical_name}
                match={null}
                query=""
              />
            </li>
          );
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            label={t('form.cropFamily')}
            placeholder={t('form.cropFamilyPlaceholder')}
            helperText={legacyCropFamily ? t('form.cropFamilyLegacyHint', { value: legacyCropFamily }) : undefined}
          />
        )}
      />
      <FormControl
        sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('nutrient_demand'), nutrientDemandPin?.fieldSx)}
        disabled={speciesInvariantFieldsReadOnly}
      >
        <InputLabel>{t('form.nutrientDemand')}</InputLabel>
        <Select
          fullWidth
          value={formData.nutrient_demand || ''}
          onChange={e => onChange('nutrient_demand', e.target.value)}
          label={t('form.nutrientDemand')}
          disabled={speciesInvariantFieldsReadOnly}
          endAdornment={nutrientDemandPin?.endAdornment}
          sx={nutrientDemandPin ? libraryPinSelectSx : undefined}
        >
          <MenuItem value="">{t('noData')}</MenuItem>
          <MenuItem value="low">{t('form.nutrientDemandLow')}</MenuItem>
          <MenuItem value="medium">{t('form.nutrientDemandMedium')}</MenuItem>
          <MenuItem value="high">{t('form.nutrientDemandHigh')}</MenuItem>
        </Select>
      </FormControl>
      <TextField
        data-demand-field="rotation_break_years"
        sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('rotation_break_years'))}
        // Keep the label text in its own element so toggling the info button
        // never removes a text node replaced by browser translation (#2921).
        label={(
          <>
            <span>{t('form.rotationBreakYears')}</span>
            {showRotationBreakInfo ? (
              <span>
                {'\u00A0'}
                <FieldInfoButton inline title={rotationBreakTooltip}
                  ariaLabel={t('form.fieldInfoAriaLabel', { field: t('form.rotationBreakYears') })} />
              </span>
            ) : null}
          </>
        )}
        value={invalidRotationBreakText ?? formData.rotation_break_years ?? ''}
        onChange={e => onRotationBreakChange(e.target.value)}
        error={Boolean(errors.rotation_break_years)}
        helperText={errors.rotation_break_years}
        placeholder={rotationBreakPlaceholder}
        slotProps={{
          // The icon in the label must not become part of the input's name.
          htmlInput: { inputMode: 'numeric', 'aria-label': t('form.rotationBreakYears') },
          // Like every other field the label sits inside the empty field; it
          // shrinks for a value or for the family default shown as placeholder.
          inputLabel: rotationBreakPlaceholder !== undefined ? { shrink: true } : undefined,
        }}
        disabled={speciesInvariantFieldsReadOnly}
      />
    </Box>
  );
}

/** The crop-rotation section of the crop form. */
export function CropRotationSection(props: CropRotationFieldsProps) {
  const { formData, t, speciesInvariantFieldsReadOnly } = props;
  return (
    <CropFormSection
      title={t('form.sectionCropRotation')}
      hasContent={hasCropRotationValues(formData)}
      action={speciesInvariantFieldsReadOnly ? (
        <FieldInfoButton title={t('form.cropRotationInheritedTooltip')}
          ariaLabel={t('form.fieldInfoAriaLabel', { field: t('form.sectionCropRotation') })} />
      ) : undefined}
    >
      <CropRotationFields {...props} />
    </CropFormSection>
  );
}
