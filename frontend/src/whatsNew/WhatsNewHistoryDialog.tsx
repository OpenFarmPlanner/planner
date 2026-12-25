import { Fragment } from 'react';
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
import { WhatsNewSummaryAreas } from './WhatsNewSummaryAreas';
import { useWhatsNewReleaseText, type WhatsNewReleaseHeading } from './whatsNewReleaseText';
import { whatsNewStyles } from './whatsNewStyles';
import { WHATS_NEW_CATEGORIES, whatsNewLanguage } from './whatsNewText';

interface WhatsNewHistoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called when an entry link is followed instead of closing without navigating. */
  onFollowLink?: () => void;
  /** The automatic overview owns focus restoration when history is opened from it. */
  disableRestoreFocus: boolean;
  onExited: () => void;
}

interface ReleaseSectionProps {
  release: WhatsNewRelease;
  /** Date-first primary heading and secondary short version label of this section. */
  heading: WhatsNewReleaseHeading | undefined;
  onFollowLink: () => void;
}

function ReleaseSection({ release, heading, onFollowLink }: ReleaseSectionProps) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const headingId = `whats-new-release-${release.id}`;
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Box component="h3" id={headingId} sx={whatsNewStyles.releaseHeading}>
        <Typography component="span" variant="subtitle1" sx={whatsNewStyles.releaseDate}>
          {heading?.date}
        </Typography>
        {heading?.version ? (
          <Typography component="span" variant="caption" color="text.secondary" sx={whatsNewStyles.releaseVersion}>
            {' '}
            {heading.version}
          </Typography>
        ) : null}
      </Box>
      <Stack spacing={1.75} sx={{ mt: 1.25 }}>
        {release.summaries?.length ? (
          <Box>
            <Typography variant="overline" component="h4" color="text.secondary" sx={whatsNewStyles.categoryHeading}>
              {t('whatsNew.summaryHeading')}
            </Typography>
            <Stack spacing={1.5}>
              {release.summaries.map(summary => (
                <WhatsNewSummaryAreas key={summary.id} areas={summary.areas} language={language} />
              ))}
            </Stack>
          </Box>
        ) : null}
        {WHATS_NEW_CATEGORIES.map(category => {
          const entries = release.entries.filter(entry => entry.category === category);
          if (entries.length === 0) return null;
          const featured = entries.filter(entry => entry.highlight);
          const compact = entries.filter(entry => !entry.highlight);
          return (
            <Box key={category}>
              <Typography variant="overline" component="h4" color="text.secondary" sx={whatsNewStyles.categoryHeading}>
                {t(`whatsNew.categories.${category}`)}
              </Typography>
              {featured.length > 0 ? (
                <List disablePadding sx={{ display: 'flex', flexDirection: 'column', gap: 1, mb: compact.length > 0 ? 1 : 0 }}>
                  {featured.map(entry => (
                    <ListItem key={entry.id} disableGutters sx={whatsNewStyles.featuredRow}>
                      <Box sx={{ width: '100%', minWidth: 0 }}>
                        <WhatsNewEntryContent
                          entry={entry}
                          language={language}
                          showDetails
                          showUnreadSlot
                          showBeta
                          onFollowLink={onFollowLink}
                        />
                      </Box>
                    </ListItem>
                  ))}
                </List>
              ) : null}
              {compact.length > 0 ? (
                <List disablePadding>
                  {compact.map((entry, index) => (
                    <Fragment key={entry.id}>
                      {index > 0 ? <Divider component="li" /> : null}
                      <ListItem disableGutters sx={{ display: 'block', ...whatsNewStyles.compactRow }}>
                        <WhatsNewEntryContent
                          entry={entry}
                          language={language}
                          showDetails
                          showUnreadSlot
                          onFollowLink={onFollowLink}
                        />
                      </ListItem>
                    </Fragment>
                  ))}
                </List>
              ) : null}
            </Box>
          );
        })}
      </Stack>
    </Box>
  );
}

function WhatsNewHistoryContent({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation('navigation');
  const { state, retry } = useWhatsNewFeed(whatsNewLanguage(i18n.language));
  const releases = state.status === 'ready' ? state.feed.releases : [];
  const headings = useWhatsNewReleaseText().headings(releases);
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
      <Stack spacing={2.5} divider={<Divider flexItem />}>
        {releases.map(release => (
          <ReleaseSection key={release.id} release={release} heading={headings.get(release.id)} onFollowLink={onClose} />
        ))}
      </Stack>
    </DialogContent>
  );
}

/** The history per publication (date-first heading and short version), grouped into New / Improved / Fixed; always in the app menu. */
export function WhatsNewHistoryDialog({ open, onClose, onFollowLink, disableRestoreFocus, onExited }: WhatsNewHistoryDialogProps) {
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
      <WhatsNewHistoryContent onClose={onFollowLink ?? onClose} />
    </Dialog>
  );
}
