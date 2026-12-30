import { publicCropAPI } from '../api/api';

export interface ContributionModerationCounts {
  /** Pending contributions plus decided ones with an unhandled reply (#2753). */
  open: number;
  /** Contributions of any status with an unhandled reply (#3359). */
  newReplies: number;
}

/**
 * Moderation counts fetched in one round trip: open contributions for the tab
 * and topbar badge (#2753; a pending one with a reply counts once), and the
 * total of the "new replies" view (#3359).
 */
export async function fetchContributionCounts(): Promise<ContributionModerationCounts> {
  const [pending, replies] = await Promise.all([
    publicCropAPI.pendingChangeProposals({ page_size: 1 }),
    publicCropAPI.pendingChangeProposals({ status: 'new_replies', page_size: 1 }),
  ]);
  return {
    open: pending.data.count + (replies.data.decided_count ?? 0),
    newReplies: replies.data.count ?? 0,
  };
}

/**
 * Contributions waiting for a moderator: the pending ones plus decided ones
 * with a new reply (#2753; a pending one with a reply counts once). Shared by
 * the library's topbar badge and the moderation page's tab.
 */
export async function fetchOpenContributionCount(): Promise<number> {
  return (await fetchContributionCounts()).open;
}
