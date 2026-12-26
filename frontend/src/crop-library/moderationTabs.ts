/** The tabs of the moderation page and their place in its URL (#2935). */

export const MODERATION_TAB_PARAM = 'tab';
export const MODERATION_PAGE_PATH = '/app/public-library-moderation';

export const MODERATION_TABS = ['contributions', 'species', 'plant-health', 'published', 'contributors'] as const;

export type ModerationTab = (typeof MODERATION_TABS)[number];

const DEFAULT_TAB: ModerationTab = 'contributions';

export const moderationTabPath = (tab: ModerationTab): string => (
  `${MODERATION_PAGE_PATH}?${MODERATION_TAB_PARAM}=${tab}`
);

/**
 * The shown tab. Deep links to one contribution or crop species decide it on
 * their own; an unknown or unavailable value shows the default tab.
 */
export function resolveModerationTab(
  searchParams: URLSearchParams,
  availableTabs: readonly ModerationTab[],
): ModerationTab {
  if (searchParams.has('contributionId')) return 'contributions';
  if (searchParams.has('speciesId')) return 'species';
  const requested = searchParams.get(MODERATION_TAB_PARAM);
  return availableTabs.find((tab) => tab === requested) ?? DEFAULT_TAB;
}
