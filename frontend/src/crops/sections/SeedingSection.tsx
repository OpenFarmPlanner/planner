import { Box, Typography, FormControl, FormHelperText, InputLabel, MenuItem } from '@mui/material';
import type { Crop, SeedRateUnit, SeedRateUnitConstraints } from '../../api/types';
import type { TFunction } from 'i18next';
import { formGridFieldSx, formGridSx } from './styles.tsx';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { LocalizedDecimalField } from '../../components/inputs/LocalizedDecimalField';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { getSeedRateValueInputProps } from '../seedRateConstraints';
import { FieldInfoButton } from '../FieldInfoButton';
import { buildFieldEndAdornment } from '../fieldEndAdornment';
import { CROP_DECIMAL_INPUT_FORMAT_OPTIONS } from '../validation';
import { useMeasurements } from '../../hooks/useMeasurements';
import { MeasurementField } from '../../components/inputs/MeasurementField';
import { seedRateKind, withSwitchedUnit } from '../cropMeasurements';
import { formatSeedUnitLabel } from '../cropDetailFormatters';

interface SeedingSectionProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  seedRateUnitConstraints?: Partial<SeedRateUnitConstraints> | null;
  /**
   * The seed safety margin is a farm-specific planning decision, so the public
   * crop library form hides it (mirrors `CropSeedDetails.showSeedSafetyMargin`).
   */
  showSeedSafetyMargin?: boolean;
}

const SEED_RATE_UNITS: readonly SeedRateUnit[] = [
  'g_per_m2', 'g_per_lfm', 'seeds_per_m2', 'seeds_per_lfm', 'seeds_per_plant',
];

const toSeedRateUnitSelectValue = (value: unknown): SeedRateUnit | '' => {
  if (value === '-' || value === null || value === undefined || value === '') {
    return '';
  }
  return value as SeedRateUnit;
};

function SeedRateBlock({
  title,
  valueField,
  unitField,
  safetyField,
  showSeedSafetyMargin,
  formData,
  errors,
  onChange,
  t,
  getFieldHighlightSx,
  seedRateUnitConstraints,
}: {
  title: string;
  valueField: 'seed_rate_direct_value' | 'seed_rate_pre_cultivation_value';
  unitField: 'seed_rate_direct_unit' | 'seed_rate_pre_cultivation_unit';
  safetyField: 'sowing_calculation_safety_percent_direct' | 'sowing_calculation_safety_percent_pre_cultivation';
  showSeedSafetyMargin: boolean;
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  seedRateUnitConstraints?: Partial<SeedRateUnitConstraints> | null;
}) {
  const rateHighlightSx = getFieldHighlightSx?.([valueField, unitField]);
  const selectedUnit = toSeedRateUnitSelectValue(formData[unitField]);
  const valueInputProps = getSeedRateValueInputProps(selectedUnit || null, seedRateUnitConstraints);
  const measurements = useMeasurements();
  // A metric project shows every rate as stored, so one field serves all units.
  const kind = measurements.system === 'metric' ? null : seedRateKind(selectedUnit);
  const value = formData[valueField];
  const changeUnit = (unit: SeedRateUnit | null) => {
    if (typeof value === 'number') {
      const switched = withSwitchedUnit(value, kind, seedRateKind(unit), measurements);
      if (switched !== value) onChange(valueField, switched);
    }
    onChange(unitField, unit as Crop[typeof unitField]);
  };
  const valueFieldProps = {
    sx: mergeVarietyFieldSx(formGridFieldSx, rateHighlightSx),
    'data-demand-field': valueField,
    label: t('form.seedAmountLabel'),
    value,
    onValueChange: (entered: number | null) => onChange(valueField, entered),
    error: Boolean(errors[valueField]),
    helperText: errors[valueField],
    slotProps: { htmlInput: valueInputProps },
  };

  return (
    <>
      <Typography variant="subtitle1">{title}</Typography>
      <Box sx={formGridSx}>
        {kind ? <MeasurementField key={kind} kind={kind} {...valueFieldProps} /> : <LocalizedDecimalField {...valueFieldProps} />}

        <FormControl data-demand-field={unitField} sx={mergeVarietyFieldSx(formGridFieldSx, rateHighlightSx)} error={Boolean(errors[unitField])}>
          <InputLabel id={`crop-${unitField}-label`} shrink>{t('form.seedUnitLabel')}</InputLabel>
          <Select
            fullWidth
            labelId={`crop-${unitField}-label`}
            value={toSeedRateUnitSelectValue(formData[unitField])}
            label={t('form.seedUnitLabel')}
            aria-describedby={errors[unitField] ? `crop-${unitField}-error` : undefined}
            onChange={(e) => changeUnit((e.target.value || null) as SeedRateUnit | null)}
            renderValue={(selected) => {
              if (!selected) {
                return (
                  <Typography component="span" color="text.secondary">
                    {t('form.seedUnitPlaceholder')}
                  </Typography>
                );
              }
              return SEED_RATE_UNITS.includes(selected) ? formatSeedUnitLabel(selected, t, measurements) : '';
            }}
            displayEmpty
          >
            {SEED_RATE_UNITS.map((unit) => (
              <MenuItem key={unit} value={unit}>{formatSeedUnitLabel(unit, t, measurements)}</MenuItem>
            ))}
          </Select>
          {errors[unitField] ? (
            <FormHelperText id={`crop-${unitField}-error`} error>{errors[unitField]}</FormHelperText>
          ) : null}
        </FormControl>

        {showSeedSafetyMargin && (
          <LocalizedDecimalField
            sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.(safetyField))}
            label={t('form.sowingCalculationSafetyPercentLabel')}
            value={formData[safetyField]}
            onValueChange={(value) => onChange(safetyField, value)}
            error={Boolean(errors[safetyField])}
            helperText={errors[safetyField]}
          />
        )}
      </Box>
    </>
  );
}

