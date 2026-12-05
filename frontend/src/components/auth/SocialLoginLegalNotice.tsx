import { Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { useSocialProviders } from '../../auth/useSocialProviders';
import { useTranslation } from '../../i18n';
import { usePublicPagePath } from '../../seo/usePublicPagePath';
import { authLegalLinkSx } from '../../pages/auth/authPageStyles';

/** The compact account-creation notice at the bottom of the sign-in form. */
export default function SocialLoginLegalNotice() {
  const { t } = useTranslation('auth');
  const { providers, providerNamesText } = useSocialProviders();
  const termsPath = usePublicPagePath('terms');
  const privacyPath = usePublicPagePath('privacy');

  if (providers.length === 0) {
    return null;
  }

  return (
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ lineHeight: 1.6, display: 'block', textAlign: 'center' }}
    >
      {t('socialLogin.legalNoticeCompactPrefix', { providers: providerNamesText })}
      <Link component={RouterLink} to={termsPath} target="_blank" rel="noopener" sx={authLegalLinkSx}>
        {t('socialLogin.legalNoticeTermsLinkLabel')}
      </Link>
      {t('socialLogin.legalNoticeCompactMiddle')}
      <Link component={RouterLink} to={privacyPath} target="_blank" rel="noopener" sx={authLegalLinkSx}>
        {t('socialLogin.legalNoticePrivacyLinkLabel')}
      </Link>
      {t('socialLogin.legalNoticeCompactSuffix')}
    </Typography>
  );
}
