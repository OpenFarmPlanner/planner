/**
 * BasicInfoSection: the crop's identity (name and variety) and its hints
 */
import type { ReactNode } from 'react';
import { Autocomplete, Box, CircularProgress, TextField } from '@mui/material';
import type { AutocompleteChangeReason } from '@mui/material/Autocomplete';
import { fieldRowSx, formGridDoubleColumnSx, formGridFieldSx, formGridSx } from './styles.tsx';
import type { Crop } from '../../api/types';
import type { TFunction } from 'i18next';
import type { PublicCropSpeciesOption } from '../publicCropNameSuggestions';

interface BasicInfoSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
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
}

export function BasicInfoSection({
  formData,
  errors,
  onChange,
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
  // Without a variety field the name takes two of the three columns.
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
    </>
  );
}
