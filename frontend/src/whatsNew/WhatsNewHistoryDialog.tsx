import CloseIcon from '@mui/icons-material/Close';
import {
  Alert, Box, CircularProgress, Dialog, DialogContent, DialogTitle, Divider, IconButton, List, ListItem, Stack,
  Typography, useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useMemo } from 'react';
import LoadRetryButton from '../components/LoadRetryButton';
import { useTranslation } from '../i18n';
import type { WhatsNewRelease } from './types';
import { useWhatsNewFeed } from './useWhatsNewFeed';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { WHATS_NEW_CATEGORIES, whatsNewLanguage } from './whatsNewText';

interface WhatsNewHistoryDialogProps {
  open: boolean;
  onClose: () => void;
}

function ReleaseSection({ release, onFollowLink }: { release: WhatsNewRelease; onFollowLink: () => void }) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const date = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(new Date(release.date)),
    [i18n.language, release.date],
  );
  return (
    <Box component="section" aria-label={date}>
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>{date}</Typography>
      {WHATS_NEW_CATEGORIES.map(category => {
        const entries = release.entries.filter(entry => entry.category === category);
        if (entries.length === 0) return null;
        return (
          <Box key={category} sx={{ mt: 1 }}>
            <Typography variant="overline" component="h4" color="text.secondary" sx={{ lineHeight: 1.5 }}>
              {t(`whatsNew.categories.${category}`)}
            </Typography>
            <List disablePadding>
              {entries.map(entry => (
                <ListItem key={entry.id} disableGutters sx={{ display: 'block', py: 0.75 }}>
                  <WhatsNewEntryContent entry={entry} language={language} showDetails onFollowLink={onFollowLink} />
                </ListItem>
              ))}
            </List>
          </Box>
        );
      })}
    </Box>
  );
}

function WhatsNewHistoryContent({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation('navigation');
  const { state, retry } = useWhatsNewFeed(whatsNewLanguage(i18n.language));
  const releases = state.status === 'ready' ? state.feed.releases : [];
  return (
    <DialogContent sx={{ pb: 3 }} aria-busy={state.status === 'loading'}>
      {state.status === 'loading' ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress size={28} /></Box>
      ) : null}
      {state.status === 'error' ? (
        <Alert severity="error" action={<LoadRetryButton onClick={retry} />}>{t('whatsNew.loadFailed')}</Alert>
      ) : null}
      {state.status === 'ready' && releases.length === 0 ? (
        <Typography variant="body2" color="text.secondary">{t('whatsNew.empty')}</Typography>
      ) : null}
      <Stack spacing={2} divider={<Divider flexItem />}>
        {releases.map(release => (
          <ReleaseSection key={release.date} release={release} onFollowLink={onClose} />
        ))}
      </Stack>
    </DialogContent>
  );
}

/** The dated history, grouped into New / Improved / Fixed; always reachable from the app menu. */
export function WhatsNewHistoryDialog({ open, onClose }: WhatsNewHistoryDialogProps) {
  const { t } = useTranslation(['navigation', 'common']);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={isMobile}
      aria-labelledby="whats-new-history-title">
      <DialogTitle id="whats-new-history-title" sx={{ pr: 6 }}>
        {t('navigation:whatsNew.title')}
        <IconButton aria-label={t('common:actions.close')} onClick={onClose} size="small"
          sx={{ position: 'absolute', top: 8, right: 8 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>
      <WhatsNewHistoryContent onClose={onClose} />
    </Dialog>
  );
}
