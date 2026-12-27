import { Box, Link, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from '../../i18n';
import { usePublicPagePath } from '../../seo/usePublicPagePath';
import LegalDocumentLayout from '../../components/legal/LegalDocumentLayout';
import { formatLegalLanguageVersions } from '../../components/legal/formatLegalLanguageVersions';

const privacySections = [
  'controller',
  'generalNotice',
  'hosting',
  'cloudflare',
  'registration',
  'turnstile',
  'socialLogin',
  'projectData',
  'serviceUsage',
  'publicLibrary',
  'emailCommunication',
  'cookies',
  'localStorage',
  'dataSharing',
  'thirdCountryTransfers',
  'mandatoryProvision',
  'storageDuration',
  'rights',
  'complaint',
  'changes',
  'languageVersions',
] as const;

const privacySectionBulletKeys: Partial<Record<(typeof privacySections)[number], readonly string[]>> = {
  hosting: ['ipAddress', 'requestTime', 'requestedResource', 'browser', 'operatingSystem', 'referrerUrl'],
  registration: ['emailAddress', 'nameOptional', 'encryptedPassword'],
  socialLogin: ['receivedData', 'storedData', 'purpose', 'disconnect'],
  publicLibrary: ['publicContent', 'attribution', 'moderation', 'moderationMessages', 'moderatorRole', 'persistence', 'removal', 'futureOutlook'],
  emailCommunication: ['registration', 'accountActivation', 'passwordReset', 'projectInvitations', 'systemNotifications'],
  cookies: ['sessionCookies', 'securityCookies'],
  rights: ['access', 'rectification', 'deletion', 'restriction', 'portability', 'objection', 'consentWithdrawal'],
} as const;

/** Titled paragraphs shown after a section's own text; each pair is a heading key and a text key. */
const privacySectionSubsections: Partial<
  Record<(typeof privacySections)[number], ReadonlyArray<{ heading: string; text: string }>>
> = {
  publicLibrary: [
    { heading: 'trustHeading', text: 'trust' },
    { heading: 'objectionHeading', text: 'objection' },
  ],
  storageDuration: [{ heading: 'storageHeading', text: 'storage' }],
} as const;

export default function PrivacyPolicyPage() {
  const { t, i18n } = useTranslation('home');
  const termsPath = usePublicPagePath('terms');

  return (
    <LegalDocumentLayout
      title={t('legal.privacy.title')}
      actions={
        <Link component={RouterLink} to={termsPath} underline="hover">
          {t('legal.terms.title')}
        </Link>
      }
    >
      {privacySections.map((sectionKey, index) => {
        const bulletKeys = privacySectionBulletKeys[sectionKey];
        const subsections = privacySectionSubsections[sectionKey] ?? [];
        return (
          <Stack key={sectionKey} spacing={1}>
            <Typography variant="h6">{`${index + 1}. ${t(`legal.privacy.sections.${sectionKey}.title`)}`}</Typography>
            <Typography color="text.secondary" sx={{ whiteSpace: 'pre-line' }}>
              {sectionKey === 'languageVersions'
                ? formatLegalLanguageVersions(t, i18n.language, 'privacy')
                : t(`legal.privacy.sections.${sectionKey}.content`)}
            </Typography>
            {bulletKeys ? (
              <Box component="ul" sx={{ mt: 0, mb: 0, pl: 3, color: 'text.secondary' }}>
                {bulletKeys.map((bulletKey) => (
                  <li key={bulletKey}>{t(`legal.privacy.sections.${sectionKey}.bullets.${bulletKey}`)}</li>
                ))}
              </Box>
            ) : null}
            {i18n.exists(`home:legal.privacy.sections.${sectionKey}.afterBullets`) ? (
              <Typography color="text.secondary">
                {t(`legal.privacy.sections.${sectionKey}.afterBullets`)}
              </Typography>
            ) : null}
            {i18n.exists(`home:legal.privacy.sections.${sectionKey}.legalBasis`) ? (
              <Typography color="text.secondary" sx={{ fontWeight: 500 }}>
                {t(`legal.privacy.sections.${sectionKey}.legalBasis`)}
              </Typography>
            ) : null}
            {i18n.exists(`home:legal.privacy.sections.${sectionKey}.contact`) ? (
              <Typography color="text.secondary">{t(`legal.privacy.sections.${sectionKey}.contact`)}</Typography>
            ) : null}
            {subsections.map(({ heading, text }) => (
              <Stack key={text} spacing={0.5} id={`privacy-${sectionKey}-${text}`} sx={{ pt: 1 }}>
                <Typography variant="subtitle1" component="h6" sx={{ fontWeight: 600 }}>
                  {t(`legal.privacy.sections.${sectionKey}.${heading}`)}
                </Typography>
                <Typography color="text.secondary">{t(`legal.privacy.sections.${sectionKey}.${text}`)}</Typography>
              </Stack>
            ))}
          </Stack>
        );
      })}

      <Typography color="text.secondary">{t('legal.privacy.version')}</Typography>
    </LegalDocumentLayout>
  );
}
