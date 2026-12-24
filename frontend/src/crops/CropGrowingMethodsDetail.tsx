import { Box, Typography } from '@mui/material';

import type { Crop, CropGrowingMethod, EffectiveCropTimingWindow } from '../api/types';
import { useTranslation } from '../i18n';
import { effectiveCropPlanningType } from './planningType';
import { growingMethodWindowKinds, offeredGrowingMethods } from './growingMethods';
import type { KindWindows } from './timingWindowKinds';
import {
  computedHarvestYearSegments,
  formatTimingWindowEnvironmentGroup,
  methodTimingWindows,
  timingWindowEnvironmentGroups,
  windowsOfKind,
} from './timingWindows';
import { TimingWindowYearBar } from './CropTimingWindowsDetail';
import { timingWindowDetailGridSx } from './timingWindowStyles';
import { getEffectiveCropValue } from './varietyValueSource';
import { formatDistance, formatNumber } from './cropDetailFormatters';

const CULTIVATION_LABEL_KEYS = {
  pre_cultivation: 'crops:form.cultivationTypePreCultivation',
  direct_sowing: 'crops:form.cultivationTypeDirectSowing',
} as const;

/** Labelled and formatted like the crop's own values in the detail. */
const VALUE_FIELDS = [
  ['growth_duration_days', 'crops:form.growthDurationDays', 'days'],
  ['harvest_duration_days', 'crops:form.harvestDurationDays', 'days'],
  ['propagation_duration_days', 'crops:form.propagationDurationDays', 'days'],
  ['distance_within_row_cm', 'crops:detail.fields.distanceWithinRow', 'centimeters'],
  ['row_spacing_cm', 'crops:detail.fields.rowSpacing', 'centimeters'],
] as const;

const formatValue = (value: number, unit: 'days' | 'centimeters', t: (key: string) => string): string => (
  `${unit === 'days' ? formatNumber(value, t) : formatDistance(value, t)} ${t(`crops:detail.units.${unit}`)}`
);

/** The method's windows per kind it plans with, the crop's where it has none of a kind. */
function methodKinds(crop: Crop, method: CropGrowingMethod): KindWindows[] {
  const cropWindows: EffectiveCropTimingWindow[] = crop.effective_timing_windows
    ?? (crop.timing_windows ?? []).map((window) => ({ ...window, inherited: false }));
  const own = method.timing_windows.map((window) => ({ ...window, inherited: false }));
  const windows = methodTimingWindows(cropWindows, own);
  const isPerennial = effectiveCropPlanningType(crop) === 'perennial';
  return growingMethodWindowKinds(method.cultivation_type)
    .filter((kind) => kind !== 'harvest' || !isPerennial)
    .map((kind) => ({ kind, windows: windowsOfKind(windows, kind), inherited: false }))
    .filter((entry) => entry.windows.length > 0);
}

function MethodDetail({ crop, method }: { crop: Crop; method: CropGrowingMethod }) {
  const { t } = useTranslation(['crops', 'common', 'hierarchy']);
  const kinds = methodKinds(crop, method);
  const year = new Date().getFullYear();
  const durations = {
    growthDurationDays: method.growth_duration_days ?? getEffectiveCropValue(crop, 'growth_duration_days'),
    harvestDurationDays: method.harvest_duration_days ?? getEffectiveCropValue(crop, 'harvest_duration_days'),
    propagationDurationDays: method.propagation_duration_days ?? getEffectiveCropValue(crop, 'propagation_duration_days'),
  };
  const harvest = kinds.some(({ kind }) => kind === 'harvest')
    ? [] : computedHarvestYearSegments(kinds.flatMap(({ windows }) => windows), durations, year);
  const values = VALUE_FIELDS.filter(([field]) => method[field] != null);
  return (
    <Box component="li" sx={{ minWidth: 0 }} data-testid="crop-growing-method-detail">
      <Typography variant="subtitle1" component="h4" sx={{ overflowWrap: 'anywhere' }}>
        {method.name}
        <Typography component="span" variant="body2" color="text.secondary">
          {` · ${t(CULTIVATION_LABEL_KEYS[method.cultivation_type])}`}
        </Typography>
      </Typography>
      {values.length > 0 || kinds.length > 0 ? (
        <Box sx={timingWindowDetailGridSx}>
          {values.map(([field, labelKey, unit]) => (
            <Box key={field}>
              <Typography variant="body2" color="text.secondary">{t(labelKey)}</Typography>
              <Typography variant="body1">{formatValue(method[field]!, unit, t)}</Typography>
            </Box>
          ))}
          {kinds.map(({ kind, windows }) => (
            <Box key={kind}>
              <Typography variant="body2" color="text.secondary">
                {t(`crops:timingWindows.categoryHeadings.${kind}`)}
              </Typography>
              {timingWindowEnvironmentGroups(windows).map((group) => (
                <Typography key={group.environment ?? 'general'} variant="body1">
                  {formatTimingWindowEnvironmentGroup(group.environment, group.windows, t)}
                </Typography>
              ))}
            </Box>
          ))}
        </Box>
      ) : null}
      {kinds.length > 0 ? <TimingWindowYearBar kinds={kinds} harvest={harvest} year={year} /> : null}
    </Box>
  );
}

/**
 * The crop detail's growing methods (#2912): each method with its values and
 * its own year bar. Nothing shows for a crop without methods; a Sorte shows
 * its Kultur's.
 */
export function CropGrowingMethodsDetail({ crop }: { crop: Crop }) {
  const { t } = useTranslation(['crops']);
  const methods = offeredGrowingMethods(crop);
  if (methods.length === 0) return null;
  const inherited = (crop.effective_growing_methods ?? []).some((method) => method.inherited);
  return (
    <Box sx={{ mb: 3 }} data-testid="crop-growing-methods-detail">
      <Typography variant="h6" gutterBottom>{t('crops:growingMethods.sectionTitle')}</Typography>
      {inherited ? (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {t('crops:growingMethods.inheritedHint')}
        </Typography>
      ) : null}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {methods.map((method, index) => <MethodDetail key={method.id ?? index} crop={crop} method={method} />)}
      </Box>
    </Box>
  );
}
