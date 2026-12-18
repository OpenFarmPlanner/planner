import type { PublicCropChangeProposalStatus } from '../../api/types';

export function contributionStatusColor(
  status: PublicCropChangeProposalStatus,
): 'warning' | 'success' | 'info' | 'error' | 'default' {
  switch (status) {
    case 'pending':
      return 'warning';
    case 'approved':
      return 'success';
    case 'partially_approved':
      return 'info';
    case 'rejected':
      return 'error';
    case 'merged':
      return 'info';
    case 'withdrawn':
      return 'default';
    case 'closed':
      return 'default';
    // Published without a moderator's review: deliberately not the success
    // colour of an approval (#2419).
    case 'live':
      return 'info';
    case 'reverted':
      return 'default';
  }
}
