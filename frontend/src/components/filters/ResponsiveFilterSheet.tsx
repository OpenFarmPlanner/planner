import { useId, type ReactNode } from 'react';
import { Box, Button, Drawer, Stack, Typography } from '@mui/material';

import { useOverlayHistory } from '../../hooks/useOverlayHistory';

/** Keeps the bottom button clear of the home indicator on notched phones. */
const SAFE_AREA_BOTTOM = 'env(safe-area-inset-bottom, 0px)';

export interface ResponsiveFilterSheetProps {
  id: string;
  open: boolean;
  onClose: () => void;
  title: string;
  historyKey: string;
  onReset?: () => void;
  resetLabel?: string;
  canReset?: boolean;
  doneLabel: string;
  children: ReactNode;
}

/**
 * Shared mobile bottom sheet for responsive filter panels. Filters apply live;
 * the pinned bottom button closes the sheet, and Escape or browser Back closes
 * it before leaving the page.
 */
export function ResponsiveFilterSheet({
  id,
  open,
  onClose,
  title,
  historyKey,
  onReset,
  resetLabel,
  canReset = false,
  doneLabel,
  children,
}: ResponsiveFilterSheetProps) {
  const titleId = useId();
  useOverlayHistory({ open, onClose, historyKey });

  return (
    <Drawer
      anchor="bottom"
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          id,
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': titleId,
          sx: {
            borderTopLeftRadius: (theme) => theme.spacing(2),
            borderTopRightRadius: (theme) => theme.spacing(2),
            maxHeight: '85dvh',
            display: 'flex',
            flexDirection: 'column',
            paddingBottom: SAFE_AREA_BOTTOM,
          },
        },
      }}
    >
      <Box
        aria-hidden="true"
        sx={{ width: 40, height: 4, borderRadius: 1, bgcolor: 'divider', mx: 'auto', mt: 1, flexShrink: 0 }}
      />
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: 'center', justifyContent: 'space-between', px: 2, pt: 1, pb: 1, flexShrink: 0 }}
      >
        <Typography id={titleId} variant="subtitle1" component="h2" sx={{ minWidth: 0 }}>
          {title}
        </Typography>
        {onReset && resetLabel ? (
          <Button size="small" onClick={onReset} disabled={!canReset} sx={{ whiteSpace: 'nowrap', flexShrink: 0, px: 1 }}>
            {resetLabel}
          </Button>
        ) : null}
      </Stack>
      <Box sx={{ px: 2, pb: 2, overflowY: 'auto', flex: '1 1 auto', minHeight: 0 }}>
        {children}
      </Box>
      <Box sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider', flexShrink: 0 }}>
        <Button variant="contained" fullWidth size="large" onClick={onClose}>
          {doneLabel}
        </Button>
      </Box>
    </Drawer>
  );
}