export function SeedingSection({
  formData,
  errors,
  onChange,
  t,
  getFieldHighlightSx,
  getFieldPinProps,
  seedRateUnitConstraints,
  showSeedSafetyMargin = true,
}: SeedingSectionProps) {
  const cultivationTypes = formData.cultivation_types ?? (formData.cultivation_type ? [formData.cultivation_type] : []);
  const showsDirect = cultivationTypes.includes('direct_sowing');
  const showsPreCultivation = cultivationTypes.includes('pre_cultivation');
  const thousandKernelWeightPin = getFieldPinProps?.('thousand_kernel_weight_g');

  return (
    <>
      <Typography variant="h6" sx={{ mt: 1 }}>{t('form.seedRateSectionTitle')}</Typography>

      {showsDirect && (
        <SeedRateBlock
          title={t('form.seedRateDirectSectionTitle')}
          valueField="seed_rate_direct_value"
          unitField="seed_rate_direct_unit"
          safetyField="sowing_calculation_safety_percent_direct"
          showSeedSafetyMargin={showSeedSafetyMargin}
          formData={formData}
          errors={errors}
          onChange={onChange}
          t={t}
          getFieldHighlightSx={getFieldHighlightSx}
          seedRateUnitConstraints={seedRateUnitConstraints}
        />
      )}

      {showsPreCultivation && (
        <SeedRateBlock
          title={t('form.seedRatePreCultivationSectionTitle')}
          valueField="seed_rate_pre_cultivation_value"
          unitField="seed_rate_pre_cultivation_unit"
          safetyField="sowing_calculation_safety_percent_pre_cultivation"
          showSeedSafetyMargin={showSeedSafetyMargin}
          formData={formData}
          errors={errors}
          onChange={onChange}
          t={t}
          getFieldHighlightSx={getFieldHighlightSx}
          seedRateUnitConstraints={seedRateUnitConstraints}
        />
      )}

      <Box sx={formGridSx}>
        <LocalizedDecimalField
          sx={mergeVarietyFieldSx(
            formGridFieldSx,
            getFieldHighlightSx?.('thousand_kernel_weight_g'),
            thousandKernelWeightPin?.fieldSx,
          )}
          data-demand-field="thousand_kernel_weight_g"
          label={t('form.thousandKernelWeightLabel')}
          value={formData.thousand_kernel_weight_g}
          onValueChange={(value) => onChange('thousand_kernel_weight_g', value ?? undefined)}
          formatOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS}
          error={Boolean(errors.thousand_kernel_weight_g)}
          helperText={errors.thousand_kernel_weight_g}
          slotProps={{
            // Stays above the field, where it does not run under the info button.
            inputLabel: { shrink: true },
            input: {
              endAdornment: buildFieldEndAdornment(
                <FieldInfoButton
                  title={t('form.thousandKernelWeightHelp')}
                  ariaLabel={t('form.fieldInfoAriaLabel', { field: t('form.thousandKernelWeightLabel') })}
                />,
                thousandKernelWeightPin,
              ),
            },
          }}
        />
      </Box>

    </>
  );
}
