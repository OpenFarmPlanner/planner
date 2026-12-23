import { Box, Paper, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { getMetricScaleBar } from './graphicalViewport';

export const SCALE_INDICATOR_CLEARANCE = 42;
/**
 * Shortest canvas that holds the scale bar below the canvas controls: top inset 12, layers button 44,
 * gap 8, collapsed canvas tools 44, then the scale bar. On a shorter one it gives way and moves beside
 * the legend button, clear of that column (#2372).
 */
export const SCALE_INDICATOR_MIN_CANVAS_HEIGHT = 12 + 44 + 8 + 44 + SCALE_INDICATOR_CLEARANCE;

export function GraphicalScaleIndicator({ scale, compact, visible, besideLegend = false }: {
  scale: number;
  compact: boolean;
  visible: boolean;
  besideLegend?: boolean;
}) {
  const { t } = useTranslation('fields');
  const bar = visible ? getMetricScaleBar(scale, compact ? 72 : 96) : null;
  if (!bar) return null;
  const unit = bar.meters < 1 ? 'centimeter' : 'meter';
  const distance = formatLocalizedNumber(unit === 'centimeter' ? bar.meters * 100 : bar.meters,
    getActiveFormattingLocale(), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 });

  return (
    <Paper data-graphical-annotation-obstacle data-testid="graphical-scale-indicator" elevation={1}
      sx={{ maxWidth: 'min(160px, 55%)', flexShrink: 0, px: 1, py: 0.5,
        // At the end of the legend row; beside the legend button it keeps its place before the boundary hint.
        ...(!besideLegend && { order: 1, ml: 'auto' }),
        borderRadius: 1.5, textAlign: 'center', color: 'text.primary', lineHeight: 1 }}>
      <Box role="img" aria-label={`${t('graphical.scaleBar.label')} · ${distance}`}>
        <Typography aria-hidden variant="caption" sx={{ display: 'block', whiteSpace: 'nowrap' }}>{distance}</Typography>
        <Box aria-hidden data-testid="graphical-metric-scale-bar"
          sx={{ width: `${bar.width}px`, mx: 'auto', height: 5, border: '1px solid', borderTop: 0, boxSizing: 'border-box' }} />
      </Box>
    </Paper>
  );
}
