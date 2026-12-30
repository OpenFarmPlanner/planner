import { Box, Typography } from '@mui/material';
import type { UnplacedLayoutPlan } from '../api/types';
import { useTranslation } from '../i18n';
import { useMeasurements } from '../hooks/useMeasurements';
import { formatSeasonCopyMeasurement, formatSeasonCopyNumber } from './formatSeasonCopyNumber';
import { SeasonCopyDetails } from './SeasonCopyPreviewSection';

interface SeasonCopyUnplacedLayoutsProps {
  plans: readonly UnplacedLayoutPlan[];
  testId: string;
}

/** The plans copied without their crop layout, with any change of area or plant count. */
export function SeasonCopyUnplacedLayouts({ plans, testId }: SeasonCopyUnplacedLayoutsProps) {
  const { t } = useTranslation(['navigation', 'hierarchy']);
  const measurements = useMeasurements();
  if (plans.length === 0) return null;
  const change = (key: 'areaChange' | 'countChange', old: number | null, next: number | null) => {
    const shown = (value: number | null) => (key === 'areaChange'
      ? formatSeasonCopyMeasurement(value, 'area', measurements) : formatSeasonCopyNumber(value));
    return old === next ? null : (
      <Typography variant="body2">
        {t(`hierarchy:parcelRotation.${key}`, {
          old: shown(old), next: shown(next), unit: measurements.unit('area'),
        })}
      </Typography>
    );
  };

  return (
    <Box data-testid={testId} sx={{ overflowWrap: 'anywhere' }}>
      <SeasonCopyDetails label={t('navigation:seasonSwitcher.copyDialog.unplacedLayouts', { count: plans.length })}>
        {plans.map(plan => (
          <Box component="li" key={plan.source_plan_id}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {plan.crop || '–'} · {plan.source_bed}
              {plan.target_bed_id !== null && plan.target_bed_id !== plan.source_bed_id
                ? ` → ${plan.target_bed}` : null}
            </Typography>
            {plan.source_bed_id !== null && plan.target_bed_id === null && (
              <Typography variant="body2">{t('navigation:seasonSwitcher.copyDialog.unplacedLayoutWithoutBed')}</Typography>
            )}
            {change('areaChange', plan.old_area_sqm, plan.new_area_sqm)}
            {change('countChange', plan.old_plant_count, plan.new_plant_count)}
          </Box>
        ))}
      </SeasonCopyDetails>
    </Box>
  );
}
