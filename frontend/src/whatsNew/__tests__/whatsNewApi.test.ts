import { beforeEach, describe, expect, it, vi } from 'vitest';

const { postHintUpdate } = vi.hoisted(() => ({ postHintUpdate: vi.fn().mockResolvedValue({}) }));
vi.mock('../../auth/accountHintApi', () => ({ postHintUpdate }));
vi.mock('../../auth/authApi', () => ({ request: vi.fn() }));

import { claimWhatsNewSummary } from '../whatsNewApi';

describe('whatsNewApi', () => {
  beforeEach(() => postHintUpdate.mockClear());

  it('tells the server this client renders the legal-notice block when it claims the overview', async () => {
    await claimWhatsNewSummary(7);
    expect(postHintUpdate).toHaveBeenCalledWith('/auth/account/whats-new/summary/', { account: 7, legal: true, summaries: true });
  });
});
