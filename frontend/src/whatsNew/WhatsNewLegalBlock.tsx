import { useId } from 'react';
import { Box, Divider, Stack, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import type { WhatsNewEntry, WhatsNewLegalDocument } from './types';
import { WhatsNewLegalLink } from './WhatsNewLegalLink';
import { whatsNewStyles } from './whatsNewStyles';
import { entryText, whatsNewLanguage } from './whatsNewText';

const LEGAL_DOCUMENT_ORDER: readonly WhatsNewLegalDocument[] = ['privacy', 'terms'];

interface LegalDocumentGroup {
  document: WhatsNewLegalDocument;
  entries: WhatsNewEntry[];
}

/** Group legal notices by document, always Privacy Policy before Terms of Use. */
function groupLegalEntries(entries: WhatsNewEntry[]): LegalDocumentGroup[] {
  return LEGAL_DOCUMENT_ORDER
    .map(document => ({ document, entries: entries.filter(entry => entry.legal === document) }))
    .filter(group => group.entries.length > 0);
}

/**
 * Privacy-policy and terms notices of the automatic overview, grouped by document
 * (privacy policy before terms) with one link per document and all unseen changes.
 */
export function WhatsNewLegalBlock({ entries }: { entries: WhatsNewEntry[] }) {
  const { t, i18n } = useTranslation('navigation');
  const language = whatsNewLanguage(i18n.language);
  const headingId = useId();
  const groups = groupLegalEntries(entries);
  if (groups.length === 0) return null;
  return (
    <Box component="section" aria-labelledby={headingId} sx={whatsNewStyles.featuredRow}>
      <Typography id={headingId} variant="subtitle2" component="h3">{t('whatsNew.legal.heading')}</Typography>
      <Stack spacing={1.25} divider={<Divider flexItem />} sx={{ mt: 1 }}>
        {groups.map(({ document, entries: items }) => (
          <Stack key={document} spacing={0.5} sx={{ minWidth: 0 }}>
            <Typography variant="body2" component="h4" sx={{ fontWeight: 600 }}>
              {t(`whatsNew.legal.${document}Title`)}
            </Typography>
            <Box component="ul" sx={whatsNewStyles.legalChangeList}>
              {items.map(entry => {
                const text = entryText(entry, language);
                const title = text.title?.trim() || null;
                return (
                  <Box component="li" key={entry.id} sx={{ minWidth: 0 }}>
                    {title ? (
                      <>
                        <Typography variant="body2" component="div" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                          {title}
                        </Typography>
                        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                          {text.summary}
                        </Typography>
                      </>
                    ) : (
                      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                        {text.summary}
                      </Typography>
                    )}
                  </Box>
                );
              })}
            </Box>
            <WhatsNewLegalLink document={document} />
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}
