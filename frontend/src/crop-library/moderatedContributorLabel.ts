import type { TFunction } from 'i18next';

/**
 * Formats a contributor's label inside the crop-library moderation area (#3159).
 *
 * - Chosen public display name -> the public name, unchanged.
 * - Existing account without a public name -> `"Anonym #412"` (en: `"Anonymous #412"`).
 * - Deleted account (`accountId === null`) -> `"Gelöschtes Konto"` (en: `"Deleted account"`).
 * - Missing id (`accountId === undefined`) -> plain `"Anonym"` fallback.
 *
 * Never use this helper on public pages, discussions, version histories, or
 * project/"My contributions" views, and never for moderator labels.
 */
export function formatModeratedContributorLabel(
  t: TFunction,
  displayName: string | null | undefined,
  accountId: number | null | undefined,
): string {
  const trimmed = displayName?.trim();
  if (trimmed) return trimmed;
  if (typeof accountId === 'number') {
    return t('crops:library.moderation.anonymousAccount', { id: accountId });
  }
  if (accountId === null) {
    return t('crops:library.moderation.moderators.record.deletedAccount');
  }
  return t('crops:library.anonymousAuthor');
}
