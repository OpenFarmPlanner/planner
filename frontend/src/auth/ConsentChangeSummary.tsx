import { useEffect, useId, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { detailParagraphs, whatsNewLanguage } from '../whatsNew/whatsNewText';
import { getConsentChanges } from './authApi';
import type { ConsentChange } from './types';

const textSx = { overflowWrap: 'anywhere', whiteSpace: 'pre-line' } as const;

/**
 * What changed in `document` since the accepted version, from the activated release notes.
 * The summary is optional: nothing is rendered while it loads, is empty or fails, so it
 * never stands between the user and accepting or signing out.
 */
export function ConsentChangeSummary({ document }: { document: string }) {
  const { t, i18n } = useTranslation('auth');
  const language = whatsNewLanguage(i18n.resolvedLanguage ?? i18n.language);
  const headingId = useId();
  const [changes, setChanges] = useState<ConsentChange[]>([]);

  useEffect(() => {
    let active = true;
    getConsentChanges(language)
      .then((response) => {
        if (active) setChanges(response.changes[document] ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [document, language]);

  if (changes.length === 0) {
    return null;
  }

  const dateFormat = new Intl.DateTimeFormat(resolveLocaleFromLanguage(language), {
    dateStyle: 'long',
    timeZone: 'UTC',
  });

  return (
    <Stack component="section" aria-labelledby={headingId} spacing={1.5}>
      <Typography id={headingId} variant="h6" component="h2">
        {t('reconsent.changes.title')}
      </Typography>
      {changes.map((change) => (
        <Stack key={change.id} spacing={0.75}>
          <Typography variant="subtitle2" component="h3">
            {t('reconsent.changes.version', { date: dateFormat.format(new Date(change.version)) })}
          </Typography>
          {change.title ? (
            <Typography variant="body2" sx={{ ...textSx, fontWeight: 600 }}>{change.title}</Typography>
          ) : null}
          <Typography variant="body2" sx={textSx}>{change.summary}</Typography>
          {detailParagraphs(change.details).map((paragraph, index) => (
            <Typography key={index} variant="body2" sx={textSx}>{paragraph}</Typography>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
