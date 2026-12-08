import type { SxProps, Theme } from '@mui/material';

/** The reading column of a chapter, as wide as the other public text pages. */
export const MANUAL_READING_WIDTH = 720;

export const manualArticleSx: SxProps<Theme> = {
  maxWidth: MANUAL_READING_WIDTH,
  overflowWrap: 'anywhere',
  // Keep a heading reached through an anchor below the sticky public topbar.
  '& h2, & h3': { scrollMarginTop: (theme) => theme.spacing(10) },
  '& ul, & ol': { pl: 3, mt: 0, mb: 2 },
  '& li': { mb: 0.75, lineHeight: 1.75 },
  '& li > p': { mb: 0.5 },
  '& table': { borderCollapse: 'collapse', mb: 2, width: '100%' },
  '& th, & td': {
    border: 1,
    borderColor: 'divider',
    px: 1,
    py: 0.5,
    textAlign: 'left',
    verticalAlign: 'top',
    // Table columns are narrow: break between words, hyphenate long ones.
    overflowWrap: 'normal',
    hyphens: 'auto',
  },
};

export const manualInlineCodeSx: SxProps<Theme> = {
  px: 0.5,
  border: 1,
  borderColor: 'divider',
  borderRadius: 0.5,
  bgcolor: 'background.paper',
  fontFamily: 'monospace',
  fontSize: '0.875em',
  whiteSpace: 'nowrap',
};

/** The chapter list: sticky beside the text on wide screens. */
export const manualNavSx: SxProps<Theme> = {
  position: { md: 'sticky' },
  top: (theme) => theme.spacing(10),
  alignSelf: 'start',
  minWidth: 0,
};
