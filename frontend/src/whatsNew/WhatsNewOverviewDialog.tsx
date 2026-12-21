import { Fragment } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton, List, ListItem, Stack, Typography,
} from '@mui/material';
import { useTranslation } from '../i18n';
import type { WhatsNewEntry, WhatsNewOverviewSummary, WhatsNewPublication } from './types';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { WhatsNewLegalBlock } from './WhatsNewLegalBlock';
import { WhatsNewSummaryAreas } from './WhatsNewSummaryAreas';
import { useWhatsNewReleaseText } from './whatsNewReleaseText';
import { whatsNewStyles } from './whatsNewStyles';
import { whatsNewLanguage } from './whatsNewText';

const TITLE_ID = 'whats-new-overview-title';
const METADATA_ID = 'whats-new-overview-metadata';

interface WhatsNewOverviewDialogProps {
  open: boolean;
  entries: WhatsNewEntry[];
  /** The release summaries shown instead of single highlights, newest first (at most three). */
  summaries?: WhatsNewOverviewSummary[];
  /** Privacy-policy and terms notices, shown as their own block above the summaries or highlights. */
  legal?: WhatsNewEntry[];
  /** The publications the entries (or the summary) come from, newest first. */
  releases: WhatsNewPublication[];
  /** Post-claim count of still-unread entries outside the presented highlights. */
  additionalUnread?: number;
  onClose: () => void;
  onExited: () => void;
  onReadMore: () => void;
}

/** The items per introducing publication, in the order received (newest first). */
function groupByRelease<T extends { release: number }>(items: T[]): [number, T[]][] {
  const groups = new Map<number, T[]>();
  for (const item of items) groups.set(item.release, [...(groups.get(item.release) ?? []), item]);
  return [...groups];
}

/** One section per publication, each under its own version and date once several are shown. */
function SummaryGroups({ summaries, labels }: { summaries: WhatsNewOverviewSummary[]; labels: Map<number, string> }) {
  const { i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const groups = groupByRelease(summaries);
  const attributed = groups.length > 1;
  return (
    <Stack spacing={1.5}>
      {groups.map(([release, items]) => {
        const headingId = `whats-new-overview-summary-${release}`;
        return (
          <Box key={release} component="section" aria-labelledby={attributed ? headingId : undefined}>
            {attributed ? (
              <Typography id={headingId} variant="subtitle2" component="h3">{labels.get(release)}</Typography>
            ) : null}
            {items.map(item => <WhatsNewSummaryAreas key={item.id} areas={item.areas} language={language} />)}
          </Box>
        );
      })}
    </Stack>
  );
}

function HighlightGroups({ entries, labels }: { entries: WhatsNewEntry[]; labels: Map<number, string> }) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const groups = groupByRelease(entries);
  const attributed = groups.length > 1;
  return (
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
                      {t(`whatsNew.categories.${entry.category}`)}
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
  );
}

/**
 * The compact, dismissible overview: privacy-policy and terms notices in their
 * own block first, then the release summaries of every missed update (at most
 * three, newest first, areas in their stored order), or else at most three
 * highlights. When summaries or highlights come from several publications,
 * each group names its own version and date, so earlier ones are never
 * attributed to the latest update. The closing sentence appears once, when
 * any shown summary's publication has more unread entries.
 */
export function WhatsNewOverviewDialog({
  open,
  entries,
  summaries = [],
  legal = [],
  releases,
  additionalUnread = 0,
  onClose,
  onExited,
  onReadMore,
}: WhatsNewOverviewDialogProps) {
  const { t } = useTranslation(['navigation', 'common']);
  const releaseText = useWhatsNewReleaseText();
  const metadata = releaseText.metadata(releases);
  const labels = releaseText.labels(releases);
  const hasSummaries = summaries.length > 0;
  const historyActionLabel = hasSummaries
    ? t('navigation:whatsNew.seeAllChanges')
    : additionalUnread > 0
      ? t('navigation:whatsNew.readMoreCount', { count: additionalUnread })
      : entries.length === 0
        ? t('navigation:whatsNew.seeAllChanges')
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
        <Stack spacing={2}>
          {legal.length > 0 ? <WhatsNewLegalBlock entries={legal} /> : null}
          {hasSummaries ? (
            <Stack spacing={1.5}>
              <SummaryGroups summaries={summaries} labels={labels} />
              {summaries.some(summary => summary.more) ? (
                <Typography variant="body2">{t('navigation:whatsNew.summaryMore')}</Typography>
              ) : null}
            </Stack>
          ) : entries.length > 0 ? <HighlightGroups entries={entries} labels={labels} /> : null}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: { xs: 2, sm: 3 }, pb: 2 }}>
        <Button onClick={onClose}>{t('common:actions.close')}</Button>
        <Button variant="contained" onClick={onReadMore} autoFocus>{historyActionLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
