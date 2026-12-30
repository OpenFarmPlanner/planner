import { Box, Paper, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { useMeasurements } from '../hooks/useMeasurements';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { CANVAS_TOOL_SIZE, CANVAS_TOOLS_GAP, CANVAS_TOOLS_INSET } from './GraphicalCanvasTools';
import { getFootScaleBar, getMetricScaleBar, METERS_PER_FOOT } from './graphicalViewport';

export const SCALE_INDICATOR_CLEARANCE = 42;
/**
 * Shortest canvas that holds the scale bar below the canvas controls: top inset, layers button, gap,
 * collapsed canvas tools, then the scale bar. On a shorter one it gives way and moves beside the
 * legend button, clear of that column (#2372).
 */
export const SCALE_INDICATOR_MIN_CANVAS_HEIGHT = CANVAS_TOOLS_INSET + CANVAS_TOOL_SIZE + CANVAS_TOOLS_GAP
  + CANVAS_TOOL_SIZE + SCALE_INDICATOR_CLEARANCE;

function scaleDistance(meters: number, measurements: Measurements): string {
  if (measurements.system !== 'metric') {
    return meters < METERS_PER_FOOT ? measurements.text(meters * 100, 'smallLength') : measurements.text(meters, 'length');
  }
  const unit = meters < 1 ? 'centimeter' : 'meter';
  return formatLocalizedNumber(unit === 'centimeter' ? meters * 100 : meters,
    getActiveFormattingLocale(), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });
}

export function GraphicalScaleIndicator({ scale, compact, visible, besideLegend = false }: {
  scale: number;
  compact: boolean;
  visible: boolean;
  besideLegend?: boolean;
}) {
  const { t } = useTranslation('fields');
  const measurements = useMeasurements();
  const scaleBar = measurements.system === 'metric' ? getMetricScaleBar : getFootScaleBar;
  const maxBarWidth = compact ? 72 : 96;
  const bar = visible ? scaleBar(scale, maxBarWidth) : null;
  if (!bar) return null;
  const distance = scaleDistance(bar.meters, measurements);

  return (
    <Paper data-graphical-annotation-obstacle data-testid="graphical-scale-indicator" elevation={1}
      sx={{ maxWidth: 'min(160px, 55%)', flexShrink: 0, px: 1, py: 0.5,
        // At the end of the legend row; beside the legend button it keeps its place before the boundary hint.
        // There its width is fixed, so zooming does not push that hint sideways (its padding is px: 1).
        ...(besideLegend ? { width: (theme) => `calc(${maxBarWidth}px + ${theme.spacing(2)})` } : { order: 1, ml: 'auto' }),
        borderRadius: 1.5, textAlign: 'center', color: 'text.primary', lineHeight: 1 }}>
      <Box role="img" aria-label={`${t('graphical.scaleBar.label')} · ${distance}`}>
        <Typography aria-hidden variant="caption" sx={{ display: 'block', whiteSpace: 'nowrap' }}>{distance}</Typography>
        <Box aria-hidden data-testid="graphical-metric-scale-bar"
          sx={{ width: `${bar.width}px`, mx: 'auto', height: 5, border: '1px solid', borderTop: 0, boxSizing: 'border-box' }} />
      </Box>
    </Paper>
  );
}
