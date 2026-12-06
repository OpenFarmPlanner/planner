import CloseIcon from '@mui/icons-material/Close';
import {
  Alert, Box, CircularProgress, Dialog, DialogContent, DialogTitle, Divider, IconButton, List, ListItem, Stack,
  Typography, useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import LoadRetryButton from '../components/LoadRetryButton';
import { useTranslation } from '../i18n';
import type { WhatsNewRelease } from './types';
import { useWhatsNewFeed } from './useWhatsNewFeed';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { useWhatsNewReleaseText } from './whatsNewReleaseText';
import { WHATS_NEW_CATEGORIES, whatsNewLanguage } from './whatsNewText';

interface WhatsNewHistoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** The automatic overview owns focus restoration when history is opened from it. */
  disableRestoreFocus: boolean;
  onExited: () => void;
}

interface ReleaseSectionProps {
  release: WhatsNewRelease;
  /** Version and publication date of this section. */
  label: string | undefined;
  onFollowLink: () => void;
}

function ReleaseSection({ release, label, onFollowLink }: ReleaseSectionProps) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const headingId = `whats-new-release-${release.id}`;
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography id={headingId} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>{label}</Typography>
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
  const labels = useWhatsNewReleaseText().labels(releases);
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
          <ReleaseSection key={release.id} release={release} label={labels.get(release.id)} onFollowLink={onClose} />
        ))}
      </Stack>
    </DialogContent>
  );
}

/** The history per publication (version and date), grouped into New / Improved / Fixed; always in the app menu. */
export function WhatsNewHistoryDialog({ open, onClose, disableRestoreFocus, onExited }: WhatsNewHistoryDialogProps) {
  const { t } = useTranslation(['navigation', 'common']);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={isMobile}
      disableRestoreFocus={disableRestoreFocus} slotProps={{ transition: { onExited } }}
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
