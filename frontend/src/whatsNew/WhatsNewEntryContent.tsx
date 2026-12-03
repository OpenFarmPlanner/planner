import { Box, Chip, Link, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from '../i18n';
import { Disclosure } from '../components/Disclosure';
import type { SupportedLanguage } from '../i18n/languages';
import type { WhatsNewEntry } from './types';
import { detailParagraphs, entryText } from './whatsNewText';

interface WhatsNewEntryContentProps {
  entry: WhatsNewEntry;
  language: SupportedLanguage;
  showDetails?: boolean;
  /** Renders the entry's in-app link; called when it is followed. */
  onFollowLink?: () => void;
}

/** Release-note text is plain text by contract; it is rendered as React text, never as HTML. */
export function WhatsNewEntryContent({ entry, language, showDetails = false, onFollowLink }: WhatsNewEntryContentProps) {
  const { t } = useTranslation('navigation');
  const text = entryText(entry, language);
  const paragraphs = showDetails ? detailParagraphs(text.details) : [];
  const link = entry.available && onFollowLink ? entry.link : null;
  const markers = [
    entry.unread ? <Chip key="unread" size="small" color="primary" variant="outlined" label={t('whatsNew.unread')} /> : null,
    entry.available ? null : <Chip key="unavailable" size="small" variant="outlined" label={t('whatsNew.unavailable')} />,
  ].filter(Boolean);
  return (
    <Stack spacing={0.5} sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere', color: entry.available ? 'text.primary' : 'text.secondary' }}>
        {text.summary}
        {link ? (
          <>
            {' '}
            <Link component={RouterLink} to={link} onClick={onFollowLink} sx={{ whiteSpace: 'nowrap' }}>
              {t('whatsNew.open')}
            </Link>
          </>
        ) : null}
      </Typography>
      {markers.length > 0 ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>{markers}</Box>
      ) : null}
      {paragraphs.length > 0 ? (
        <Disclosure label={t('whatsNew.details')} buttonProps={{ sx: { alignSelf: 'flex-start', px: 0 } }}>
          <Stack spacing={1}>
            {paragraphs.map((paragraph, index) => (
              <Typography key={index} variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
                {paragraph}
              </Typography>
            ))}
          </Stack>
        </Disclosure>
      ) : null}
    </Stack>
  );
}
