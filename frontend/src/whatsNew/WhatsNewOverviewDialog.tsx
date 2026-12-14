import { Fragment } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton, List, ListItem, Stack, Typography,
} from '@mui/material';
import { useTranslation } from '../i18n';
import type { WhatsNewEntry, WhatsNewPublication } from './types';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { useWhatsNewReleaseText } from './whatsNewReleaseText';
import { whatsNewStyles } from './whatsNewStyles';
import { whatsNewLanguage } from './whatsNewText';

const TITLE_ID = 'whats-new-overview-title';
const METADATA_ID = 'whats-new-overview-metadata';

interface WhatsNewOverviewDialogProps {
  open: boolean;
  entries: WhatsNewEntry[];
  /** The publications the entries come from, newest first. */
  releases: WhatsNewPublication[];
  /** Post-claim count of still-unread entries outside the presented highlights. */
  additionalUnread?: number;
  onClose: () => void;
  onExited: () => void;
  onReadMore: () => void;
}

/** The highlights per introducing publication, in the order received (newest first). */
function groupByRelease(entries: WhatsNewEntry[]): [number, WhatsNewEntry[]][] {
  const groups = new Map<number, WhatsNewEntry[]>();
  for (const entry of entries) groups.set(entry.release, [...(groups.get(entry.release) ?? []), entry]);
  return [...groups];
}

/**
 * The compact, dismissible overview of at most three highlights. When they
 * come from several publications, each group names its own version and date,
 * so earlier highlights are never attributed to the latest update.
 */
export function WhatsNewOverviewDialog({
  open,
  entries,
  releases,
  additionalUnread = 0,
  onClose,
  onExited,
  onReadMore,
}: WhatsNewOverviewDialogProps) {
  const { t, i18n } = useTranslation(['navigation', 'common']);
  const language = whatsNewLanguage(i18n.language);
  const releaseText = useWhatsNewReleaseText();
  const metadata = releaseText.metadata(releases);
  const labels = releaseText.labels(releases);
  const groups = groupByRelease(entries);
  const attributed = groups.length > 1;
  const historyActionLabel = additionalUnread > 0
    ? t('navigation:whatsNew.readMoreCount', { count: additionalUnread })
    : t('navigation:whatsNew.readMore');

  return (
    <Dialog open={open} onClose={onClose} disableRestoreFocus slotProps={{ transition: { onExited } }}
      fullWidth maxWidth="xs" aria-labelledby={TITLE_ID}
      aria-describedby={metadata ? METADATA_ID : undefined}>
      <DialogTitle component="div" id="whats-new-overview-header" sx={{ pr: 6 }}>
        <Typography id={TITLE_ID} component="h2" variant="inherit">{t('navigation:whatsNew.updatedTitle')}</Typography>
        {metadata ? (
          <Typography id={METADATA_ID} variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{metadata}</Typography>
        ) : null}
        <IconButton aria-label={t('common:actions.close')} onClick={onClose} size="small"
          sx={{ position: 'absolute', top: 8, right: 8 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          {groups.map(([release, items]) => {
            const headingId = `whats-new-overview-release-${release}`;
            return (
              <Box key={release} component="section" aria-labelledby={attributed ? headingId : undefined}>
                {attributed ? (
                  <Typography id={headingId} variant="subtitle2" component="h3">{labels.get(release)}</Typography>
                ) : null}
                <List disablePadding>
                  {items.map((entry, index) => (
                    <Fragment key={entry.id}>
                      {index > 0 ? <Divider component="li" /> : null}
                      <ListItem disableGutters sx={{ display: 'block', ...whatsNewStyles.overviewRow }}>
                        <Typography variant="overline" color="text.secondary" component="p" sx={whatsNewStyles.categoryHeading}>
                          {t(`navigation:whatsNew.categories.${entry.category}`)}
                        </Typography>
                        <WhatsNewEntryContent entry={{ ...entry, unread: false }} language={language} showBeta />
                      </ListItem>
                    </Fragment>
                  ))}
                </List>
              </Box>
            );
          })}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: { xs: 2, sm: 3 }, pb: 2 }}>
        <Button onClick={onClose}>{t('common:actions.close')}</Button>
        <Button variant="contained" onClick={onReadMore} autoFocus>{historyActionLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
