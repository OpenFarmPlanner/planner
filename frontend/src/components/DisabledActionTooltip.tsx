import type { ReactElement, ReactNode } from 'react';
import { Box, type TooltipProps } from '@mui/material';

import { AppTooltip } from './AppTooltip';

interface DisabledActionTooltipProps {
  children: ReactElement;
  title: ReactNode;
  fullWidth?: boolean;
  disableInteractive?: boolean;
  placement?: TooltipProps['placement'];
  /**
   * Puts the wrapper in the tab order while there is a reason to show, so the
   * explanation is reachable by keyboard; the tooltip text names the stop.
   */
  focusable?: boolean;
}

/** Keeps explanatory tooltips reachable when a disabled control swallows events. */
export function DisabledActionTooltip({
  children,
  title,
  fullWidth = false,
  disableInteractive,
  placement,
  focusable = false,
}: DisabledActionTooltipProps) {
  const focusStop = focusable && Boolean(title);
  return (
    <AppTooltip title={title} describeChild={!focusStop} disableInteractive={disableInteractive} placement={placement}>
      <Box
        component="span"
        tabIndex={focusStop ? 0 : undefined}
        sx={{
          display: 'inline-flex',
          width: fullWidth ? '100%' : undefined,
          borderRadius: 1,
          '&:focus-visible': { outline: (theme) => `2px solid ${theme.palette.primary.main}` },
        }}
      >
        {children}
      </Box>
    </AppTooltip>
  );
}

/** Block wrapper for disabled menu items, which do not emit hover events. */
export function DisabledMenuItemTooltip({ children, title }: DisabledActionTooltipProps) {
  return (
    <AppTooltip title={title} describeChild>
      <Box component="span" sx={{ display: 'block' }}>
        {children}
      </Box>
    </AppTooltip>
  );
}
