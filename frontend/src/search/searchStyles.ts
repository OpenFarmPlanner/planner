import type { SxProps, Theme } from '@mui/material';

/** A search hit inside visible text. */
export const searchMarkSx: SxProps<Theme> = {
  bgcolor: 'searchHighlight.background',
  color: 'inherit',
  borderRadius: 0.5,
  fontWeight: 'inherit',
};

/** A name that matched only through a synonym (docs/search.md §Presentation rules). */
export const synonymUnderlineSx = {
  textDecorationLine: 'underline',
  textDecorationStyle: 'dotted',
  textDecorationColor: (theme: Theme) => theme.palette.searchHighlight?.underline,
  textDecorationThickness: 2,
  textUnderlineOffset: 3,
} as const;

/** The "Synonym: …" chip of such a hit; a long name wraps instead of being cut. */
export const synonymChipSx: SxProps<Theme> = {
  maxWidth: '100%',
  height: 'auto',
  minHeight: 20,
  borderRadius: 2.5,
  bgcolor: 'searchHighlight.background',
  color: 'text.primary',
  fontWeight: 400,
  '& .MuiChip-label': { px: 0.75, whiteSpace: 'normal', overflowWrap: 'anywhere' },
};

/** Text read by screen readers only, in place of the visually marked copy. */
export const visuallyHiddenSx: SxProps<Theme> = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  p: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
  border: 0,
};
