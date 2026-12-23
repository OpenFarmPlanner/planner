import { Box, Paper, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { CANVAS_TOOL_SIZE, CANVAS_TOOLS_GAP, CANVAS_TOOLS_INSET } from './GraphicalCanvasTools';
import { getMetricScaleBar } from './graphicalViewport';

export const SCALE_INDICATOR_CLEARANCE = 42;
/**
 * Shortest canvas that holds the scale bar below the canvas controls: top inset, layers button, gap,
 * collapsed canvas tools, then the scale bar. On a shorter one it gives way and moves beside the
 * legend button, clear of that column (#2372).
 */
export const SCALE_INDICATOR_MIN_CANVAS_HEIGHT = CANVAS_TOOLS_INSET + CANVAS_TOOL_SIZE + CANVAS_TOOLS_GAP
  + CANVAS_TOOL_SIZE + SCALE_INDICATOR_CLEARANCE;

export function GraphicalScaleIndicator({ scale, compact, visible, besideLegend = false }: {
  scale: number;
  compact: boolean;
  visible: boolean;
  besideLegend?: boolean;
}) {
  const { t } = useTranslation('fields');
  const maxBarWidth = compact ? 72 : 96;
  const bar = visible ? getMetricScaleBar(scale, maxBarWidth) : null;
  if (!bar) return null;
  const unit = bar.meters < 1 ? 'centimeter' : 'meter';
  const distance = formatLocalizedNumber(unit === 'centimeter' ? bar.meters * 100 : bar.meters,
    getActiveFormattingLocale(), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });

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
