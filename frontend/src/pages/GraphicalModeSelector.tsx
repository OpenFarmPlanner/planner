import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Box, ToggleButton, ToggleButtonGroup } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ParkOutlinedIcon from '@mui/icons-material/ParkOutlined';
import { AppTooltip } from '../components/AppTooltip';
import { segmentedToggleButtonGroupSx, segmentedToggleButtonSx } from '../components/buttons/segmentedControlStyles';
import { TOOLBAR_ACTION_MIN_HEIGHT } from '../components/buttons/ResponsiveToolbarAction';
import { useTranslation } from '../i18n';

export type GraphicalWorkspaceMode = 'planning' | 'areas';

const asArray = (sx: SxProps<Theme>) => (Array.isArray(sx) ? sx : [sx]);

/** The toolbar shows the option texts from this container width; narrower toolbars keep the icons. */
export const GRAPHIC_MODE_LABEL_QUERY = '@container growing-areas-toolbar (min-width: 40rem)';

/**
 * Reports whether a label element is currently rendered, so an icon-only option alone gets a
 * tooltip (#1993): a visible text label already names the option.
 */
function useRenderedLabel() {
  const [rendered, setRendered] = useState(true);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    const measure = () => setRendered(node.offsetWidth > 0);
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(measure);
      observer.current.observe(node);
    }
  }, []);
  return [rendered, ref] as const;
}

/**
 * The two mutually exclusive Graphic modes (#1993): Planning is the ordinary workspace, Edit areas
 * unlocks physical changes. The selected option has the selected styling and `aria-pressed`.
 */
export function GraphicalModeSelector({ mode, onChange, areasDisabledReason }: {
  mode: GraphicalWorkspaceMode;
  onChange: (mode: GraphicalWorkspaceMode) => void;
  /** Why Edit areas cannot be entered right now, e.g. while a planting draft is open. */
  areasDisabledReason?: string | null;
}) {
  const { t } = useTranslation('fields');
  const [labelled, labelRef] = useRenderedLabel();
  const option = (value: GraphicalWorkspaceMode, label: string, icon: ReactNode, disabledReason?: string | null) => {
    const button = (
      <ToggleButton value={value} aria-label={label} disabled={Boolean(disabledReason)}
        sx={[...asArray(segmentedToggleButtonSx), {
          minHeight: TOOLBAR_ACTION_MIN_HEIGHT, minWidth: TOOLBAR_ACTION_MIN_HEIGHT, gap: 0.75, px: 1.25,
          whiteSpace: 'nowrap', '& [data-mode-label]': { display: 'none' },
          [GRAPHIC_MODE_LABEL_QUERY]: { px: 1.5, '& [data-mode-label]': { display: 'inline' } },
        }]}>
        {icon}
        <Box component="span" data-mode-label aria-hidden="true" ref={value === 'planning' ? labelRef : undefined}>{label}</Box>
      </ToggleButton>
    );
    // Always the same wrapper, so a resize across the label width never remounts a focused option.
    return (
      <AppTooltip key={value} title={disabledReason ?? (labelled ? '' : label)} describeChild={Boolean(disabledReason)}>
        <Box component="span" sx={{ display: 'inline-flex' }}>{button}</Box>
      </AppTooltip>
    );
  };
  return (
    <ToggleButtonGroup exclusive size="small" value={mode} aria-label={t('graphical.viewMode')}
      data-testid="graphical-mode-selector"
      onChange={(_, next: GraphicalWorkspaceMode | null) => { if (next && next !== mode) onChange(next); }}
      sx={[...asArray(segmentedToggleButtonGroupSx), { flexShrink: 0 }]}>
      {option('planning', t('graphical.mode.planning'), <ParkOutlinedIcon fontSize="small" />)}
      {option('areas', t('graphical.locationEditModeAction'), <EditOutlinedIcon fontSize="small" />, areasDisabledReason)}
    </ToggleButtonGroup>
  );
}
