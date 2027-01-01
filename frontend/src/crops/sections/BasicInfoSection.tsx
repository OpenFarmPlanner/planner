/**
 * BasicInfoSection: Name, Variety, Latin name, Tags, crop rotation fields
 */
import { useCallback, useState, type ReactNode } from 'react';
import { Autocomplete, Box, CircularProgress, TextField, FormControl, InputLabel, MenuItem, Typography } from '@mui/material';
import type { AutocompleteChangeReason } from '@mui/material/Autocomplete';
import { fieldRowSx, formGridDoubleColumnSx, formGridFieldSx, formGridSx } from './styles.tsx';
import type { Crop, PlantFamily } from '../../api/types';
import type { TFunction } from 'i18next';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import type { PublicCropSpeciesOption } from '../publicCropNameSuggestions';
import { CropSpeciesOptionContent } from '../CropSpeciesOptionContent';
import { CropTagsField } from './CropTagsField';
import { FieldInfoButton } from '../FieldInfoButton';
import { usePlantFamilies } from '../plantFamilies';
import { SEED_TYPE_OPTIONS, SEED_TYPE_UNKNOWN_LABEL_KEY } from '../seedType';

interface BasicInfoSectionProps {
  afterIdentityFields?: ReactNode;
  formData: Partial<Crop>;
  /** The project's tags; the "Tags" field shows only when given (never in the library form). */
  tagOptions?: readonly string[];
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  invalidRotationBreakText?: string | null;
  onRotationBreakChange: (value: string) => void;
  t: TFunction;
  identityHint?: ReactNode;
  showIdentityFields?: boolean;
  showVarietyField?: boolean;
  /** Whether the variety field is a required input. False for the public-library admin edit form, where a blank variety marks the species-level ("general crop") entry. */
  varietyRequired?: boolean;
  varietyReadOnly?: boolean;
  showFirstVarietyField?: boolean;
  firstVarietyName?: string;
  onFirstVarietyNameChange?: (value: string) => void;
  /**
   * Variety suggestions for the optional first variety of a brand-new crop.
   * Same source as `varietyOptions`; empty until the Name field matches a
   * public crop species, which keeps the field free text otherwise.
   */
  firstVarietyOptions?: string[];
  firstVarietyOptionsLoading?: boolean;
  onFirstVarietyCommit?: (variety: string, reason?: AutocompleteChangeReason) => void;
  /** Explicit "apply library values" offer for first-variety free text matching a suggestion exactly. */
  firstVarietyApplyHint?: ReactNode;
  /** Shown once a library entry got linked to the first variety (dropdown pick or explicit apply). */
  firstVarietySourceHint?: ReactNode;
  /** Shown when the typed crop name already exists as a private crop. */
  existingCropHint?: ReactNode;
  /** Deduplicated crop-species-level name suggestions (never "Species · Variety" combinations). */
  nameOptions?: PublicCropSpeciesOption[];
  nameOptionsLoading?: boolean;
  onNameSearchChange?: (value: string) => void;
  onNameOptionSelect?: (option: PublicCropSpeciesOption | null) => void;
  /** Explicit "apply library values" offer for Name free text matching a suggestion exactly. */
  nameApplyHint?: ReactNode;
  /** Variety suggestions for the crop species currently matched in the Name field; empty otherwise. */
  varietyOptions?: string[];
  varietyOptionsLoading?: boolean;
  onVarietyCommit?: (variety: string, reason?: AutocompleteChangeReason) => void;
  /** Explicit "apply library values" offer for Variety free text matching a suggestion exactly. */
  varietyApplyHint?: ReactNode;
  onVarietyFocus?: () => void;
  /** Optional control rendered directly below the Name/Sorte identity row. */
  identityRowControl?: ReactNode;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  /**
   * Render the species-invariant crop-rotation fields (crop family, nutrient
   * demand, rotation break) read-only and show an info icon next to the section
   * heading. Set for a Sorte linked to a crop species: those three fields
   * describe the crop species and are edited only on the general Kultur.
   */
  speciesInvariantFieldsReadOnly?: boolean;
  /** Species name shown as the Latin name's placeholder while no own or inherited name exists. */
  botanicalNameFallbackHint?: string;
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

export function BasicInfoSection({
  afterIdentityFields,
  formData,
  errors,
  onChange,
  invalidRotationBreakText,
  onRotationBreakChange,
  t,
  identityHint,
  showIdentityFields = true,
  showVarietyField = true,
  varietyRequired = true,
  varietyReadOnly = false,
  showFirstVarietyField = false,
  firstVarietyName,
  onFirstVarietyNameChange,
  firstVarietyOptions,
  firstVarietyOptionsLoading = false,
  onFirstVarietyCommit,
  firstVarietyApplyHint,
  firstVarietySourceHint,
  existingCropHint,
  nameOptions,
  nameOptionsLoading = false,
  onNameSearchChange,
  onNameOptionSelect,
  nameApplyHint,
  varietyOptions,
  varietyOptionsLoading = false,
  onVarietyCommit,
  varietyApplyHint,
  onVarietyFocus,
  identityRowControl,
  getFieldHighlightSx,
  getFieldPinProps,
  speciesInvariantFieldsReadOnly = false,
  botanicalNameFallbackHint,
  tagOptions,
}: BasicInfoSectionProps) {
  const nameAutocomplete = nameOptions && onNameSearchChange && onNameOptionSelect
    ? {
      options: nameOptions,
      onSearchChange: onNameSearchChange,
      onSelect: onNameOptionSelect,
    }
    : null;
  const varietyAutocomplete = varietyOptions && onVarietyCommit
    ? { options: varietyOptions, onCommit: onVarietyCommit }
    : null;
  const firstVarietyAutocomplete = firstVarietyOptions && onFirstVarietyCommit
    ? { options: firstVarietyOptions, onCommit: onFirstVarietyCommit }
    : null;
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
  const botanicalNamePin = getFieldPinProps?.('botanical_name');
  // Greyed hint only: the derived species name is never written into the field (#2420).
  const botanicalNameFallback = botanicalNameFallbackHint?.trim() ?? '';
  const seedTypePin = getFieldPinProps?.('seed_type');
  // In the library form a blank variety marks the species-level entry, which has no seed type.
  const showSeedTypeField = showVarietyField && (varietyRequired || Boolean((formData.variety ?? '').trim()));
  const nutrientDemandPin = speciesInvariantFieldsReadOnly ? null : getFieldPinProps?.('nutrient_demand');
  // Name and Latin name share the identity row; without a variety field the
  // name takes two of the three columns.
  const showsVarietyColumn = showVarietyField || showFirstVarietyField;
  const nameFieldSx = showsVarietyColumn ? formGridFieldSx : formGridDoubleColumnSx;
  const identityFieldSx = formGridFieldSx;

  return (
    <>
      <Box sx={formGridSx}>
        {showIdentityFields ? (
          nameAutocomplete ? (
            <Autocomplete<PublicCropSpeciesOption, false, false, true>
              sx={nameFieldSx}
              freeSolo
              clearOnBlur={false}
              options={nameAutocomplete.options}
              value={formData.name ?? ''}
              inputValue={formData.name ?? ''}
              loading={nameOptionsLoading}
              getOptionLabel={(option) => (typeof option === 'string' ? option : option.name)}
              isOptionEqualToValue={(option, value) => typeof value !== 'string' && option.key === value.key}
              filterOptions={(options) => options}
              groupBy={() => t('form.publicCropSuggestionsGroupLabel')}
              onInputChange={(_, value, reason) => {
                if (reason === 'reset') {
                  return;
                }
                nameAutocomplete.onSearchChange(value);
                onChange('name', value);
                nameAutocomplete.onSelect(null);
              }}
              onChange={(_, value) => {
                if (typeof value === 'string') {
                  onChange('name', value);
                  nameAutocomplete.onSelect(null);
                  return;
                }
                if (value) {
                  onChange('name', value.canonicalName);
                  nameAutocomplete.onSelect(value);
                  return;
                }
                onChange('name', '');
                nameAutocomplete.onSelect(null);
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  required
                  label={t('form.name')}
                  placeholder={t('form.namePlaceholder')}
                  error={Boolean(errors.name)}
                  helperText={errors.name}
                  slotProps={{
                    ...params.slotProps,

                    htmlInput: { ...params.slotProps.htmlInput, maxLength: 200 },

                    input: {
                      ...params.slotProps.input,
                      endAdornment: (
                        <>
                          {nameOptionsLoading ? <CircularProgress color="inherit" size={20} /> : null}
                          {params.slotProps.input.endAdornment}
                        </>
                      ),
                    }
                  }} />
              )}
            />
          ) : (
          <TextField
            sx={nameFieldSx}
            required
            label={t('form.name')}
            placeholder={t('form.namePlaceholder')}
            value={formData.name}
            onChange={e => onChange('name', e.target.value)}
            error={Boolean(errors.name)}
            helperText={errors.name}
            slotProps={{ htmlInput: { maxLength: 200 } }}
          />
        )
        ) : null}
        {showVarietyField ? (
          varietyAutocomplete ? (
            <Autocomplete<string, false, false, true>
              sx={identityFieldSx}
              disabled={varietyReadOnly}
              freeSolo
              clearOnBlur={false}
              options={varietyAutocomplete.options}
              value={formData.variety ?? ''}
              inputValue={formData.variety ?? ''}
              loading={varietyOptionsLoading}
              onFocus={onVarietyFocus}
              groupBy={() => t('form.publicCropSuggestionsGroupLabel')}
              onInputChange={(_, value, reason) => {
                if (reason === 'reset') {
                  return;
                }
                onChange('variety', value);
              }}
              onChange={(_, value, reason) => {
                varietyAutocomplete.onCommit(value ?? '', reason);
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  required={varietyRequired}
                  label={t('form.variety')}
                  placeholder={t('form.varietyPlaceholder')}
                  error={Boolean(errors.variety)}
                  helperText={errors.variety}
                  slotProps={{
                    ...params.slotProps,

                    htmlInput: { ...params.slotProps.htmlInput, maxLength: 200 },

                    input: {
                      ...params.slotProps.input,
                      endAdornment: (
                        <>
                          {varietyOptionsLoading ? <CircularProgress color="inherit" size={20} /> : null}
                          {params.slotProps.input.endAdornment}
                        </>
                      ),
                    }
                  }} />
              )}
            />
          ) : (
            <TextField
              sx={identityFieldSx}
              disabled={varietyReadOnly}
              required={varietyRequired}
              label={t('form.variety')}
              placeholder={t('form.varietyPlaceholder')}
              value={formData.variety}
              onChange={e => onChange('variety', e.target.value)}
              error={Boolean(errors.variety)}
              helperText={errors.variety}
              slotProps={{ htmlInput: { maxLength: 200 } }}
            />
          )
        ) : null}
        {!showVarietyField && showFirstVarietyField ? (
          firstVarietyAutocomplete ? (
            <Autocomplete<string, false, false, true>
              sx={identityFieldSx}
              freeSolo
              clearOnBlur={false}
              options={firstVarietyAutocomplete.options}
              value={firstVarietyName ?? ''}
              inputValue={firstVarietyName ?? ''}
              loading={firstVarietyOptionsLoading}
              groupBy={() => t('form.publicCropSuggestionsGroupLabel')}
              onInputChange={(_, value, reason) => {
                if (reason === 'reset') {
                  return;
                }
                onFirstVarietyNameChange?.(value);
              }}
              onChange={(_, value, reason) => {
                firstVarietyAutocomplete.onCommit(value ?? '', reason);
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label={t('form.firstVarietyLabel')}
                  placeholder={t('form.firstVarietyPlaceholder')}
                  slotProps={{
                    ...params.slotProps,

                    htmlInput: { ...params.slotProps.htmlInput, maxLength: 200 },

                    input: {
                      ...params.slotProps.input,
                      endAdornment: (
                        <>
                          {firstVarietyOptionsLoading ? <CircularProgress color="inherit" size={20} /> : null}
                          {params.slotProps.input.endAdornment}
                        </>
                      ),
                    }
                  }} />
              )}
            />
          ) : (
            <TextField
              sx={identityFieldSx}
              label={t('form.firstVarietyLabel')}
              placeholder={t('form.firstVarietyPlaceholder')}
              value={firstVarietyName ?? ''}
              onChange={e => onFirstVarietyNameChange?.(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 200 } }}
            />
          )
        ) : null}
        <TextField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('botanical_name'), botanicalNamePin?.fieldSx)}
          label={t('form.botanicalName')}
          placeholder={botanicalNameFallback || t('form.botanicalNamePlaceholder')}
          value={formData.botanical_name ?? ''}
          onChange={(event) => onChange('botanical_name', event.target.value)}
          slotProps={{
            input: { endAdornment: botanicalNamePin?.endAdornment, sx: { fontStyle: 'italic' } },
            htmlInput: { maxLength: 200 },
          }}
        />
      </Box>
      {identityRowControl}
      {nameApplyHint || varietyApplyHint ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          {nameApplyHint}
          {varietyApplyHint}
        </Box>
      ) : null}
      {showFirstVarietyField && existingCropHint ? (
        <Box sx={fieldRowSx}>{existingCropHint}</Box>
      ) : null}
      {showFirstVarietyField && firstVarietyApplyHint ? (
        <Box sx={fieldRowSx}>{firstVarietyApplyHint}</Box>
      ) : null}
      {showFirstVarietyField && firstVarietySourceHint ? (
        <Box sx={fieldRowSx}>{firstVarietySourceHint}</Box>
      ) : null}
      {identityHint}
      {showSeedTypeField || tagOptions ? (
      <Box sx={formGridSx}>
        {showSeedTypeField ? (
          <FormControl sx={mergeVarietyFieldSx(formGridFieldSx, seedTypePin?.fieldSx)}>
            <InputLabel id="crop-seed-type-label" shrink>{t('form.seedType')}</InputLabel>
            <Select
              fullWidth
              displayEmpty
              notched
              labelId="crop-seed-type-label"
              value={formData.seed_type || ''}
              onChange={e => onChange('seed_type', e.target.value as Crop['seed_type'])}
              label={t('form.seedType')}
              error={Boolean(errors.seed_type)}
              endAdornment={seedTypePin?.endAdornment}
              sx={seedTypePin ? libraryPinSelectSx : undefined}
            >
              <MenuItem value="">{t(SEED_TYPE_UNKNOWN_LABEL_KEY)}</MenuItem>
              {SEED_TYPE_OPTIONS.map((option) => (
                <MenuItem key={option.value} value={option.value}>{t(option.labelKey)}</MenuItem>
              ))}
            </Select>
          </FormControl>
        ) : null}
        {tagOptions ? (
          <CropTagsField
            sx={mergeVarietyFieldSx(formGridDoubleColumnSx, getFieldHighlightSx?.('tags'))}
            value={formData.tags ?? []}
            options={tagOptions}
            onChange={(tags) => onChange('tags', tags)}
            t={t}
          />
        ) : null}
      </Box>
      ) : null}
      {/* The heading is inline and the info icon follows it in an unbreakable
          span (a line may otherwise break before an inline-flex box despite the
          no-break space): on a narrow phone the heading wraps at its hyphen and
          the icon stays beside the last word instead of drifting to the right
          edge or onto a line of its own. The icon stays outside the heading's
          accessible name. */}
      {afterIdentityFields}
      <Box sx={{ mt: 1, typography: 'h6' }}>
        <Typography variant="h6" sx={{ display: 'inline' }}>{t('form.sectionCropRotation')}</Typography>
        {speciesInvariantFieldsReadOnly ? (
          <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
            {'\u00A0'}
            <FieldInfoButton inline title={t('form.cropRotationInheritedTooltip')}
              ariaLabel={t('form.fieldInfoAriaLabel', { field: t('form.sectionCropRotation') })} />
          </Box>
        ) : null}
      </Box>
      <Box sx={formGridSx}>
        <Autocomplete<PlantFamily, false, false, false>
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
    </>
  );
}
