import { Box, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useTranslation } from '../i18n';
import { useMeasurements } from '../hooks/useMeasurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import type { CropLayoutPlantingValues } from './cropLayoutPlantingValues';

const LINES = [
  { key: 'areaSqm', label: 'graphical.cropLayout.valueSummary.area', kind: 'area', digits: 2 },
  { key: 'rowCount', label: 'graphical.cropLayout.valueSummary.rowCount', kind: null, digits: 0 },
  { key: 'rowLengthM', label: 'graphical.cropLayout.valueSummary.rowLength', kind: 'length', digits: 2 },
  { key: 'rowMetres', label: 'graphical.cropLayout.valueSummary.rowMetres', kind: 'length', digits: 2 },
  { key: 'plants', label: 'graphical.cropLayout.valueSummary.plants', kind: null, digits: 0 },
] as const;

// The German word for the total row length contains the metre.
const ROW_FEET_LABEL = 'graphical.cropLayout.valueSummary.rowFeet';

/**
 * The planting values of the selected layout (#2348, #2485): a compact aligned summary placed
 * directly below the selection heading/context. Unchanged values show once; changed values show
 * previous → proposed with units and non-color emphasis without shifting surrounding layout.
 */
export function GraphicalCropLayoutValues({ current, saved, partCount, compact = false }: {
  current: CropLayoutPlantingValues;
  /** The plan's saved values, when the draft changes them. */
  saved: CropLayoutPlantingValues | null;
  /** When the plan has several layouts, name the aggregate scope beside the heading (#2299). */
  partCount?: number;
  /** Denser padding for touch bottom sheets and short viewports. */
  compact?: boolean;
}) {
  const { t } = useTranslation('fields');
  const measurements = useMeasurements();
  // One row's length repeats the total of a single row.
  const singleRow = current.rowCount === 1 && (saved?.rowCount ?? 1) === 1;
  const lines = LINES.flatMap(({ key, label, kind, digits }) => {
    const value = current[key];
    if (value === null || (key === 'rowLengthM' && singleRow)) return [];
    const number = (metric: number) => (kind ? measurements.number(metric, kind, { maximumFractionDigits: digits })
      : formatLocalizedNumber(metric, measurements.locale, { maximumFractionDigits: digits }));
    const before = saved?.[key] ?? null;
    const changed = before !== null && number(before) !== number(value);
    const raw = changed ? `${number(before)} → ${number(value)}` : number(value);
    const valueText = kind ? `${raw} ${measurements.unit(kind)}` : raw;
    return [{ key, label: t(key === 'rowMetres' && measurements.system !== 'metric' ? ROW_FEET_LABEL : label), changed, valueText }];
  });
  if (!lines.length) return null;
  return (
    <Box component="section" aria-label={t('graphical.cropLayout.values')} data-testid="crop-layout-values"
      sx={{
        width: '100%',
        minWidth: 0,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'surface.surfaceSubtleBackground',
        px: compact ? 0.75 : 1,
        py: compact ? 0.5 : 0.75,
        '@media (max-height: 500px)': { px: 0.75, py: 0.5 },
      }}>
      <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between', columnGap: 1, mb: 0.25 }}>
        <Typography component="h3" variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
          {t('graphical.cropLayout.values')}
        </Typography>
        {partCount !== undefined && partCount > 1 && (
          <Typography component="span" variant="caption" color="text.secondary" sx={{ textAlign: 'end' }}>
            {t('graphical.cropLayout.parts.list', { count: partCount })}
          </Typography>
        )}
      </Stack>
      <Box component="dl" sx={{ display: 'flex', flexDirection: 'column', gap: compact ? 0.125 : 0.25, m: 0 }}>
        {lines.map(line => (
          <Box key={line.key} data-value-key={line.key} data-changed={line.changed || undefined}
            sx={theme => ({
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) minmax(min(44%, 6.5rem), auto)',
              alignItems: 'baseline',
              columnGap: 1,
              px: 0.5,
              py: 0.125,
              mx: -0.5,
              borderRadius: 0.5,
              borderInlineStart: '2px solid',
              borderColor: line.changed ? 'primary.main' : 'transparent',
              bgcolor: line.changed ? alpha(theme.palette.primary.main, 0.08) : 'transparent',
            })}>
            <Typography component="dt" variant="body2"
              color={line.changed ? 'text.primary' : 'text.secondary'}
              sx={{
                minWidth: 0,
                overflowWrap: 'anywhere',
                lineHeight: compact ? 1.25 : 1.35,
                '@media (max-height: 500px)': { lineHeight: 1.25 },
              }}>
              {line.label}
            </Typography>
            <Typography component="dd" variant="body2"
              sx={{
                m: 0,
                textAlign: 'end',
                fontVariantNumeric: 'tabular-nums',
                overflowWrap: 'anywhere',
                fontWeight: line.changed ? 700 : 500,
                color: line.changed ? 'primary.dark' : 'text.primary',
                lineHeight: compact ? 1.25 : 1.35,
                '@media (max-height: 500px)': { lineHeight: 1.25 },
              }}>
              {line.valueText}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
