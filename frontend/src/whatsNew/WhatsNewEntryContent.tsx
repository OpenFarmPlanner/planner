import { useId, useState } from 'react';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Box, Collapse, IconButton, Link, Stack, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from '../i18n';
import type { SupportedLanguage } from '../i18n/languages';
import type { WhatsNewEntry } from './types';
import { WhatsNewLegalLink } from './WhatsNewLegalLink';
import { destinationLinkLabel, isBetaDestination } from './whatsNewDestinations';
import { whatsNewStyles } from './whatsNewStyles';
import { detailParagraphs, entryText } from './whatsNewText';

interface WhatsNewEntryContentProps {
  entry: WhatsNewEntry;
  language: SupportedLanguage;
  showDetails?: boolean;
  /** Reserves a consistent right-hand slot for the unread dot in the history feed. */
  showUnreadSlot?: boolean;
  /** Shows the Beta indicator when the entry's destination is currently in Beta. */
  showBeta?: boolean;
  /** Renders the entry's in-app link; called when it is followed. */
  onFollowLink?: () => void;
}

/** Release-note text is plain text by contract; it is rendered as React text, never as HTML. */
export function WhatsNewEntryContent({
  entry,
  language,
  showDetails = false,
  showUnreadSlot = false,
  showBeta = false,
  onFollowLink,
}: WhatsNewEntryContentProps) {
  const { t } = useTranslation('navigation');
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const text = entryText(entry, language);
  const title = text.title?.trim() || null;
  const paragraphs = showDetails ? detailParagraphs(text.details) : [];
  const hasDetails = paragraphs.length > 0;
  const link = entry.available && onFollowLink ? entry.link : null;
  const linkLabel = link ? destinationLinkLabel(link, t) : null;
  const showInlineLink = Boolean(link && (entry.highlight || !hasDetails));
  const showDetailsLink = Boolean(link && !entry.highlight && hasDetails);
  const showBetaBadge = showBeta && entry.available && entry.category === 'new' && entry.highlight
    && isBetaDestination(entry.link);
  const accessibleLabel = title ?? text.summary;
  const primaryColor = entry.available ? 'text.primary' : 'text.secondary';

  const renderLink = () => (link && linkLabel ? (
    <Link
      component={RouterLink}
      to={link}
      underline="hover"
      onClick={onFollowLink}
      sx={whatsNewStyles.destinationLink}
    >
      {linkLabel}
    </Link>
  ) : null);

  return (
    <Stack spacing={0.5} sx={{ minWidth: 0 }}>
      <Box sx={whatsNewStyles.rowHeader}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          {title ? (
            <Typography
              variant="subtitle2"
              component="p"
              sx={{ fontWeight: 600, lineHeight: 1.35, overflowWrap: 'anywhere', color: primaryColor }}
            >
              {title}
            </Typography>
          ) : (
            <Typography
              variant="body2"
              sx={{
                fontWeight: entry.highlight ? 600 : 400,
                overflowWrap: 'anywhere',
                color: primaryColor,
              }}
            >
              {text.summary}
            </Typography>
          )}
        </Box>

        {showBetaBadge || hasDetails || entry.unread || showUnreadSlot ? (
          <Box sx={whatsNewStyles.rowIndicators}>
            {showBetaBadge ? (
              <Box component="span" sx={whatsNewStyles.betaBadge}>
                {t('stage.beta')}
              </Box>
            ) : null}
            {hasDetails ? (
              <IconButton
                type="button"
                size="small"
                aria-expanded={expanded}
                aria-controls={detailsId}
                aria-label={expanded
                  ? t('whatsNew.hideDetails', { label: accessibleLabel })
                  : t('whatsNew.showDetails', { label: accessibleLabel })}
                onClick={() => setExpanded((previous) => !previous)}
                sx={whatsNewStyles.expandButton}
              >
                <ExpandMoreIcon
                  fontSize="small"
                  sx={{
                    transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                    transition: (theme) => theme.transitions.create('transform', {
                      duration: theme.transitions.duration.shortest,
                    }),
                  }}
                />
              </IconButton>
            ) : null}
            {entry.unread ? (
              <Box component="span" sx={whatsNewStyles.unreadDotSlot}>
                <Box component="span" aria-hidden="true" sx={whatsNewStyles.unreadDot} />
                <Box component="span" sx={visuallyHidden}>{t('whatsNew.unread')}</Box>
              </Box>
            ) : showUnreadSlot ? (
              <Box component="span" aria-hidden="true" sx={whatsNewStyles.unreadDotSlot} />
            ) : null}
          </Box>
        ) : null}
      </Box>

      {title ? (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {text.summary}
        </Typography>
      ) : null}

      {!entry.available ? (
        <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
          {t('whatsNew.unavailable')}
        </Typography>
      ) : null}

      {entry.legal && entry.available ? <WhatsNewLegalLink document={entry.legal} /> : null}

      {showInlineLink ? renderLink() : null}

      {hasDetails ? (
        <Collapse in={expanded} id={detailsId} unmountOnExit>
          <Stack spacing={1} sx={{ pt: 0.75 }}>
            {paragraphs.map((paragraph, index) => (
              <Typography
                key={index}
                variant="body2"
                color="text.secondary"
                sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
              >
                {paragraph}
              </Typography>
            ))}
            {showDetailsLink ? renderLink() : null}
          </Stack>
        </Collapse>
      ) : null}
    </Stack>
  );
}
