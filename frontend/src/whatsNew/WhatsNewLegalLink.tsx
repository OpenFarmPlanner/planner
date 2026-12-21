import { Link } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from '../i18n';
import { usePublicPagePath } from '../seo/usePublicPagePath';
import type { WhatsNewLegalDocument } from './types';
import { whatsNewStyles } from './whatsNewStyles';

/**
 * Opens the privacy policy or the terms in the UI language in a new tab, so the overview,
 * the history and any unsaved work in this tab stay exactly as they are.
 */
export function WhatsNewLegalLink({ document }: { document: WhatsNewLegalDocument }) {
  const { t } = useTranslation('navigation');
  const privacyPath = usePublicPagePath('privacy');
  const termsPath = usePublicPagePath('terms');
  return (
    <Link
      component={RouterLink}
      to={document === 'privacy' ? privacyPath : termsPath}
      target="_blank"
      rel="noopener"
      underline="hover"
      sx={whatsNewStyles.destinationLink}
    >
      {t(`whatsNew.legal.${document}Link`)}
    </Link>
  );
}
