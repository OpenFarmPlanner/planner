/**
 * YieldSection: yield unit and expected yield (the harvest duration sits in
 * TimingSection).
 * @remarks Presentational, no internal state
 */
import { useId } from 'react';
import { Box, Typography, FormControl, FormHelperText, InputLabel, MenuItem } from '@mui/material';
import type { Crop } from '../../api/types';
import type { TFunction } from 'i18next';
import { formGridFieldSx, formGridSx } from './styles.tsx';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { LocalizedDecimalField } from '../../components/inputs/LocalizedDecimalField';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { HARVEST_UNITS } from '../../harvests/harvestDisplay';
import { CROP_DECIMAL_INPUT_FORMAT_OPTIONS } from '../validation';

interface YieldSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  showDefaultHarvestUnit?: boolean;
}

export function YieldSection({ formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps, showDefaultHarvestUnit }: YieldSectionProps) {
  const yieldUnitLabelId = useId();
  const yieldUnitErrorId = useId();
  const harvestMethodPin = getFieldPinProps?.('harvest_method');
  const expectedYieldPin = getFieldPinProps?.('expected_yield');

  return (
    <>
      <Typography variant="h6" sx={{ mt: 1 }}>{t('form.sectionYield')}</Typography>
      <Box sx={formGridSx}>
        <FormControl
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('harvest_method'), harvestMethodPin?.fieldSx)}
          error={Boolean(errors.harvest_method)}
        >
          <InputLabel id={yieldUnitLabelId}>{t('form.yieldUnit')}</InputLabel>
          <Select
            fullWidth
            labelId={yieldUnitLabelId}
            value={formData.harvest_method || ''}
            onChange={e => onChange('harvest_method', e.target.value)}
            label={t('form.yieldUnit')}
            endAdornment={harvestMethodPin?.endAdornment}
            sx={harvestMethodPin ? libraryPinSelectSx : undefined}
            SelectDisplayProps={{
              'aria-invalid': Boolean(errors.harvest_method) || undefined,
              'aria-describedby': errors.harvest_method ? yieldUnitErrorId : undefined,
            }}
          >
            <MenuItem value="">{t('noData')}</MenuItem>
            <MenuItem value="per_plant">{t('form.yieldUnitPerPlant')}</MenuItem>
            <MenuItem value="per_sqm">{t('form.yieldUnitPerSqm')}</MenuItem>
          </Select>
          {errors.harvest_method && (
            <FormHelperText id={yieldUnitErrorId}>{t('form.yieldUnitRequired')}</FormHelperText>
          )}
        </FormControl>
        <LocalizedDecimalField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('expected_yield'), expectedYieldPin?.fieldSx)}
          label={formData.harvest_method === 'per_plant'
            ? t('form.expectedYieldPerPlant')
            : formData.harvest_method === 'per_sqm' ? t('form.expectedYieldPerSqm') : t('form.expectedYield')}
          placeholder={t('form.expectedYieldPlaceholder')}
          value={formData.expected_yield}
          onValueChange={(value) => onChange('expected_yield', value ?? undefined)}
          formatOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS}
          error={Boolean(errors.expected_yield)}
          // The number only means something with its unit; say where to set it.
          helperText={errors.expected_yield
            ?? (formData.harvest_method ? undefined : t('form.expectedYieldChooseUnit'))}
          slotProps={{ input: { endAdornment: expectedYieldPin?.endAdornment } }}
        />
        {showDefaultHarvestUnit && <FormControl sx={mergeVarietyFieldSx(formGridFieldSx,
          getFieldHighlightSx?.('default_harvest_unit'))}>
          <InputLabel>{t('form.defaultHarvestUnit')}</InputLabel>
          <Select fullWidth label={t('form.defaultHarvestUnit')} value={formData.default_harvest_unit ?? ''}
            onChange={event => onChange('default_harvest_unit', event.target.value as Crop['default_harvest_unit'])}>
            <MenuItem value="">{t('noData')}</MenuItem>
            {HARVEST_UNITS.map(unit => <MenuItem key={unit} value={unit}>{t(`form.harvestUnits.${unit}`)}</MenuItem>)}
          </Select>
        </FormControl>}
        {([
          ['average_harvest_piece_weight_g', 'form.averageHarvestPieceWeight'],
          ['average_harvest_bunch_weight_g', 'form.averageHarvestBunchWeight'],
        ] as const).map(([field, label]) => {
          const pin = getFieldPinProps?.(field);
          return <LocalizedDecimalField key={field} label={t(label)} value={formData[field]}
            sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.(field), pin?.fieldSx)}
            onValueChange={value => onChange(field, value)}
            error={Boolean(errors[field])} helperText={errors[field]}
            slotProps={{ input: { endAdornment: pin?.endAdornment } }} />;
        })}
      </Box>
    </>
  );
}
