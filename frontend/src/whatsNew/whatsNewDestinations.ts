import type { TFunction } from 'i18next';
import { MAIN_NAV_ITEMS, type MainNavigationItem } from '../navigation/mainNavigation';

const NON_MAIN_DESTINATION_KEYS: Readonly<Record<string, string>> = {
  '/app/dashboard': 'dashboard',
  '/app/account-settings': 'accountSettings',
  '/app/project-settings': 'project.settings',
  '/app/public-library-moderation': 'publicLibraryModeration',
  '/app/notifications': 'globalMenu.notifications',
  '/app/help': 'globalMenu.manual',
  '/app/manual': 'globalMenu.manual',
};

function linkPathname(link: string): string {
  const withoutHash = link.split('#', 1)[0];
  const withoutQuery = withoutHash.split('?', 1)[0];
  return withoutQuery.replace(/\/$/, '') || '/';
}

function findMainNavItem(link: string | null): MainNavigationItem | undefined {
  if (!link) return undefined;
  const pathname = linkPathname(link);
  return MAIN_NAV_ITEMS.find(
    (item) =>
      item.to === pathname
      || (item.activeAliases ?? []).includes(pathname)
      || (item.activePathPrefixes ?? []).some((prefix) => pathname.startsWith(prefix)),
  );
}

/**
 * Resolves a concise, localized destination label from an internal `/app/...` link
 * using the app's canonical navigation labels, falling back to the generic label.
 */
export function destinationLinkLabel(link: string, t: TFunction<'navigation'>): string {
  const pathname = linkPathname(link);
  const mainItem = findMainNavItem(link);
  const key = mainItem?.labelKey ?? NON_MAIN_DESTINATION_KEYS[pathname];
  if (!key) return t('whatsNew.open');
  const destination = t(key as never) as string;
  return t('whatsNew.openDestination', { destination });
}

/** True only while the link's canonical navigation destination is marked Beta in mainNavigation.ts. */
export function isBetaDestination(link: string | null): boolean {
  return findMainNavItem(link)?.stage === 'beta';
}
