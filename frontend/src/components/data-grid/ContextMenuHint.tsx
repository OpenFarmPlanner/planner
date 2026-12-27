import CloseIcon from '@mui/icons-material/Close';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import MouseOutlinedIcon from '@mui/icons-material/MouseOutlined';
import TouchAppOutlinedIcon from '@mui/icons-material/TouchAppOutlined';
import { Box, IconButton, Typography, useMediaQuery, type SxProps, type Theme } from '@mui/material';
import type { ReactNode } from 'react';
import { useTranslation } from '../../i18n';
import { useIsCoarsePointer } from '../../utils/contextMenu';

interface ContextMenuHintProps {
  message: ReactNode;
  secondary?: ReactNode;
  onClose?: () => void;
  /** Accessible name of the close button; defaults to the generic "Schließen". */
  closeLabel?: string;
  compact?: boolean;
  prominent?: boolean;
  sx?: SxProps<Theme>;
  /**
   * 'desktop' (default) is the right-click hint, shown only on a fine
   * (mouse/trackpad) pointer. 'touch' is the long-press hint, shown only on
   * a coarse (touch) pointer — the two are mutually exclusive by device, so
   * a page can render both unconditionally and exactly one (or neither, if
   * already dismissed) ever appears. 'info' is a first-use hint for any
   * input; the caller decides when it is shown.
   */
  variant?: 'desktop' | 'touch' | 'info';
  /** The caller selected exactly one hint based on the active input. */
  ignorePointerAndViewport?: boolean;
  /** Optional action rendered below the message (e.g. open a continued plan in its originating season). */
  action?: ReactNode;
  /** Override outer role when wrapped in or acting as a status live region. */
  role?: string | null;
  /** When true, marks only the message text as a polite live region so actions/close buttons aren't concatenated. */
  liveRegion?: boolean;
}

export function ContextMenuHint({
  message,
  secondary,
  onClose,
  closeLabel,
  compact = false,
  prominent = false,
  sx,
  variant = 'desktop',
  ignorePointerAndViewport = false,
  action,
  role = 'note',
  liveRegion = false,
}: ContextMenuHintProps) {
  const { t } = useTranslation('common');
  const isCoarsePointer = useIsCoarsePointer();
  // Desktop kept its original (pointer: fine) and narrow-viewport check —
  // matching the discovery-hint gate in useContextMenuHint — the touch
  // variant is new and relies purely on pointer capability.
  const isMobileViewport = useMediaQuery('(max-width:900px)');
  const shouldHideHint = variant === 'desktop'
    ? (isCoarsePointer || isMobileViewport)
    : !isCoarsePointer;

  if (!ignorePointerAndViewport && variant !== 'info' && shouldHideHint) {
    return null;
  }

  return (
    <Box
      role={role ?? undefined}
      sx={{
        display: 'inline-flex',
        alignItems: action ? 'flex-start' : 'center',
        gap: 1,
        maxWidth: '100%',
        px: compact ? 1 : 1.25,
        py: compact ? 0.625 : 0.75,
        border: '1px solid',
        borderColor: 'success.200',
        ...(prominent ? { borderLeft: '4px solid', borderLeftColor: 'success.main' } : {}),
        borderRadius: 1.5,
        bgcolor: 'success.50',
        color: 'text.secondary',
        boxShadow: 1,
        ...sx,
      }}
    >
      <Box
        aria-hidden="true"
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: '0 0 auto',
          width: compact ? 22 : 24,
          height: compact ? 22 : 24,
          mt: action ? 0.125 : 0,
          borderRadius: '50%',
          color: 'success.main',
          bgcolor: prominent ? 'success.100' : 'success.50',
        }}
      >
        {variant === 'info' ? (
          <InfoOutlinedIcon sx={{ fontSize: compact ? 15 : 16 }} />
        ) : variant === 'touch' ? (
          <TouchAppOutlinedIcon sx={{ fontSize: compact ? 15 : 16 }} />
        ) : (
          <MouseOutlinedIcon sx={{ fontSize: compact ? 15 : 16 }} />
        )}
      </Box>
      <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: action ? 0.75 : 0 }}>
        <Box
          role={liveRegion ? 'status' : undefined}
          aria-live={liveRegion ? 'polite' : undefined}
          aria-atomic={liveRegion ? true : undefined}
          sx={{ minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 0.75, flexWrap: 'wrap' }}
        >
          <Typography variant="body2" sx={{ color: 'text.primary', fontWeight: prominent ? 700 : 600, lineHeight: 1.35 }}>
            {message}
          </Typography>
          {secondary ? (
            <Typography variant="caption" sx={{ color: 'text.secondary', lineHeight: 1.35 }}>
              {secondary}
            </Typography>
          ) : null}
        </Box>
        {action}
      </Box>
      {onClose ? (
        <IconButton
          size="small"
          aria-label={closeLabel ?? t('actions.close')}
          onClick={onClose}
          sx={{
            flex: '0 0 auto',
            ml: 0.25,
            width: 24,
            height: 24,
            color: 'text.secondary',
            '&:hover': {
              bgcolor: 'action.hover',
              color: 'text.primary',
            },
          }}
        >
          <CloseIcon sx={{ fontSize: 16 }} />
        </IconButton>
      ) : null}
    </Box>
  );
}
