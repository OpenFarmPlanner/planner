import { Box, Typography, type SxProps, type Theme } from '@mui/material';
import type { ReactNode } from 'react';
import type { CultivationType } from '../api/types';
import { formatAnnualHarvestWindow } from './annualHarvestWindow';
import { ValueWithLibraryPin } from './LibraryPinIndicator';
import type { ValueSource } from './CropSeedDetails';
import { formatNumber } from './cropDetailFormatters';
import { hasDetailValue } from './cropDetailFieldVisibility';
import { varietySpecificValueHighlightSx } from './varietyValueAccent';

const PROPAGATION_DURATION_FIELD = ['propagation_duration_days', 'form.propagationDurationDays'] as const;
const TIMING_DURATION_FIELDS = [
  PROPAGATION_DURATION_FIELD,
  ['growth_duration_days', 'form.growthDurationDays'],
  ['harvest_duration_days', 'form.harvestDurationDays'],
] as const;
type DurationField = typeof TIMING_DURATION_FIELDS[number][0];
type TimingField = DurationField | 'annual_harvest_window' | 'first_harvest_delay_years';

export function CropTimingDetails({
  cultivationTypes, cultivationSource, cultivationPin, cultivationEndAdornment, isPerennial, annualWindow, delay, value, source, pin, valueEndAdornment, locale, t, sx,
}: {
  cultivationTypes: CultivationType[];
  cultivationSource?: ValueSource | null;
  cultivationPin?: ReactNode;
  cultivationEndAdornment?: ReactNode;
  isPerennial?: boolean;
  annualWindow?: string;
  delay?: number | null;
  value: (field: DurationField) => number | null | undefined;
  source?: (field: TimingField) => ValueSource | null;
  pin?: (field: TimingField) => ReactNode;
  valueEndAdornment?: (field: TimingField, label: string) => ReactNode;
  locale: string;
  t: (key: string) => string;
  sx?: SxProps<Theme>;
}) {
  const durations = isPerennial && annualWindow ? [PROPAGATION_DURATION_FIELD] : TIMING_DURATION_FIELDS;
  const fieldValue = (content: ReactNode, origin?: ValueSource | null, marker?: ReactNode, endAdornment?: ReactNode) => (
    <ValueWithLibraryPin pin={marker} secondPin={endAdornment}>
      <Typography variant="body1" sx={origin === 'ownValue' ? varietySpecificValueHighlightSx : undefined}>{content}</Typography>
    </ValueWithLibraryPin>
  );
  return <Box sx={sx ?? { display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
    {cultivationTypes.length ? <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary">{t('form.cultivationType')}</Typography>
      {fieldValue(cultivationTypes.map(type => t(type === 'pre_cultivation' ? 'form.cultivationTypePreCultivation' : 'form.cultivationTypeDirectSowing')).join(', '), cultivationSource, cultivationPin, cultivationEndAdornment)}
    </Box> : null}
    {isPerennial && annualWindow ? <Box>
      <Typography variant="body2" color="text.secondary">{t('annualHarvest.window')}</Typography>
      {fieldValue(formatAnnualHarvestWindow(annualWindow, locale), source?.('annual_harvest_window'), pin?.('annual_harvest_window'), valueEndAdornment?.('annual_harvest_window', t('annualHarvest.window')))}
    </Box> : null}
    {isPerennial && delay != null ? <Box>
      <Typography variant="body2" color="text.secondary">{t('annualHarvest.delay')}</Typography>
      {fieldValue(`${formatNumber(delay, t, locale)} ${t('detail.units.years')}`, source?.('first_harvest_delay_years'), pin?.('first_harvest_delay_years'), valueEndAdornment?.('first_harvest_delay_years', t('annualHarvest.delay')))}
    </Box> : null}
    {durations.filter(([field]) => hasDetailValue(value(field))).map(([field, label]) => <Box key={field}>
      <Typography variant="body2" color="text.secondary">{t(label)}</Typography>
      {fieldValue(`${formatNumber(value(field), t, locale)} ${t('detail.units.days')}`, source?.(field), pin?.(field), valueEndAdornment?.(field, t(label)))}
    </Box>)}
  </Box>;
}
