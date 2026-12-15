import type { SxProps, Theme } from '@mui/material';

/** Both rows keep this height, whatever actions currently apply. */
export const SELECTION_BAR_ROW_HEIGHT = 44;

/** Touch-sized on phones; MUI's small icon-button size from md up. */
export const selectionBarIconButtonSx: SxProps<Theme> = {
  width: { xs: 44, md: 34 },
  height: { xs: 44, md: 34 },
  flexShrink: 0,
};

/** Compact like the single-crop library action, touch-sized on phones. */
export const selectionBarPrimaryButtonSx: SxProps<Theme> = {
  px: 1,
  py: 0.25,
  minHeight: { xs: 36, md: 30 },
  maxWidth: '100%',
  fontSize: '0.75rem',
  lineHeight: 1.25,
  whiteSpace: 'nowrap',
};

export const selectionBarButtonLabelSx: SxProps<Theme> = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
};
