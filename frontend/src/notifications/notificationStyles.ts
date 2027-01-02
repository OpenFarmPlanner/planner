// Shared `sx` for the notification surfaces: the two dropdown entry points
// (topbar bell, compact "Mehr" menu) and the full history page.

import type { SxProps, Theme } from '@mui/material/styles';

/**
 * One notification row inside a dropdown. Deliberately tighter than a default
 * menu row: the dropdown lists only unread entries, so it should read as a
 * short glanceable stack rather than as a page.
 */
export const NOTIFICATION_DROPDOWN_ROW_SX: SxProps<Theme> = {
  alignItems: 'flex-start',
  display: 'block',
  minHeight: 0,
  px: 2,
  py: 0.75,
  // Menu items default to a single nowrap line; rows hold wrapped messages.
  whiteSpace: 'normal',
  borderBottom: '1px solid',
  borderColor: 'divider',
  // The row before the footer (always the last child) leaves the divider to the footer.
  '&:nth-last-child(2)': { borderBottom: 'none' },
};

/** Height of the sticky title row and footer, reserved so focused rows scroll clear of them. */
const NOTIFICATION_MENU_STICKY_ROW_HEIGHT = 6;

/**
 * The bell dropdown's panel: a compact preview capped at 480px and never taller
 * than the viewport allows. The paper is the scroll area; the title row and the
 * footer stick to its edges.
 */
export const NOTIFICATION_MENU_PAPER_SX: SxProps<Theme> = {
  mt: 0.5,
  // From sm up the German title row still fits beside a classic scrollbar (#3368).
  width: { xs: 280, sm: 384 },
  maxWidth: '100vw',
  maxHeight: 'min(480px, calc(100% - 32px))',
  scrollPaddingTop: (theme) => theme.spacing(NOTIFICATION_MENU_STICKY_ROW_HEIGHT),
  scrollPaddingBottom: (theme) => theme.spacing(NOTIFICATION_MENU_STICKY_ROW_HEIGHT),
};

/** The bell dropdown's "show all" footer: always visible, set off by a subtle divider. */
export const NOTIFICATION_MENU_FOOTER_SX: SxProps<Theme> = {
  position: 'sticky',
  bottom: 0,
  zIndex: 1,
  minHeight: 48,
  bgcolor: 'background.paper',
  borderTop: '1px solid',
  borderColor: 'divider',
};

/** The bell dropdown's title row: title left, "mark all as read" right. */
export const NOTIFICATION_MENU_HEADER_SX: SxProps<Theme> = {
  position: 'sticky',
  top: 0,
  zIndex: 1,
  bgcolor: 'background.paper',
  borderBottom: '1px solid',
  borderColor: 'divider',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
  pl: 2,
  pr: 1,
  py: 0.5,
};

/**
 * "Mark all as read" as a compact text action inside the dropdown's title row.
 * Coloured and weighted like the text `Button` that carries the same action on
 * the history page (`MuiButton` in theme.ts), so it reads as clickable at rest;
 * only the size stays `body2` to keep the title row on one line. Disabled, it
 * keeps the plain text colour, dimmed by `MenuItem`'s own disabled opacity.
 */
export const NOTIFICATION_MENU_HEADER_ACTION_SX: SxProps<Theme> = {
  minHeight: 0,
  px: 1,
  py: 0.5,
  borderRadius: 1,
  typography: 'body2',
  fontWeight: 600,
  color: 'primary.main',
  '&.Mui-disabled': { color: 'text.primary' },
};

/** The subtle "nothing new" hint that replaces the list when all is read. */
export const NOTIFICATION_HINT_SX: SxProps<Theme> = { px: 2, py: 1 };

/** Accent dot marking an unread row, in the dropdown and on the history page. */
export const NOTIFICATION_UNREAD_DOT_SX = {
  width: 8,
  height: 8,
  borderRadius: '50%',
  flexShrink: 0,
  // Kept in the layout when read so switching a row to read does not shift its text.
  mt: 0.75,
} as const;

/**
 * A moderator's note inside a notification: plain text kept as written, its
 * line breaks included, and long words or links wrapped instead of widening
 * the row.
 */
export const NOTIFICATION_REVIEW_NOTE_SX = {
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
} as const;
