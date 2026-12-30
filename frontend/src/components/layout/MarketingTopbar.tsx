import { useTranslation } from '../../i18n';
import { usePublicPagePath } from '../../seo/usePublicPagePath';
import type { PublicSession } from '../../auth/usePublicSession';
import PublicTopbar from './PublicTopbar';

/**
 * The topbar of the public marketing pages (landing page, about page, user
 * manual): the landing page's section anchors, then the manual and the about
 * page.
 */
export default function MarketingTopbar({ session }: { session: PublicSession }) {
  const { t } = useTranslation('home');
  const manualPath = usePublicPagePath('manual');
  const aboutPath = usePublicPagePath('about');

  return (
    <PublicTopbar
      brandLabel={t('landing.title')}
      brandAriaLabel={t('topbar.brandAriaLabel')}
      anchors={[
        { id: 'funktionen', label: t('topbar.nav.features') },
        { id: 'kulturbibliothek', label: t('topbar.nav.cropLibrary') },
        { id: 'open-source', label: t('topbar.nav.openSource') },
      ]}
      pageLinks={[
        { path: manualPath, label: t('topbar.nav.manual') },
        { path: aboutPath, label: t('topbar.nav.about') },
      ]}
      menuAriaLabel={t('topbar.menuAriaLabel')}
      navAriaLabel={t('topbar.navAriaLabel')}
      signInLabel={t('topbar.signIn')}
      goToAppLabel={t('topbar.goToApp')}
      session={session}
    />
  );
}
