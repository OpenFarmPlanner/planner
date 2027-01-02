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
import { MeasurementField } from '../../components/inputs/MeasurementField';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { HARVEST_UNITS } from '../../harvests/harvestDisplay';
import { CROP_DECIMAL_INPUT_FORMAT_OPTIONS } from '../validation';
import { useMeasurements } from '../../hooks/useMeasurements';
import { expectedYieldKind, storedExpectedYield, toFiniteNumber, withSwitchedUnit } from '../cropMeasurements';
import { defaultHarvestUnitLabel } from '../cropDetailFormatters';

/** The example in the placeholder, in kg or kg/m². */
const EXAMPLE_YIELD = 3.5;

interface YieldSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
}

interface YieldDetailFieldsProps extends YieldSectionProps {
  showDefaultHarvestUnit?: boolean;
}

export function YieldSection({ formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps }: YieldSectionProps) {
  const measurements = useMeasurements();
  const yieldKind = expectedYieldKind(formData.harvest_method);
  const changeHarvestMethod = (method: Crop['harvest_method']) => {
    const current = toFiniteNumber(formData.expected_yield);
    if (current !== null) {
      const switched = withSwitchedUnit(current, yieldKind, expectedYieldKind(method), measurements);
      if (switched !== current) onChange('expected_yield', storedExpectedYield(switched, measurements));
    }
    onChange('harvest_method', method);
  };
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
            onChange={e => changeHarvestMethod(e.target.value)}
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
            <MenuItem value="per_sqm">{t('form.yieldUnitPerSqm', { area: measurements.unit('area') })}</MenuItem>
          </Select>
          {errors.harvest_method && (
            <FormHelperText id={yieldUnitErrorId}>{t('form.yieldUnitRequired')}</FormHelperText>
          )}
        </FormControl>
        <MeasurementField
          // A US project converts each yield unit differently.
          key={measurements.system === 'metric' ? undefined : yieldKind}
          kind={yieldKind}
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('expected_yield'), expectedYieldPin?.fieldSx)}
          label={formData.harvest_method === 'per_plant'
            ? t('form.expectedYieldPerPlant', { unit: measurements.unit('weight') })
            : formData.harvest_method === 'per_sqm' ? t('form.expectedYieldPerSqm', { unit: measurements.unit('yieldPerArea') }) : t('form.expectedYield')}
          placeholder={t('form.expectedYieldPlaceholder', { value: measurements.input(EXAMPLE_YIELD, yieldKind) })}
          value={toFiniteNumber(formData.expected_yield)}
          onValueChange={(value) => onChange('expected_yield',
            value === null ? undefined : storedExpectedYield(value, measurements))}
          metricOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS}
          error={Boolean(errors.expected_yield)}
          // The number only means something with its unit; say where to set it.
          helperText={errors.expected_yield
            ?? (formData.harvest_method ? undefined : t('form.expectedYieldChooseUnit'))}
          slotProps={{ input: { endAdornment: expectedYieldPin?.endAdornment } }}
        />
      </Box>
    </>
  );
}

/** Harvest unit and average harvest weights, as items of the caller's form grid. */
export function YieldDetailFields({
  formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps, showDefaultHarvestUnit,
}: YieldDetailFieldsProps) {
  const measurements = useMeasurements();

  return (
    <>
      {showDefaultHarvestUnit && <FormControl sx={mergeVarietyFieldSx(formGridFieldSx,
        getFieldHighlightSx?.('default_harvest_unit'))}>
        <InputLabel shrink>{t('form.defaultHarvestUnit')}</InputLabel>
        <Select fullWidth notched label={t('form.defaultHarvestUnit')} value={formData.default_harvest_unit ?? ''}
          onChange={event => onChange('default_harvest_unit', event.target.value as Crop['default_harvest_unit'])}>
          <MenuItem value="">{t('noData')}</MenuItem>
          {HARVEST_UNITS.map(unit => <MenuItem key={unit} value={unit}>{defaultHarvestUnitLabel(unit, t, measurements)}</MenuItem>)}
        </Select>
      </FormControl>}
      {([
        ['average_harvest_piece_weight_g', 'form.averageHarvestPieceWeight'],
        ['average_harvest_bunch_weight_g', 'form.averageHarvestBunchWeight'],
      ] as const).map(([field, label]) => {
        const pin = getFieldPinProps?.(field);
        return <MeasurementField key={field} kind="smallWeight"
          label={t(label, { unit: measurements.unit('smallWeight') })} value={toFiniteNumber(formData[field])}
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.(field), pin?.fieldSx)}
          onValueChange={value => onChange(field, value)}
          error={Boolean(errors[field])} helperText={errors[field]}
          // Both labels start alike; only above the field is there room for the part that differs.
          slotProps={{ inputLabel: { shrink: true }, input: { endAdornment: pin?.endAdornment } }} />;
      })}
    </>
  );
}
