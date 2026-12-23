import { publicCropAPI } from '../api/api';

/**
 * Contributions waiting for a moderator: the pending ones plus decided ones
 * with a new reply (#2753; a pending one with a reply counts once). Shared by
 * the library's topbar badge and the moderation page's tab.
 */
export async function fetchOpenContributionCount(): Promise<number> {
  const [pending, replies] = await Promise.all([
    publicCropAPI.pendingChangeProposals({ page_size: 1 }),
    publicCropAPI.pendingChangeProposals({ status: 'new_replies', page_size: 1 }),
  ]);
  return pending.data.count + (replies.data.decided_count ?? 0);
}
