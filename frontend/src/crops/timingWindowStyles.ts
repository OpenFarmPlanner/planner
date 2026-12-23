import type { Palette } from '@mui/material/styles';

import type { TimingWindowKind } from '../api/types';

type CropActivityColor = `cropActivity.${keyof Palette['cropActivity'] & string}`;

/**
 * Activity colours of the year bar's lanes, one per kind, from the theme's
 * `cropActivity` tokens. Each lane is also labelled with its kind, so the
 * colour is never the only distinction.
 */
export const TIMING_WINDOW_LANE_COLORS: Record<TimingWindowKind, CropActivityColor> = {
  pre_cultivation: 'cropActivity.propagation',
  direct_sowing: 'cropActivity.directSowing',
  planting: 'cropActivity.transplanting',
  harvest: 'cropActivity.harvest',
};

/**
 * The derived "Ernte (berechnet)" lane: hatched in the harvest colour so it
 * reads as calculated, not entered, without relying on the colour alone.
 */
export const computedHarvestSegmentSx = {
  color: TIMING_WINDOW_LANE_COLORS.harvest,
  backgroundImage: 'repeating-linear-gradient(135deg, currentColor 0 3px, transparent 3px 6px)',
  border: 1,
  borderColor: 'currentColor',
  borderStyle: 'dashed',
  boxSizing: 'border-box',
} as const;

export const timingWindowTrackSx = {
  position: 'relative',
  height: 16,
  borderRadius: 1,
  bgcolor: 'surface.surfaceSubtleBackground',
  border: 1,
  borderColor: 'divider',
  overflow: 'hidden',
} as const;

export const timingWindowLaneGridSx = {
  display: 'grid',
  gridTemplateColumns: '128px minmax(0, 1fr)',
  columnGap: 1,
  rowGap: 0.75,
  alignItems: 'center',
} as const;

/** The per-kind window texts above a year bar in the crop detail. */
export const timingWindowDetailGridSx = {
  display: 'grid',
  gridTemplateColumns: { xs: '1fr', sm: 'repeat(auto-fit, minmax(180px, 260px))' },
  gap: 2,
  justifyContent: 'start',
  mb: 2,
} as const;
