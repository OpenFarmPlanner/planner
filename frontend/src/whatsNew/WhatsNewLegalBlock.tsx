import { Fragment, useId } from 'react';
import { Box, Divider, List, ListItem, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import type { WhatsNewEntry } from './types';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { whatsNewStyles } from './whatsNewStyles';
import { whatsNewLanguage } from './whatsNewText';

/** Privacy-policy and terms notices of the automatic overview, newest first and without an upper limit. */
export function WhatsNewLegalBlock({ entries }: { entries: WhatsNewEntry[] }) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const headingId = useId();
  return (
    <Box component="section" aria-labelledby={headingId} sx={whatsNewStyles.featuredRow}>
      <Typography id={headingId} variant="subtitle2" component="h3">{t('whatsNew.legal.heading')}</Typography>
      <List disablePadding>
        {entries.map((entry, index) => (
          <Fragment key={entry.id}>
            {index > 0 ? <Divider component="li" /> : null}
            <ListItem disableGutters sx={{ display: 'block', ...whatsNewStyles.overviewRow }}>
              <WhatsNewEntryContent entry={{ ...entry, unread: false }} language={language} />
            </ListItem>
          </Fragment>
        ))}
      </List>
    </Box>
  );
}
