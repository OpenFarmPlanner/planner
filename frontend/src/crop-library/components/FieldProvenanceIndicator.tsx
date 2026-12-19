import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { Box, IconButton, Link, Popover, Stack, Typography } from '@mui/material';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import VerifiedOutlinedIcon from '@mui/icons-material/VerifiedOutlined';
import type { PublicCropFieldProvenance } from '../../api/types';
import { AppTooltip } from '../../components/AppTooltip';
import { useTranslation } from '../../i18n';
import { hasVisibleProvenance, isSafeHttpUrl } from '../provenanceGroups';

export interface FieldProvenanceIndicatorProps {
  provenance: PublicCropFieldProvenance | null | undefined;
  /** Distinguish unreviewed contributor-supplied sources in moderation views. */
  variant?: 'effective' | 'proposed';
  /**
   * 'inline' writes status, sources, and scope out directly (used in moderation
   * comparisons and the source management dialog). 'popover' renders a compact
   * status icon button that opens the details in a popover (crop-library detail view).
   */
  display?: 'inline' | 'popover';
  /** Localized field or section label included in the popover trigger's accessible name. */
  fieldLabel?: string;
  testId?: string;
}

/**
 * Provenance and protection context for researched crop-library fields (#2418, #2839).
 *
 * Moderation comparisons and the source management dialog render the full context
 * inline (`display="inline"`), because moderators need the source immediately to decide.
 * The crop-library detail view uses `display="popover"`: a small status icon next to
 * the value or heading opens a keyboard- and touch-accessible popover with sources,
 * links, notes, scope, and status.
 */
