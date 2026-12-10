import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';

/**
 * Matches phone portrait widths (`< sm`, i.e. `< 600px`) and short-height phone
 * landscape viewports (`max-width: 900px` and `max-height: 500px`), so compact
 * mobile UI stays compact when rotating a phone instead of silently switching
 * to tablet/desktop controls.
 */
export function useCompactMobileLayout(): boolean {
  const theme = useTheme();
  const isNarrow = useMediaQuery(theme.breakpoints.down('sm'));
  const isShortLandscape = useMediaQuery('(max-width: 900px) and (max-height: 500px)');
  return isNarrow || isShortLandscape;
}
