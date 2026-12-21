import { useMediaQuery, useTheme } from '@mui/material';

import { getActiveFormattingLocale } from '../utils/numberLocalization';

const SHORT_MOMENT_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
};

/** Table cells of the API-access tables: every cell of a row is centred vertically. */
export const settingsAccessTableSx = {
  width: '100%',
  borderColor: 'divider',
  '& .MuiDataGrid-columnHeaderTitle': { fontWeight: 600 },
  '& .MuiDataGrid-cell': { display: 'flex', alignItems: 'center' },
  // The last header's resize separator and hidden menu button stick out of the grid and would add
  // horizontal scroll to a table that otherwise fits.
  '& .MuiDataGrid-columnHeader--last': { overflow: 'hidden' },
} as const;

/**
 * The 1200 px settings page only exists from `lg` up. There the tables get tighter column minimums
 * and content-sized rows; below it they keep their earlier widths and scroll inside their container.
 */
export function useWideSettingsTable(): boolean {
  const theme = useTheme();
  return useMediaQuery(theme.breakpoints.up('lg'));
}

function parseMoment(value: string | null): Date | null {
  if (!value) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Date and time without seconds, so a column stays narrow; `null` yields the placeholder. */
export function formatMoment(value: string | null, fallback: string): string {
  const parsed = parseMoment(value);
  return parsed ? parsed.toLocaleString(getActiveFormattingLocale(), SHORT_MOMENT_OPTIONS) : fallback;
}

/** Date and time including seconds, shown as the tooltip of a shortened moment. */
export function formatMomentWithSeconds(value: string | null): string | null {
  return parseMoment(value)?.toLocaleString(getActiveFormattingLocale()) ?? null;
}