export function FieldProvenanceIndicator({
  provenance,
  variant = 'effective',
  display = 'inline',
  fieldLabel,
  testId,
}: FieldProvenanceIndicatorProps) {
  const { t } = useTranslation('crops');
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const shouldRestoreFocusRef = useRef(false);
  const popoverId = useId();
  const headingId = useId();

  useEffect(() => {
    if (!anchorEl && shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false;
      buttonRef.current?.focus({ preventScroll: true });
    }
  }, [anchorEl]);

  if (!hasVisibleProvenance(provenance) || !provenance) {
    return null;
  }

  const isProposed = variant === 'proposed';
  const sources = provenance.sources ?? [];
  const scope = provenance.scope?.trim() ?? '';
  const isModeratorReviewed = !isProposed && (provenance.status === 'reviewed' || provenance.status === 'curated');
  const isProtected = !isProposed && Boolean(provenance.protected);

  const statusParts: string[] = [];
  if (isProposed) {
    statusParts.push(t('library.provenance.proposedSourceLabel'));
  } else if (provenance.status === 'curated') {
    statusParts.push(t('library.provenance.status.curated'));
  } else if (provenance.status === 'reviewed') {
    statusParts.push(t('library.provenance.status.reviewed'));
  } else if (sources.length > 0) {
    statusParts.push(t('library.provenance.status.sourceProvided'));
  }

  if (isProtected) {
    statusParts.push(
      provenance.inherited
        ? t('library.provenance.protectedInherited')
        : t('library.provenance.protected'),
    );
  } else if (!isProposed && provenance.inherited) {
    statusParts.push(t('library.provenance.inherited'));
  }

  const StatusIcon = isProtected
    ? LockOutlinedIcon
    : isModeratorReviewed
      ? VerifiedOutlinedIcon
      : MenuBookOutlinedIcon;

  const statusColor = isProtected
    ? 'primary.main'
    : isModeratorReviewed
      ? 'success.main'
      : 'text.secondary';

  if (display === 'popover') {
    const open = Boolean(anchorEl);
    const triggerStatusSummary = statusParts.length > 0
      ? statusParts.join(' · ')
      : t('library.provenance.status.sourceProvided');
    const buttonAriaLabel = fieldLabel
      ? t('library.provenance.popover.buttonAriaLabel', { field: fieldLabel, status: triggerStatusSummary })
      : t('library.provenance.popover.buttonAriaLabelGeneric', { status: triggerStatusSummary });

    const popoverStatusParts: string[] = [];
    if (isProposed) {
      popoverStatusParts.push(t('library.provenance.proposedSourceLabel'));
    } else if (provenance.status === 'curated') {
      popoverStatusParts.push(t('library.provenance.status.curated'));
    } else if (provenance.status === 'reviewed') {
      popoverStatusParts.push(t('library.provenance.status.reviewed'));
    }

    if (isProtected) {
      popoverStatusParts.push(
        provenance.inherited
          ? t('library.provenance.protectedInherited')
          : t('library.provenance.protected'),
      );
    } else if (!isProposed && provenance.inherited) {
      popoverStatusParts.push(t('library.provenance.inherited'));
    }

    const handleToggle = (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (anchorEl) {
        shouldRestoreFocusRef.current = true;
        setAnchorEl(null);
      } else {
        shouldRestoreFocusRef.current = false;
        setAnchorEl(event.currentTarget);
      }
    };

    const handleClose = () => {
      shouldRestoreFocusRef.current = true;
      setAnchorEl(null);
    };

    return (
      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        <AppTooltip title={triggerStatusSummary} open={open ? false : undefined} disableTouchListener>
          <IconButton
            ref={buttonRef}
            size="small"
            aria-label={buttonAriaLabel}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? popoverId : undefined}
            onClick={handleToggle}
            data-testid={testId}
            sx={{
              color: statusColor,
              p: 0.25,
              flexShrink: 0,
              position: 'relative',
              '@media (pointer: coarse)': {
                '&::after': {
                  content: '""',
                  position: 'absolute',
                  inset: -6,
                },
              },
            }}
          >
            <StatusIcon sx={{ fontSize: 16 }} aria-hidden="true" />
          </IconButton>
        </AppTooltip>

        <Popover
          id={popoverId}
          open={open}
          anchorEl={anchorEl}
          onClose={handleClose}
          disableAutoFocus
          disableRestoreFocus
          marginThreshold={16}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          transformOrigin={{ vertical: 'top', horizontal: 'left' }}
          slotProps={{
            paper: {
              tabIndex: -1,
              role: 'dialog',
              'aria-labelledby': headingId,
              sx: {
                maxWidth: 'min(340px, calc(100vw - 32px))',
                outline: 'none',
              },
            },
            transition: {
              onEntering: (node: HTMLElement) => {
                if (!node.contains(document.activeElement)) {
                  node.focus({ preventScroll: true });
                }
              },
              onEntered: (node: HTMLElement) => {
                if (!node.contains(document.activeElement)) {
                  node.focus({ preventScroll: true });
                }
              },
            },
          }}
        >
          <Stack
            spacing={1}
            sx={{ p: 1.5, minWidth: 0 }}
            data-testid={testId ? `${testId}-popover` : 'field-provenance-popover'}
          >
            <Stack spacing={0.25} sx={{ minWidth: 0 }}>
              <Typography id={headingId} variant="subtitle2" component="div" sx={{ lineHeight: 1.3 }}>
                {t('library.provenance.popover.title')}
              </Typography>
              {popoverStatusParts.length > 0 ? (
                <Box
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.5,
                    flexWrap: 'wrap',
                    color: statusColor,
                  }}
                >
                  <StatusIcon sx={{ fontSize: 14, flexShrink: 0 }} aria-hidden="true" />
                  <Typography
                    variant="caption"
                    component="span"
                    sx={{
                      color: statusColor,
                      fontWeight: isProtected || isModeratorReviewed ? 600 : 500,
                      lineHeight: 1.35,
                    }}
                  >
                    {popoverStatusParts.join(' · ')}
                  </Typography>
                </Box>
              ) : null}
            </Stack>

            {sources.length > 0 ? (
              <Stack spacing={0.75} sx={{ minWidth: 0 }}>
                {sources.map((source, index) => {
                  const label = source.title
                    || source.url
                    || (source.kind ? t(`library.provenance.sourceKinds.${source.kind}`) : '');
                  const hasUrl = isSafeHttpUrl(source.url);
                  const note = source.note?.trim();
                  return (
                    <Box key={`${source.title}-${source.url}-${index}`} sx={{ minWidth: 0 }}>
                      {label ? (
                        <Typography
                          variant="body2"
                          color="text.primary"
                          component="div"
                          sx={{ lineHeight: 1.35, overflowWrap: 'anywhere' }}
                        >
                          {hasUrl ? (
                            <Link
                              href={source.url}
                              target="_blank"
                              rel="nofollow ugc noopener"
                              underline="hover"
                            >
                              {label}
                            </Link>
                          ) : (
                            label
                          )}
                        </Typography>
                      ) : null}
                      {note ? (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          component="div"
                          sx={{ mt: label ? 0.25 : 0, lineHeight: 1.35, overflowWrap: 'anywhere' }}
                        >
                          {note}
                        </Typography>
                      ) : null}
                    </Box>
                  );
                })}
              </Stack>
            ) : null}

            {scope ? (
              <Typography
                variant="caption"
                color="text.secondary"
                component="div"
                sx={{ lineHeight: 1.35, overflowWrap: 'anywhere' }}
              >
                <Box component="span" sx={{ fontWeight: 600 }}>
                  {t('library.provenance.popover.appliesTo')}
                </Box>{' '}
                {scope}
              </Typography>
            ) : null}
          </Stack>
        </Popover>
      </Box>
    );
  }

  return (
    <Stack
      spacing={0.25}
      data-testid={testId}
      sx={{ minWidth: 0 }}
    >
      {statusParts.length > 0 ? (
        <Box
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.5,
            flexWrap: 'wrap',
            color: statusColor,
          }}
        >
          <StatusIcon sx={{ fontSize: 13, flexShrink: 0 }} aria-hidden="true" />
          <Typography
            variant="caption"
            component="span"
            sx={{ color: statusColor, fontWeight: isProtected || isModeratorReviewed ? 600 : 500, lineHeight: 1.3 }}
          >
            {statusParts.join(' · ')}
          </Typography>
        </Box>
      ) : null}

      {sources.length > 0 ? (
        <Typography
          variant="caption"
          color="text.secondary"
          component="div"
          sx={{ lineHeight: 1.35, overflowWrap: 'anywhere' }}
        >
          {sources.map((source, index) => {
            const label = source.title
              || source.url
              || (source.kind ? t(`library.provenance.sourceKinds.${source.kind}`) : '');
            const hasUrl = isSafeHttpUrl(source.url);
            const note = source.note?.trim();
            return (
              <Box component="span" key={`${source.title}-${source.url}-${index}`}>
                {index > 0 ? ' · ' : null}
                {hasUrl ? (
                  <Link
                    href={source.url}
                    target="_blank"
                    rel="nofollow ugc noopener"
                    underline="hover"
                    color="inherit"
                  >
                    {label}
                  </Link>
                ) : (
                  label
                )}
                {note ? ` — ${note}` : null}
              </Box>
            );
          })}
        </Typography>
      ) : null}

      {scope ? (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ lineHeight: 1.35, overflowWrap: 'anywhere' }}
        >
          {scope}
        </Typography>
      ) : null}
    </Stack>
  );
}
