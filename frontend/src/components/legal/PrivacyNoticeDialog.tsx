import CloseIcon from '@mui/icons-material/Close';
import {
  Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Typography,
} from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { PrivacyNotice } from '../../auth/types';
import { useTranslation } from '../../i18n';
import { publicPagePath } from '../../seo/seoConfig';
import { usePublicPageLanguage } from '../../seo/usePublicPagePath';
import { parseIsoDate } from '../../utils/isoDate';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';

const TITLE_ID = 'privacy-notice-title';
const BODY_ID = 'privacy-notice-body';

interface PrivacyNoticeDialogProps {
  /** The notice to show; null keeps the dialog closed. */
  notice: PrivacyNotice | null;
  onClose: () => void;
}

/**
 * Information about a change to the privacy policy. Closing it is not
 * consent: it only records that the notice was seen, and the app stays usable.
 */
export function PrivacyNoticeDialog({ notice, onClose }: PrivacyNoticeDialogProps) {
  const { t, i18n } = useTranslation(['home', 'common']);
  const linkLanguage = usePublicPageLanguage();
  const effectiveDate = parseIsoDate(notice?.effective_date);
  const formattedDate = effectiveDate
    ? new Intl.DateTimeFormat(resolveLocaleFromLanguage(i18n.language), { dateStyle: 'long', timeZone: 'UTC' })
      .format(effectiveDate)
    : '';

  return (
    <Dialog open={notice !== null && effectiveDate !== null} onClose={onClose} fullWidth maxWidth="xs"
      aria-labelledby={TITLE_ID} aria-describedby={BODY_ID}>
      <DialogTitle component="div" sx={{ pr: 6 }}>
        <Typography id={TITLE_ID} component="h2" variant="inherit">
          {t('home:legal.privacy.notice.title')}
        </Typography>
        <IconButton aria-label={t('home:legal.privacy.notice.dismiss')} onClick={onClose} size="small"
          sx={{ position: 'absolute', top: 8, right: 8 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <Typography id={BODY_ID} color="text.secondary">
          {t('home:legal.privacy.notice.body', { effectiveDate: formattedDate })}
        </Typography>
      </DialogContent>
      <DialogActions
        sx={{
          flexDirection: { xs: 'column-reverse', sm: 'row' },
          alignItems: { xs: 'stretch', sm: 'center' },
          gap: 1,
          '& > :not(style) ~ :not(style)': { ml: 0 },
        }}
      >
        <Button onClick={onClose}>{t('home:legal.privacy.notice.dismiss')}</Button>
        <Button variant="contained" component={RouterLink} to={publicPagePath('privacy', linkLanguage)}
          target="_blank" rel="noopener" sx={{ textAlign: 'center' }}>
          {t('home:legal.privacy.notice.link')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
