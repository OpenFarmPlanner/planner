import { Box, FormControl, FormHelperText, InputLabel, MenuItem } from '@mui/material';
import type { TFunction } from 'i18next';
import type { Crop } from '../../api/types';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { SITE_HEALTH_CHOICES } from '../siteHealth';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { formGridFieldSx, formGridSx } from './styles';

interface Props {
  formData: Partial<Crop>;
  errors: Readonly<Record<string, string>>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
}

export function LifeCycleFields({
  formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps,
}: Props) {
  const lifeCyclePin = getFieldPinProps?.('life_cycle');
  return (
    <Box sx={formGridSx} role="group" aria-label={t('form.generalInfoSectionTitle')}>
      <FormControl sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('life_cycle'), lifeCyclePin?.fieldSx)}>
        <InputLabel id="crop-life_cycle-label">{t('siteHealth.fields.life_cycle')}</InputLabel>
        <Select
          labelId="crop-life_cycle-label"
          label={t('siteHealth.fields.life_cycle')}
          value={formData.life_cycle ?? ''}
          endAdornment={lifeCyclePin?.endAdornment}
          sx={lifeCyclePin ? libraryPinSelectSx : undefined}
          aria-describedby={errors.life_cycle ? 'crop-life_cycle-error' : undefined}
          error={Boolean(errors.life_cycle)}
          onChange={event => onChange('life_cycle', String(event.target.value) as Crop['life_cycle'])}
        >
          <MenuItem value="">{t('noData')}</MenuItem>
          {SITE_HEALTH_CHOICES.life_cycle.map(value => (
            <MenuItem key={value} value={value}>{t(`siteHealth.values.life_cycle.${value}`)}</MenuItem>
          ))}
        </Select>
        {errors.life_cycle ? (
          <FormHelperText id="crop-life_cycle-error" error>{errors.life_cycle}</FormHelperText>
        ) : null}
      </FormControl>
    </Box>
  );
}
