import { Box, Typography } from '@mui/material';
import type { Crop } from '../../api/types';
import type { TFunction } from 'i18next';
import { formGridDoubleColumnSx, formGridFieldSx, formGridSx } from './styles.tsx';
import { MeasurementField } from '../../components/inputs/MeasurementField';
import { MeasurementRangeField } from '../../components/inputs/MeasurementRangeField';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { useMeasurements } from '../../hooks/useMeasurements';
import { toFiniteNumber } from '../cropMeasurements';
import { SpacingField } from '../SpacingField';

interface SpacingFieldsProps {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
}

interface SpacingDetailFieldsProps extends SpacingFieldsProps {
  showEstimatedCanopy: boolean;
  inheritedCanopy?: Crop['estimated_canopy_diameter_m'];
}

/** Distance within the row and between rows. */
export function SpacingSection({
  formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps,
}: SpacingFieldsProps) {
  const measurements = useMeasurements();
  const isMetric = measurements.system === 'metric';
  const spacingUnit = measurements.unit('smallLength');
  // Metric spacings are whole centimetres.
  const enteredSpacing = (value: number | null) => (
    value === null ? undefined : isMetric ? Math.trunc(value) : value
  );
  const distanceWithinRowPin = getFieldPinProps?.('distance_within_row_cm');
  const rowSpacingPin = getFieldPinProps?.('row_spacing_cm');

  return (
    <>
      <Typography variant="h6" sx={{ mt: 1 }}>{t('form.sectionPlanting')}</Typography>
      <Box sx={formGridSx} role="group" aria-label={t('form.sectionPlanting')}>
        <SpacingField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('distance_within_row_cm'), distanceWithinRowPin?.fieldSx)}
          data-demand-field="distance_within_row_m"
          label={t('form.distanceWithinRowCm', { unit: spacingUnit })}
          placeholder={t('form.distanceWithinRowCmPlaceholder', { value: isMetric ? 40 : 16 })}
          value={formData.distance_within_row_cm}
          onValueChange={value => onChange('distance_within_row_cm', enteredSpacing(value))}
          error={Boolean(errors.distance_within_row_cm)}
          helperText={errors.distance_within_row_cm}
          slotProps={{ input: { endAdornment: distanceWithinRowPin?.endAdornment } }}
        />
        <SpacingField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('row_spacing_cm'), rowSpacingPin?.fieldSx)}
          data-demand-field="row_spacing_m"
          label={t('form.rowSpacingCm', { unit: spacingUnit })}
          placeholder={t('form.rowSpacingCmPlaceholder', { value: isMetric ? 60 : 24 })}
          value={formData.row_spacing_cm}
          onValueChange={value => onChange('row_spacing_cm', enteredSpacing(value))}
          error={Boolean(errors.row_spacing_cm)}
          helperText={errors.row_spacing_cm}
          slotProps={{ input: { endAdornment: rowSpacingPin?.endAdornment } }}
        />
      </Box>
    </>
  );
}

/** Sowing depth and canopy diameter, as items of the caller's form grid. */
export function SpacingDetailFields({
  formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps, showEstimatedCanopy, inheritedCanopy,
}: SpacingDetailFieldsProps) {
  const measurements = useMeasurements();
  const isMetric = measurements.system === 'metric';
  const spacingUnit = measurements.unit('smallLength');
  const sowingDepthPin = getFieldPinProps?.('sowing_depth_cm');
  const sowingDepthMaxPin = getFieldPinProps?.('sowing_depth_max_cm');

  return (
    <>
      <MeasurementRangeField
        kind="smallLength"
        sx={mergeVarietyFieldSx(
          formGridFieldSx,
          getFieldHighlightSx?.(['sowing_depth_cm', 'sowing_depth_max_cm']),
          sowingDepthPin?.fieldSx ?? sowingDepthMaxPin?.fieldSx,
        )}
        label={t('form.sowingDepthCm', { unit: spacingUnit })}
        // null, not undefined: a cleared bound must reach the backend, which
        // then gives it the other bound's value (one depth is a range of one).
        from={{
          value: formData.sowing_depth_cm,
          onValueChange: (value) => onChange('sowing_depth_cm', value ?? null),
          ariaLabel: t('form.sowingDepthMinCm', { unit: spacingUnit }),
          placeholder: t('germination.from'),
          adornment: sowingDepthPin?.button,
        }}
        to={{
          value: formData.sowing_depth_max_cm,
          onValueChange: (value) => onChange('sowing_depth_max_cm', value ?? null),
          ariaLabel: t('form.sowingDepthMaxCm', { unit: spacingUnit }),
          placeholder: t('germination.to'),
          adornment: sowingDepthMaxPin?.button,
        }}
        error={errors.sowing_depth_cm || errors.sowing_depth_max_cm}
        invalidRangeText={t('form.sowingDepthRangeError')}
      />
      {showEstimatedCanopy && (
        <MeasurementField
          sx={formGridDoubleColumnSx}
          label={t('form.canopyDiameter', { unit: measurements.unit('length') })}
          kind="length"
          value={toFiniteNumber(formData.estimated_canopy_diameter_m)}
          placeholder={inheritedCanopy == null ? undefined : measurements.input(Number(inheritedCanopy), 'length')}
          slotProps={{ inputLabel: { shrink: true } }}
          onValueChange={value => onChange('estimated_canopy_diameter_m',
            value === null || !isMetric ? value : Number(value.toFixed(2)))}
          error={Boolean(errors.estimated_canopy_diameter_m)}
          helperText={errors.estimated_canopy_diameter_m}
        />
      )}
    </>
  );
}
