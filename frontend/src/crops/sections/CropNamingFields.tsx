import { FormControl, InputLabel, MenuItem, TextField } from '@mui/material';
import type { TFunction } from 'i18next';
import type { Crop } from '../../api/types';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { SEED_TYPE_OPTIONS, SEED_TYPE_UNKNOWN_LABEL_KEY } from '../seedType';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { CropTagsField } from './CropTagsField';
import { formGridDoubleColumnSx, formGridFieldSx } from './styles.tsx';

interface CropNamingFieldsProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  showVarietyField?: boolean;
  varietyRequired?: boolean;
  /** The project's tags; the "Tags" field shows only when given (never in the library form). */
  tagOptions?: readonly string[];
  /** Species name shown as the Latin name's placeholder while no own or inherited name exists. */
  botanicalNameFallbackHint?: string;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
}

/** Latin name, seed type and tags, as items of the caller's form grid. */
export function CropNamingFields({
  formData,
  errors,
  onChange,
  t,
  showVarietyField = true,
  varietyRequired = true,
  tagOptions,
  botanicalNameFallbackHint,
  getFieldHighlightSx,
  getFieldPinProps,
}: CropNamingFieldsProps) {
  const botanicalNamePin = getFieldPinProps?.('botanical_name');
  // Greyed hint only: the derived species name is never written into the field (#2420).
  const botanicalNameFallback = botanicalNameFallbackHint?.trim() ?? '';
  const seedTypePin = getFieldPinProps?.('seed_type');
  // In the library form a blank variety marks the species-level entry, which has no seed type.
  const showSeedTypeField = showVarietyField && (varietyRequired || Boolean((formData.variety ?? '').trim()));

  return (
    <>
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
          sx={mergeVarietyFieldSx(
            // Beside a seed type one column is left in the row, otherwise two.
            showSeedTypeField ? formGridFieldSx : formGridDoubleColumnSx,
            getFieldHighlightSx?.('tags'),
          )}
          value={formData.tags ?? []}
          options={tagOptions}
          onChange={(tags) => onChange('tags', tags)}
          t={t}
        />
      ) : null}
    </>
  );
}
