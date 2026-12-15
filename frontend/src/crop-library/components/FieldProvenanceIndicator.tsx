import { Box, Link, Stack, Typography } from '@mui/material';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import VerifiedOutlinedIcon from '@mui/icons-material/VerifiedOutlined';
import type { PublicCropFieldProvenance } from '../../api/types';
import { useTranslation } from '../../i18n';
import { hasVisibleProvenance, isSafeHttpUrl } from '../provenanceGroups';

export interface FieldProvenanceIndicatorProps {
  provenance: PublicCropFieldProvenance | null | undefined;
  /** Distinguish unreviewed contributor-supplied sources in moderation views. */
  variant?: 'effective' | 'proposed';
  testId?: string;
}

/**
 * Compact inline provenance and protection context shown beneath researched
 * crop-library fields and inside moderation comparisons (#2418).
 *
 * Intentionally avoids extra hover tooltips so source, review status, and
 * protection remain scannable inline without clutter.
 */
export function FieldProvenanceIndicator({
  provenance,
  variant = 'effective',
  testId,
}: FieldProvenanceIndicatorProps) {
  const { t } = useTranslation('crops');
  if (!hasVisibleProvenance(provenance) || !provenance) {
    return null;
  }

  const isProposed = variant === 'proposed';
  const sources = provenance.sources ?? [];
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

      {provenance.scope ? (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ lineHeight: 1.35, overflowWrap: 'anywhere' }}
        >
          {provenance.scope}
        </Typography>
      ) : null}
    </Stack>
  );
}
