import { Box, Typography } from '@mui/material';

import type { Crop } from '../api/types';
import { cropGrowthDuration } from './growthDurations';
import { useTranslation } from '../i18n';
import {
  computedHarvestYearSegments,
  formatTimingWindowEnvironmentGroup,
  timingWindowEnvironmentGroups,
  timingWindowYearSegments,
  type YearSegment,
} from './timingWindows';
import { collectKinds, perennialAnnualHarvestYearSegments, type KindWindows } from './timingWindowKinds';
import {
  TIMING_WINDOW_LANE_COLORS,
  computedHarvestSegmentSx,
  timingWindowDetailGridSx,
  timingWindowLaneGridSx,
  timingWindowTrackSx,
} from './timingWindowStyles';
import { getEffectiveCropValue } from './varietyValueSource';
import { varietySpecificValueHighlightSx } from './varietyValueAccent';

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;


interface CropTimingWindowsDetailProps {
  crop: Crop;
  /** Whether a Sorte is shown; its own windows get the variety highlight. */
  isVarietyView: boolean;
}

const segmentPosition = (segment: YearSegment) => ({
  position: 'absolute',
  top: 0,
  bottom: 0,
  left: `${segment.start * 100}%`,
  width: `${(segment.end - segment.start) * 100}%`,
}) as const;

/**
 * Year bar, January to December of `year`: one labelled lane per kind with
 * windows (or a perennial's annual harvest window as the solid harvest lane),
 * plus the calculated harvest, hatched as derived, when no harvest lane exists.
 */
export function TimingWindowYearBar({
  kinds,
  harvest,
  annualHarvest = [],
  year,
}: {
  kinds: KindWindows[];
  harvest: YearSegment[];
  annualHarvest?: YearSegment[];
  year: number;
}) {
  const { t } = useTranslation(['crops', 'common']);
  const lanes = [
    ...kinds.map(({ kind, windows }) => ({ kind, segments: timingWindowYearSegments(windows, year) })),
    ...(annualHarvest.length > 0 && !kinds.some(({ kind }) => kind === 'harvest')
      ? [{ kind: 'harvest' as const, segments: annualHarvest }]
      : []),
  ];
  return (
    <Box role="img" aria-label={t('crops:timingWindows.yearBarLabel', { year })} sx={timingWindowLaneGridSx}>
      <Box />
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))' }} aria-hidden>
        {MONTH_KEYS.map((key) => (
          <Typography
            key={key}
            variant="caption"
            color="text.secondary"
            sx={{ textAlign: 'center', overflow: 'hidden', whiteSpace: 'nowrap' }}
          >
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{t(`common:monthsShort.${key}`)}</Box>
            <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{t(`common:monthsShort.${key}`).slice(0, 1)}</Box>
          </Typography>
        ))}
      </Box>
      {lanes.map(({ kind, segments }) => (
        <Box key={kind} sx={{ display: 'contents' }} data-testid={`timing-window-lane-${kind}`}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {t(`crops:timingWindows.categoryHeadings.${kind}`)}
          </Typography>
          <Box sx={timingWindowTrackSx}>
            {segments.map((segment, index) => (
              <Box key={index} data-testid="timing-window-segment" sx={{ ...segmentPosition(segment), bgcolor: TIMING_WINDOW_LANE_COLORS[kind] }} />
            ))}
          </Box>
        </Box>
      ))}
      {annualHarvest.length === 0 && harvest.length > 0 ? (
        <Box sx={{ display: 'contents' }} data-testid="timing-window-lane-computed-harvest">
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ fontStyle: 'italic', overflowWrap: 'anywhere' }}
          >
            {t('crops:timingWindows.computedHarvest')}
          </Typography>
          <Box sx={timingWindowTrackSx}>
            {harvest.map((segment, index) => (
              <Box key={index} data-testid="timing-window-segment" sx={{ ...segmentPosition(segment), ...computedHarvestSegmentSx }} />
            ))}
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * The crop detail's "Saisonale Zeiträume" section, titled and labelled like
 * the editor (short activity names): the effective windows per kind as text
 * and, below, a year bar. Week windows are drawn in the current year. For
 * perennials, an effective annual harvest window is drawn as the solid harvest
 * lane in the year bar without repeating its dates as text here.
 */
export function CropTimingWindowsDetail({ crop, isVarietyView }: CropTimingWindowsDetailProps) {
  const { t } = useTranslation(['crops', 'common', 'hierarchy']);
  const kinds = collectKinds(crop);
  const year = new Date().getFullYear();
  const annualHarvest = perennialAnnualHarvestYearSegments(crop, year);
  const hasHarvestLane = annualHarvest.length > 0 || kinds.some(({ kind }) => kind === 'harvest');
  const computedHarvest = hasHarvestLane ? [] : computedHarvestYearSegments(
    kinds.flatMap(({ windows }) => windows),
    {
      growthDurationDays: {
        direct_sowing: cropGrowthDuration(crop, 'direct_sowing').days,
        pre_cultivation: cropGrowthDuration(crop, 'pre_cultivation').days,
      },
      harvestDurationDays: getEffectiveCropValue(crop, 'harvest_duration_days'),
      propagationDurationDays: getEffectiveCropValue(crop, 'propagation_duration_days'),
    },
    year,
  );

  if (kinds.length === 0 && annualHarvest.length === 0) {
    return null;
  }

  return (
    <Box sx={{ mb: 3 }} data-testid="crop-timing-windows-detail">
      <Typography variant="h6" gutterBottom>
        {t('crops:timingWindows.sectionTitle')}
      </Typography>
      {kinds.length > 0 ? (
        <Box sx={timingWindowDetailGridSx}>
          {kinds.map(({ kind, windows }) => (
            <Box key={kind}>
              <Typography variant="body2" color="text.secondary">
                {t(`crops:timingWindows.categoryHeadings.${kind}`)}
              </Typography>
              {timingWindowEnvironmentGroups(windows).map((group) => (
                <Typography
                  key={group.environment ?? 'general'}
                  variant="body1"
                  sx={isVarietyView && !group.windows.every((window) => window.inherited)
                    ? varietySpecificValueHighlightSx : undefined}
                >
                  {formatTimingWindowEnvironmentGroup(group.environment, group.windows, t)}
                </Typography>
              ))}
            </Box>
          ))}
        </Box>
      ) : null}
      <TimingWindowYearBar kinds={kinds} harvest={computedHarvest} annualHarvest={annualHarvest} year={year} />
    </Box>
  );
}
