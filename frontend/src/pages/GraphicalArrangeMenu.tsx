import { useState } from 'react';
import { Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import AlignHorizontalCenterIcon from '@mui/icons-material/AlignHorizontalCenter';
import AlignHorizontalLeftIcon from '@mui/icons-material/AlignHorizontalLeft';
import AlignHorizontalRightIcon from '@mui/icons-material/AlignHorizontalRight';
import AlignVerticalBottomIcon from '@mui/icons-material/AlignVerticalBottom';
import AlignVerticalCenterIcon from '@mui/icons-material/AlignVerticalCenter';
import AlignVerticalTopIcon from '@mui/icons-material/AlignVerticalTop';
import TableRowsIcon from '@mui/icons-material/TableRows';
import ViewWeekIcon from '@mui/icons-material/ViewWeek';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import {
  alignRects, distributeRects, distributionGap, type AlignEdge, type ArrangeMoves, type ArrangeRect, type DistributeAxis,
} from './graphicalArrangement';

const ALIGN: Array<{ edge: AlignEdge; icon: typeof AlignHorizontalLeftIcon }> = [
  { edge: 'left', icon: AlignHorizontalLeftIcon },
  { edge: 'centerX', icon: AlignHorizontalCenterIcon },
  { edge: 'right', icon: AlignHorizontalRightIcon },
  { edge: 'top', icon: AlignVerticalTopIcon },
  { edge: 'centerY', icon: AlignVerticalCenterIcon },
  { edge: 'bottom', icon: AlignVerticalBottomIcon },
];
const DISTRIBUTE: Array<{ axis: DistributeAxis; icon: typeof ViewWeekIcon }> = [
  { axis: 'x', icon: ViewWeekIcon },
  { axis: 'y', icon: TableRowsIcon },
];

/**
 * Align and distribute for the areas of a move draft (#1781), in the move toolbar. Works on the
 * drawn rectangles and previews the distribution gap when the drawing has a metric scale.
 */
export function GraphicalArrangeMenu({ rects, pxPerMeter, disabled = false, onArrange }: {
  /** The selected areas as drawn, with the draft applied. */
  rects: readonly ArrangeRect[];
  pxPerMeter: number | null;
  disabled?: boolean;
  onArrange: (moves: ArrangeMoves) => void;
}) {
  const { t } = useTranslation('fields');
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (rects.length < 2) return null;
  const locale = getActiveFormattingLocale();
  const apply = (moves: ArrangeMoves) => {
    setAnchor(null);
    onArrange(moves);
  };
  return <>
    <AppTooltip title={t('graphical.arrange.label')}>
      <span><IconButton aria-label={t('graphical.arrange.label')} aria-haspopup="menu" aria-expanded={Boolean(anchor)}
        disabled={disabled} onClick={event => setAnchor(event.currentTarget)} sx={{ width: 44, height: 44 }}>
        <AlignHorizontalLeftIcon fontSize="small" /></IconButton></span>
    </AppTooltip>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}
      slotProps={{
        list: {
          'aria-label': t('graphical.arrange.label'),
          sx: { '& .MuiMenuItem-root': { whiteSpace: 'normal', overflowWrap: 'anywhere' } },
        },
      }}>
      {ALIGN.map(({ edge, icon: Icon }) => (
        <MenuItem key={edge} onClick={() => apply(alignRects(rects, edge))} sx={{ minHeight: 44 }}>
          <ListItemIcon><Icon fontSize="small" /></ListItemIcon>
          <ListItemText primary={t(`graphical.arrange.align.${edge}`)} />
        </MenuItem>
      ))}
      {rects.length >= 3 && <Divider />}
      {rects.length >= 3 && DISTRIBUTE.map(({ axis, icon: Icon }) => {
        const label = pxPerMeter === null
          ? t(`graphical.arrange.distribute.${axis}`)
          : t(`graphical.arrange.distributeMetric.${axis}`, {
            gap: formatLocalizedNumber(distributionGap(rects, axis) / pxPerMeter, locale, { maximumFractionDigits: 2 }),
          });
        return (
          <MenuItem key={axis} onClick={() => apply(distributeRects(rects, axis))} sx={{ minHeight: 44 }}>
            <ListItemIcon><Icon fontSize="small" /></ListItemIcon>
            <ListItemText primary={label} />
          </MenuItem>
        );
      })}
    </Menu>
  </>;
}
