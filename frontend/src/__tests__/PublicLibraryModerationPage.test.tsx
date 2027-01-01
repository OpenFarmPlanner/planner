import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../utils/globalSnackbar';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { MemoryRouter, useLocation } from 'react-router';
import PublicLibraryModerationPage from '../crop-library/pages/PublicLibraryModerationPage';

const authUser = vi.hoisted(() => ({
  is_public_library_moderator: true,
  is_staff: true,
  is_superuser: false,
  crop_library_contributor_trust_enabled: true,
}));

const apiMocks = vi.hoisted(() => ({
  moderatorOverview: vi.fn(),
  moderatorInvite: vi.fn(),
  moderatorRemove: vi.fn(),
  moderatorWithdraw: vi.fn(),
  moderatorRoleEvents: vi.fn(),
  cropSpeciesList: vi.fn(),
  cropSpeciesApprove: vi.fn(),
  cropSpeciesReject: vi.fn(),
  cropSpeciesUndoReject: vi.fn(),
  cropSpeciesGet: vi.fn(),
  cropSpeciesUpdate: vi.fn(),
  cropSpeciesSharedScientificName: vi.fn(),
  moderatorRequestList: vi.fn(),
  moderatorRequestApprove: vi.fn(),
  moderatorRequestReject: vi.fn(),
  publicCropList: vi.fn(),
  publicCropRestore: vi.fn(),
  pendingChangeProposals: vi.fn(),
  changePackages: vi.fn(),
  discardChangePackage: vi.fn(),
  bulkChangeProposalReview: vi.fn(),
  bulkApproveChangeProposals: vi.fn(),
  moderationSuggestionEvaluation: vi.fn(),
  changeProposalReview: vi.fn(),
  approveChangeProposal: vi.fn(),
  undoApproveChangeProposal: vi.fn(),
  rejectChangeProposal: vi.fn(),
  undoRejectChangeProposal: vi.fn(),
  reopenChangeProposal: vi.fn(),
  mergeChangeProposal: vi.fn(),
  liveContributions: vi.fn(),
  markLiveContributionsSeen: vi.fn(),
  liveContributionRevertPreview: vi.fn(),
  revertLiveContribution: vi.fn(),
  contributionStats: vi.fn(),
  contributionPolicy: vi.fn(),
  speciesChanges: vi.fn(),
  setDirectPublication: vi.fn(),
  contributorTrustList: vi.fn(),
  contributorTrust: vi.fn(),
  setContributorTrust: vi.fn(),
  moderatorContributionMessages: vi.fn(),
  sendModeratorContributionMessage: vi.fn(),
  markContributionRepliesDone: vi.fn(),
  contributionInternalNotes: vi.fn(),
  addContributionInternalNote: vi.fn(),
  deleteContributionInternalNote: vi.fn(),
  moderatorTeam: vi.fn(),
  plantHealthList: vi.fn(),
}));

const noSharedScientificName = {
  species: [], species_total: 0, species_group: null, duplicate_signals: [],
};

/** The page reads `?contributionId=` from a reply notification's link (#2753). */
const renderPage = (initialEntry = '/app/public-library-moderation') => render(
  <MemoryRouter initialEntries={[initialEntry]}>
    <PublicLibraryModerationPage />
  </MemoryRouter>,
);

/** A new spinach variety an ordinary account published directly (#2419). */
const liveContribution = (overrides: Record<string, unknown> = {}) => ({
  id: 21,
  status: 'live',
  kind: 'sync_push',
  proposal_kind: 'edit',
  summary: 'Live contribution',
  origin_api: false,
  origin_declared_agent: false,
  public_crop: {
    id: 42, label: 'Spinat (Matador)', name: 'Spinat', variety: 'Matador', status: 'published', version: 6,
    crop_species_id: 3, crop_species_name: 'Spinat',
  },
  contributor: { id: 77, display_name: 'Mara', trust_level: 'new' },
  changed_fields: ['growth_duration_pre_cultivation_days'],
  base_version: 5,
  live_version: 6,
  routing: null,
  paired_contribution: { id: 22, status: 'pending' },
  open_report_count: 1,
  moderator_seen_at: null,
  seen_by: null,
  reverted_at: null,
  reverted_by: null,
  revert_result: null,
  created_at: '2026-12-09T08:00:00Z',
  ...overrides,
});

const contributionStats = {
  queued: 1, live: 1, partial_submissions: 1, accepted: 4, partially_accepted: 0, rejected: 2, reverted: 0,
  conflict: 1, unseen_live: 1,
};

const trustDetail = (overrides: Record<string, unknown> = {}) => ({
  user_id: 77,
  display_name: 'Mara',
  trust_level: 'new',
  is_moderator: false,
  can_change: true,
  contribution_counts: { live: 1, pending: 1 },
  current_decision_id: null,
  transitions: [],
  ...overrides,
});

/** The field-group review of the queued proposal: one changed growth duration. */
const ACTION_FAILED = 'Die Moderationsaktion konnte nicht ausgeführt werden.';

const growthReview = (overrides: Record<string, unknown> = {}) => ({
  proposal: 11,
  proposal_updated_at: '2026-07-27T08:00:00.123456Z',
  kind: 'edit',
  status: 'approvable',
  base_status: 'recorded',
  base_version: 3,
  current_version: 4,
  bulk_eligible: true,
  groups: [{
    key: 'growth_duration_pre_cultivation_days',
    fields: ['growth_duration_pre_cultivation_days'],
    status: 'apply',
    base: { growth_duration_pre_cultivation_days: { value: 50, effective: 50, inherited_from: null } },
    current: { growth_duration_pre_cultivation_days: { value: 50, effective: 50, inherited_from: null } },
    proposed: { growth_duration_pre_cultivation_days: 55 },
    changes: { growth_duration_pre_cultivation_days: 'changed' },
    decidable: true,
    rejectable: true,
  }],
  inherited: {},
  inherits_from: null,
  identity_conflict: null,
  decisions: [],
  ...overrides,
});

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: authUser }),
}));

vi.mock('../crop-library/plant-health/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crop-library/plant-health/api')>();
  return { ...actual, plantHealthAPI: { ...actual.plantHealthAPI, list: apiMocks.plantHealthList } };
});

vi.mock('../api/api', () => ({
  cropSpeciesAPI: {
    list: apiMocks.cropSpeciesList,
    listAll: async (params?: unknown) => (await apiMocks.cropSpeciesList(params)).data,
    approve: apiMocks.cropSpeciesApprove,
    reject: apiMocks.cropSpeciesReject,
    undoReject: apiMocks.cropSpeciesUndoReject,
    get: apiMocks.cropSpeciesGet,
    update: apiMocks.cropSpeciesUpdate,
    sharedScientificName: apiMocks.cropSpeciesSharedScientificName,
  },
  publicLibraryModeratorRequestAPI: {
    list: apiMocks.moderatorRequestList,
    approve: apiMocks.moderatorRequestApprove,
    reject: apiMocks.moderatorRequestReject,
  },
  publicLibraryModeratorAPI: {
    overview: apiMocks.moderatorOverview,
    team: apiMocks.moderatorTeam,
    invite: apiMocks.moderatorInvite,
    remove: apiMocks.moderatorRemove,
    withdrawInvitation: apiMocks.moderatorWithdraw,
    roleEvents: apiMocks.moderatorRoleEvents,
  },
  publicCropAPI: {
    list: apiMocks.publicCropList,
    listAll: async (params?: unknown) => (await apiMocks.publicCropList(params)).data,
    restore: apiMocks.publicCropRestore,
    pendingChangeProposals: apiMocks.pendingChangeProposals,
    allPendingChangeProposals: async (params?: unknown) => (await apiMocks.pendingChangeProposals(params)).data,
    changePackages: apiMocks.changePackages,
    discardChangePackage: apiMocks.discardChangePackage,
    bulkChangeProposalReview: apiMocks.bulkChangeProposalReview,
    bulkApproveChangeProposals: apiMocks.bulkApproveChangeProposals,
    moderationSuggestionEvaluation: apiMocks.moderationSuggestionEvaluation,
    changeProposalReview: apiMocks.changeProposalReview,
    approveChangeProposal: apiMocks.approveChangeProposal,
    undoApproveChangeProposal: apiMocks.undoApproveChangeProposal,
    rejectChangeProposal: apiMocks.rejectChangeProposal,
    undoRejectChangeProposal: apiMocks.undoRejectChangeProposal,
    reopenChangeProposal: apiMocks.reopenChangeProposal,
    mergeChangeProposal: apiMocks.mergeChangeProposal,
    liveContributions: apiMocks.liveContributions,
    markLiveContributionsSeen: apiMocks.markLiveContributionsSeen,
    liveContributionRevertPreview: apiMocks.liveContributionRevertPreview,
    revertLiveContribution: apiMocks.revertLiveContribution,
    contributionStats: apiMocks.contributionStats,
    contributionPolicy: apiMocks.contributionPolicy,
    speciesChanges: apiMocks.speciesChanges,
    setDirectPublication: apiMocks.setDirectPublication,
    contributorTrustList: apiMocks.contributorTrustList,
    contributorTrust: apiMocks.contributorTrust,
    setContributorTrust: apiMocks.setContributorTrust,
    moderatorContributionMessages: apiMocks.moderatorContributionMessages,
    sendModeratorContributionMessage: apiMocks.sendModeratorContributionMessage,
    markContributionRepliesDone: apiMocks.markContributionRepliesDone,
    contributionInternalNotes: apiMocks.contributionInternalNotes,
    addContributionInternalNote: apiMocks.addContributionInternalNote,
    deleteContributionInternalNote: apiMocks.deleteContributionInternalNote,
  },
}));

const tabPath = (tab: string): string => `/app/public-library-moderation?tab=${tab}`;

/** Loads of the queue itself, without the count-only requests of the tabs. */
const queueLoadCount = (): number => (
  apiMocks.pendingChangeProposals.mock.calls.filter(([params]) => !(params as { page_size?: number })?.page_size).length
);

describe('PublicLibraryModerationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.moderatorOverview.mockResolvedValue({ data: { moderators: [], invitations: [] } });
    apiMocks.moderatorRoleEvents.mockResolvedValue({ data: { results: [], next: null } });
    apiMocks.plantHealthList.mockResolvedValue({ data: { count: 0, results: [] } });
    authUser.is_public_library_moderator = true;
    authUser.is_staff = true;
    authUser.is_superuser = false;
    authUser.crop_library_contributor_trust_enabled = true;
    apiMocks.cropSpeciesSharedScientificName.mockResolvedValue({ data: noSharedScientificName });
    // The proposal queue and the alias curation section read the same
    // endpoint; only the queue asks for `status: 'proposed'`, so the alias
    // table stays empty unless a test fills it.
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => (
      params?.status === 'proposed'
        ? Promise.resolve({
          data: {
            results: [
              {
                id: 7,
                name: 'Baumspinat',
                status: 'proposed',
                proposed_by_label: 'Mara',
                translations: [{ language_code: 'de', common_name: 'Baumspinat' }],
                similar_species: [{ id: 2, name: 'Spinat', match_type: 'similar' }],
              },
            ],
          },
        })
        : Promise.resolve({ data: { results: [] } })
    ));
    apiMocks.cropSpeciesApprove.mockResolvedValue({ data: { id: 7, name: 'Baumspinat', status: 'published' } });
    apiMocks.cropSpeciesReject.mockResolvedValue({
      data: {
        id: 7,
        name: 'Baumspinat',
        status: 'rejected',
        rejection_undo: {
          token: 'species-undo-token-7',
          expires_at: '2026-07-27T09:00:12Z',
          window_seconds: 12,
        },
      },
    });
    apiMocks.cropSpeciesUndoReject.mockResolvedValue({
      data: { id: 7, name: 'Baumspinat', status: 'proposed' },
    });
    apiMocks.moderatorRequestList.mockResolvedValue({
      data: {
        results: [
          {
            id: 3,
            user: 5,
            user_label: 'Jonas',
            motivation: 'Ich möchte helfen.',
            status: 'pending',
            created_at: '2026-07-27T08:00:00Z',
          },
        ],
      },
    });
    apiMocks.moderatorRequestApprove.mockResolvedValue({ data: { id: 3, status: 'approved' } });
    apiMocks.moderatorRequestReject.mockResolvedValue({ data: { id: 3, status: 'rejected' } });
    apiMocks.publicCropList.mockResolvedValue({ data: { results: [] } });
    apiMocks.moderationSuggestionEvaluation.mockResolvedValue({
      data: { window_days: 90, matched: 0, changed: 0, opposite: 0, unclear: 0, total: 0 },
    });
    apiMocks.publicCropRestore.mockResolvedValue({ data: { id: 9, status: 'published' } });
    apiMocks.moderatorContributionMessages.mockResolvedValue({
      data: {
        contribution: 11, status: 'pending', entries: [], state: null, max_length: 2000,
        can_send: true, has_unhandled_reply: false,
      },
    });
    apiMocks.contributionInternalNotes.mockResolvedValue({
      data: { contribution: 11, status: 'pending', can_write: true, max_length: 2000, notes: [] },
    });
    apiMocks.moderatorTeam.mockResolvedValue({
      data: {
        members: [{ user_id: 1, name: 'Team Alpha', languages: ['de', 'en'], is_admin: true }],
      },
    });
    apiMocks.changePackages.mockResolvedValue({ data: { results: [] } });
    apiMocks.pendingChangeProposals.mockResolvedValue({
      data: {
        count: 1,
        results: [
          {
            id: 11,
            public_crop: 42,
            public_crop_label: 'Tomate (Roma)',
            kind: 'edit',
            origin_api: true,
            origin_declared_agent: true,
            summary: 'Direct edit awaiting moderation (1 field(s) changed)',
            proposed_data: { growth_duration_pre_cultivation_days: 55 },
            public_crop_version: 4,
            base_version: 3,
            base_status: 'recorded',
            status: 'pending',
            proposed_by_label: 'Mara',
            created_at: '2026-07-27T08:00:00Z',
            updated_at: '2026-07-27T08:00:00.123456Z',
          },
        ],
      },
    });
    apiMocks.changeProposalReview.mockResolvedValue({ data: growthReview() });
    apiMocks.approveChangeProposal.mockResolvedValue({ data: { id: 11, status: 'approved' } });
    apiMocks.rejectChangeProposal.mockResolvedValue({
      data: {
        id: 11,
        status: 'rejected',
        revision: 1,
        updated_at: '2026-07-27T09:00:00.123456Z',
        rejection_undo: {
          token: 'undo-token-11',
          expires_at: '2026-07-27T09:00:12.123456Z',
          window_seconds: 12,
        },
      },
    });
    apiMocks.undoApproveChangeProposal.mockResolvedValue({ data: { id: 11, status: 'pending' } });
    apiMocks.undoRejectChangeProposal.mockResolvedValue({ data: { id: 11, status: 'pending' } });
    apiMocks.liveContributions.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.markLiveContributionsSeen.mockResolvedValue({ data: { updated: 1 } });
    apiMocks.contributionStats.mockResolvedValue({ data: contributionStats });
    apiMocks.contributionPolicy.mockResolvedValue({
      data: { direct_publication_enabled: true, changed_at: null, reason: '', history: [] },
    });
    apiMocks.contributorTrustList.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.speciesChanges.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.contributorTrust.mockResolvedValue({ data: trustDetail() });
  });

  it('approves a queued crop library contribution with a review note', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Beiträge zur Kulturbibliothek')).toBeInTheDocument();
    expect(screen.getByText('Tomate (Roma)')).toBeInTheDocument();
    expect(screen.getByText('Änderung')).toBeInTheDocument();
    expect(screen.getByText('API-Zugang')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));

    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    // The moderator must see what they are approving, next to what it replaces.
    const group = await within(dialog).findByRole('region', { name: /Kulturdauer|Wachstum/ });
    expect(group).toHaveTextContent('55');
    expect(group).toHaveTextContent('50');
    expect(apiMocks.changeProposalReview).toHaveBeenCalledWith(42, 11);
    await user.type(within(dialog).getByLabelText(/^Rückmeldung \(optional\)/), 'Plausibel.');
    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

    // The approval confirms the entry version and proposal revision that were reviewed (#2414).
    await waitFor(() => expect(apiMocks.approveChangeProposal).toHaveBeenCalledWith(42, 11, 'Plausibel.', {
      expected_version: 4,
      expected_proposal_updated_at: '2026-07-27T08:00:00.123456Z',
    }, undefined));
    expect(within(dialog).queryByText(/älter als die Konfliktprüfung/)).not.toBeInTheDocument();
  });

  it('shows the queue without waiting for the AI suggestion totals, which follow (#2751)', async () => {
    let resolveEvaluation: (value: unknown) => void = () => undefined;
    apiMocks.moderationSuggestionEvaluation.mockReturnValue(new Promise((resolve) => {
      resolveEvaluation = resolve;
    }));
    renderPage();

    expect(await screen.findByText('Tomate (Roma)')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-suggestion-evaluation')).not.toBeInTheDocument();

    resolveEvaluation({
      data: { window_days: 90, matched: 2, changed: 1, opposite: 0, unclear: 0, total: 3 },
    });
    expect(await screen.findByTestId('ai-suggestion-evaluation')).toHaveTextContent('2 wie vorgeschlagen entschieden');
  });

  it('keeps the queue when the AI suggestion totals fail to load (#2751)', async () => {
    apiMocks.moderationSuggestionEvaluation.mockRejectedValue(new Error('offline'));
    renderPage();

    expect(await screen.findByText('Tomate (Roma)')).toBeInTheDocument();
    expect(screen.queryByText('Die Moderationsdaten konnten nicht geladen werden.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ai-suggestion-evaluation')).not.toBeInTheDocument();
  });

  it('opens the contribution a reply notification links to and refreshes the view after a message (#2753)', async () => {
    const proposal = (await apiMocks.pendingChangeProposals()).data.results[0];
    const reply = {
      id: 5, kind: 'message', author_role: 'contributor', author_label: 'Mara', is_self: false,
      status: null, body: 'Laut Katalog 55 Tage.', created_at: '2026-07-28T08:00:00Z', handled: false,
    };
    apiMocks.moderatorContributionMessages.mockResolvedValue({
      data: {
        contribution: 11, status: 'pending', entries: [reply], state: 'reply_received', max_length: 2000,
        can_send: true, has_unhandled_reply: true, proposal,
      },
    });
    apiMocks.markContributionRepliesDone.mockResolvedValue({
      data: {
        contribution: 11, status: 'pending', entries: [{ ...reply, handled: true }], state: 'reply_handled',
        max_length: 2000, can_send: true, has_unhandled_reply: false,
      },
    });
    const user = userEvent.setup();
    renderPage('/app/public-library-moderation?contributionId=11');

    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    expect(await within(dialog).findByText('Laut Katalog 55 Tage.')).toBeInTheDocument();
    expect(apiMocks.moderatorContributionMessages).toHaveBeenCalledWith(11);
    const queueLoads = apiMocks.pendingChangeProposals.mock.calls.length;

    await user.click(within(dialog).getByRole('button', { name: 'Als erledigt markieren' }));
    await waitFor(() => expect(apiMocks.markContributionRepliesDone).toHaveBeenCalledWith(11));
    await waitFor(() => expect(apiMocks.pendingChangeProposals.mock.calls.length).toBeGreaterThan(queueLoads));
    expect(screen.getByRole('dialog', { name: 'Beitrag prüfen' })).toBeInTheDocument();
  });

  it('opens a partially approved contribution linked via ?contributionId= with per-field outcomes and messages (#3360)', async () => {
    const baseProposal = (await apiMocks.pendingChangeProposals()).data.results[0];
    const partialProposal = {
      ...baseProposal,
      id: 77,
      status: 'partially_approved' as const,
      reviewed_by_label: 'Moderator Anna',
      reviewed_at: '2026-12-27T10:30:00Z',
      review_note: 'Danke für den Vorschlag.',
      group_decisions: [
        {
          group: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          decision: 'accept' as const,
          note: '',
        },
        {
          group: 'row_spacing_m',
          fields: ['row_spacing_m'],
          decision: 'reject' as const,
          note: 'Bitte eine Quelle für 40 cm angeben.',
        },
      ],
    };
    const message = {
      id: 19,
      kind: 'message',
      author_role: 'contributor',
      author_label: 'Mara',
      is_self: false,
      status: null,
      body: 'Der Abstand stammt aus unserem Versuch.',
      created_at: '2026-12-28T09:00:00Z',
      handled: true,
    };
    apiMocks.moderatorContributionMessages.mockResolvedValue({
      data: {
        contribution: 77,
        status: 'partially_approved',
        entries: [message],
        state: 'reply_handled',
        max_length: 2000,
        can_send: true,
        has_unhandled_reply: false,
        proposal: partialProposal,
      },
    });

    renderPage('/app/public-library-moderation?contributionId=77');

    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    expect(apiMocks.moderatorContributionMessages).toHaveBeenCalledWith(77);
    expect(await within(dialog).findByText('Der Abstand stammt aus unserem Versuch.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Teilweise angenommen/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Bitte eine Quelle für 40 cm angeben\./)).toBeInTheDocument();
    expect(within(dialog).getByText('Danke für den Vorschlag.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Annehmen' })).not.toBeInTheDocument();
  });

  it('lists contributions with new replies in their own view (#2753)', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Neue Antworten (1)' }));
    await waitFor(() => expect(apiMocks.pendingChangeProposals).toHaveBeenCalledWith({ status: 'new_replies' }));
  });

  it('confirms a proposal without a recorded base against the current entry', async () => {
    const proposal = (await apiMocks.pendingChangeProposals()).data.results[0];
    apiMocks.pendingChangeProposals.mockResolvedValue({
      data: { count: 1, results: [{ ...proposal, base_version: null, base_status: 'unknown' }] },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    expect(within(dialog).getByText(/Dieser Vorschlag ist älter als die Konfliktprüfung/)).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('button', { name: 'Annehmen' }));

    await waitFor(() => expect(apiMocks.approveChangeProposal).toHaveBeenCalledWith(42, 11, '', {
      expected_version: 4,
      expected_proposal_updated_at: '2026-07-27T08:00:00.123456Z',
      review_against_current: true,
    }, undefined));
  });

  it('confirms a variety whose parent crop changed against the current parent', async () => {
    apiMocks.changeProposalReview.mockResolvedValue({
      data: growthReview({ status: 'parent_changed' }),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    expect(await within(dialog).findByText(/Die Freigabe verknüpft die aktuelle Kultur/)).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('button', { name: 'Annehmen' }));

    await waitFor(() => expect(apiMocks.approveChangeProposal).toHaveBeenCalledWith(
      42, 11, '', expect.objectContaining({ review_against_current: true }), undefined,
    ));
  });

  it.each([
    ['proposal_base_conflict', 'Der Bibliothekseintrag wurde während der Prüfung geändert', 2],
    ['proposal_review_stale', 'hat sich während der Prüfung geändert', 2],
    ['group_decisions_mismatch', 'hat sich während der Prüfung geändert', 2],
    ['variety_parent_changed', 'Die übergeordnete Kultur der Sorte', 2],
    ['linked_parent_entry_unavailable', 'Die übergeordnete Kultur der Sorte', 2],
    ['library_pin_field_not_allowed', 'Übernahme- oder Fixierungsfelder der übergeordneten Kultur', 1],
    ['library_pin_field_empty', 'Übernahme- oder Fixierungsfelder der übergeordneten Kultur', 1],
    ['invalid_public_crop_sync_fields', 'Übernahme- oder Fixierungsfelder der übergeordneten Kultur', 1],
    ['group_result_invalid', 'ergeben allein keinen gültigen Eintrag', 1],
  ])('explains a refused approval (%s)', async (code, message, loads) => {
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    apiMocks.approveChangeProposal.mockRejectedValue({ response: { status: 409, data: { code } } });
    const user = userEvent.setup();

    try {
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await within(dialog).findByRole('region');
      await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining(message),
      })));
      // A stale review reloads the queue so the next review confirms the new state.
      expect(queueLoadCount()).toBe(loads);
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it.each([
    ['Ablehnen', 'a network error', new Error('Network Error')],
    ['Annehmen', 'a server error', { response: { status: 502, data: {} } }],
  ])('keeps the dialog and its input when %s fails with %s, and sends a retry once (#3510)', async (label, _kind, failure) => {
    const decide = label === 'Annehmen' ? apiMocks.approveChangeProposal : apiMocks.rejectChangeProposal;
    decide.mockRejectedValueOnce(failure);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await within(dialog).findByRole('region');
    const field = within(dialog).getByLabelText(/^Rückmeldung \(optional\)/);
    await user.type(field, 'Bitte Quelle nennen');

    await user.click(within(dialog).getByRole('button', { name: label }));

    expect((await within(dialog).findByText(ACTION_FAILED)).closest('[role="alert"]')).not.toBeNull();
    expect(field).toHaveValue('Bitte Quelle nennen');
    expect(within(dialog).getByRole('button', { name: label })).toHaveFocus();
    // The input still counts as unsaved (#3390).
    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Änderungen verwerfen?' }))
      .getByRole('button', { name: 'Weiter bearbeiten' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' }))
      .not.toBeInTheDocument());

    await user.click(within(dialog).getByRole('button', { name: label }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitrag prüfen' })).not.toBeInTheDocument());
    expect(decide).toHaveBeenCalledTimes(2);
    expect(decide.mock.calls[1]).toEqual(decide.mock.calls[0]);
  });

  it('keeps the changed field decisions when a partial approval fails (#3510)', async () => {
    const review = growthReview();
    apiMocks.changeProposalReview.mockResolvedValue({
      data: {
        ...review,
        groups: [...review.groups, { ...review.groups[0], key: 'notes' }],
      },
    });
    apiMocks.approveChangeProposal.mockRejectedValueOnce(new Error('Network Error'));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await within(dialog).findAllByRole('region');
    const [rejectGroup] = within(dialog).getAllByRole('button', { name: 'Nicht übernehmen' });
    await user.click(rejectGroup);

    await user.click(within(dialog).getByRole('button', { name: 'Teilweise annehmen' }));

    expect(await within(dialog).findByText(ACTION_FAILED)).toBeInTheDocument();
    expect(rejectGroup).toHaveAttribute('aria-pressed', 'true');
    expect(apiMocks.changeProposalReview).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole('button', { name: 'Teilweise annehmen' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitrag prüfen' })).not.toBeInTheDocument());
    expect(apiMocks.approveChangeProposal).toHaveBeenCalledTimes(2);
  });

  it('closes and drops the row when a retry finds the contribution already decided (#3510)', async () => {
    apiMocks.rejectChangeProposal
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce({ response: { status: 400, data: { code: 'proposal_not_pending' } } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));
    await within(dialog).findByText(ACTION_FAILED);
    const loads = queueLoadCount();

    await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitrag prüfen' })).not.toBeInTheDocument());
    await waitFor(() => expect(queueLoadCount()).toBe(loads + 1));
  });

  it('approves the field groups the moderator accepted, against the reviewed version', async () => {
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    const review = growthReview({ current_version: 5, proposal_updated_at: '2026-07-28T09:00:00Z' });
    apiMocks.changeProposalReview.mockResolvedValue({
      data: {
        ...review,
        groups: [
          ...review.groups,
          {
            ...review.groups[0],
            key: 'notes', fields: ['notes'],
            base: null, current: { notes: { value: '', effective: '', inherited_from: null } },
            proposed: { notes: 'Früh ernten' }, changes: { notes: 'added' },
          },
        ],
      },
    });
    const user = userEvent.setup();

    try {
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      const notes = await within(dialog).findByRole('region', { name: 'Notizen' });
      await user.click(within(notes).getByRole('button', { name: 'Nicht übernehmen' }));
      await user.type(within(notes).getByRole('textbox', { name: 'Begründung (optional)' }), 'Zu ungenau');
      await user.click(within(dialog).getByRole('button', { name: 'Teilweise annehmen' }));

      // The review in the dialog is what the moderator confirmed, even when
      // the queue row was older (#2415).
      await waitFor(() => expect(apiMocks.approveChangeProposal).toHaveBeenCalledWith(42, 11, '', {
        expected_version: 5,
        expected_proposal_updated_at: '2026-07-28T09:00:00Z',
      }, [
        { group: 'growth_duration_pre_cultivation_days', decision: 'accept', note: '' },
        { group: 'notes', decision: 'reject', note: 'Zu ungenau' },
      ]));
      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'success', message: 'Der Beitrag wurde teilweise angenommen.',
      })));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('confirms before rejecting a species proposal that removes published entries and allows undoing (#3245, #3400)', async () => {
    apiMocks.publicCropList.mockImplementation((params?: { crop_species?: number }) => (
      Promise.resolve({ data: { count: params?.crop_species === 7 ? 2 : 0, results: [] } })
    ));
    const user = userEvent.setup();
    renderPage('/app/public-library-moderation?tab=species');
    const rejectButton = async () => within(await screen.findByRole('row', { name: 'Baumspinat' }))
      .getByRole('button', { name: 'Ablehnen' });

    await user.click(await rejectButton());
    const dialog = await screen.findByRole('dialog', { name: 'Kulturart ablehnen?' });
    expect(dialog).toHaveTextContent('2 veröffentlichte Einträge aus der Kulturbibliothek entfernt');
    expect(dialog).toHaveTextContent('Direkt danach lässt sich die Ablehnung kurz rückgängig machen.');
    expect(dialog).not.toHaveTextContent('lässt sich nicht rückgängig machen');
    expect(apiMocks.publicCropList).toHaveBeenCalledWith({ crop_species: 7, page_size: 1 });

    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiMocks.cropSpeciesReject).not.toHaveBeenCalled();

    await user.click(await rejectButton());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ablehnen' }));
    await waitFor(() => expect(apiMocks.cropSpeciesReject).toHaveBeenCalledWith(7));
    const snackbar = await screen.findByTestId('species-reject-undo-snackbar');
    expect(snackbar).toHaveTextContent('Der Kulturart-Vorschlag wurde abgelehnt.');
    await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));
    await waitFor(() => expect(apiMocks.cropSpeciesUndoReject).toHaveBeenCalledWith(7, {
      undo_token: 'species-undo-token-7',
    }));
  });

  it('rejects a species proposal without published entries at once, offers undo, and restores the queue (#3245, #3400)', async () => {
    apiMocks.publicCropList.mockImplementation((params?: { crop_species?: number }) => (
      params?.crop_species
        ? Promise.reject(new Error('offline'))
        : Promise.resolve({ data: { count: 0, results: [] } })
    ));
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage('/app/public-library-moderation?tab=species');
      const row = await screen.findByRole('row', { name: 'Baumspinat' });

      await user.click(within(row).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(within(row).getByRole('button', { name: 'Ablehnen' })).toBeEnabled());
      expect(apiMocks.cropSpeciesReject).not.toHaveBeenCalled();

      apiMocks.publicCropList.mockResolvedValue({ data: { count: 0, results: [] } });
      await user.click(within(row).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(apiMocks.cropSpeciesReject).toHaveBeenCalledWith(7));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      const undoSnackbar = await screen.findByTestId('species-reject-undo-snackbar');
      await user.click(within(undoSnackbar).getByRole('button', { name: /Rückgängig/ }));
      await waitFor(() => expect(apiMocks.cropSpeciesUndoReject).toHaveBeenCalledWith(7, {
        undo_token: 'species-undo-token-7',
      }));
      await waitFor(() => expect(screen.queryByTestId('species-reject-undo-snackbar')).not.toBeInTheDocument());
      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'success',
        message: 'Die Ablehnung wurde rückgängig gemacht. Der Kulturart-Vorschlag ist wieder offen.',
      })));
      expect(await screen.findByRole('row', { name: 'Baumspinat' })).toBeInTheDocument();
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('handles conflict, expiry, and retryable errors when undoing a species rejection (#3400)', async () => {
    const user = userEvent.setup();
    apiMocks.publicCropList.mockResolvedValue({ data: { count: 0, results: [] } });

    const terminalCases = [
      {
        code: 'rejection_undo_conflict',
        message: 'Die Ablehnung kann nicht rückgängig gemacht werden, weil der Vorschlag oder ein betroffener Eintrag inzwischen geändert wurde.',
      },
      {
        code: 'rejection_undo_expired',
        message: 'Die Zeit zum Rückgängigmachen dieser Ablehnung ist abgelaufen.',
      },
    ];

    for (const testCase of terminalCases) {
      apiMocks.cropSpeciesUndoReject.mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 409, data: { code: testCase.code } },
      });
      const snackbars: GlobalSnackbarDetail[] = [];
      const recordSnackbar = (event: Event) => {
        snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
      };
      window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      const { unmount } = renderPage('/app/public-library-moderation?tab=species');
      try {
        const row = await screen.findByRole('row', { name: 'Baumspinat' });
        await user.click(within(row).getByRole('button', { name: 'Ablehnen' }));
        const undoSnackbar = await screen.findByTestId('species-reject-undo-snackbar');
        await user.click(within(undoSnackbar).getByRole('button', { name: /Rückgängig/ }));

        await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
          severity: 'error',
          message: testCase.message,
        })));
        await waitFor(() => expect(screen.queryByTestId('species-reject-undo-snackbar')).not.toBeInTheDocument());
      } finally {
        unmount();
        window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      }
    }

    // Retryable failure keeps the snackbar open so the moderator can retry.
    apiMocks.cropSpeciesUndoReject
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({ data: { id: 7, name: 'Baumspinat', status: 'proposed' } });
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage('/app/public-library-moderation?tab=species');
      const row = await screen.findByRole('row', { name: 'Baumspinat' });
      await user.click(within(row).getByRole('button', { name: 'Ablehnen' }));
      const undoSnackbar = await screen.findByTestId('species-reject-undo-snackbar');
      await user.click(within(undoSnackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: 'Die Ablehnung konnte nicht rückgängig gemacht werden.',
      })));
      expect(screen.getByTestId('species-reject-undo-snackbar')).toBeInTheDocument();

      await user.click(within(screen.getByTestId('species-reject-undo-snackbar')).getByRole('button', { name: /Rückgängig/ }));
      await waitFor(() => expect(screen.queryByTestId('species-reject-undo-snackbar')).not.toBeInTheDocument());
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('rejects a queued contribution and reloads the queue', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

    await waitFor(() => expect(apiMocks.rejectChangeProposal).toHaveBeenCalledWith(42, 11, '', {
      expected_version: 4,
      expected_proposal_updated_at: '2026-07-27T08:00:00.123456Z',
    }));
    // Two calls: the initial load and the reload after the decision.
    await waitFor(() => expect(queueLoadCount()).toBe(2));
    expect(await screen.findByTestId('contribution-reject-undo-snackbar')).toBeInTheDocument();
  });

  it('undoes an accidental rejection from the snackbar and reloads the pending queue', async () => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

      const snackbar = await screen.findByTestId('contribution-reject-undo-snackbar');
      expect(within(snackbar).getByText('Der Beitrag wurde abgelehnt.')).toBeInTheDocument();

      await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(apiMocks.undoRejectChangeProposal).toHaveBeenCalledWith(42, 11, {
        undo_token: 'undo-token-11',
        expected_proposal_updated_at: '2026-07-27T09:00:00.123456Z',
        expected_proposal_revision: 1,
      }));
      // Initial load + reload after reject + reload after undo.
      await waitFor(() => expect(queueLoadCount()).toBe(3));
      expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'success',
        message: 'Die Ablehnung wurde rückgängig gemacht. Der Beitrag ist wieder offen.',
      }));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('undoes a single approval from the snackbar and reloads the pending queue', async () => {
    const user = userEvent.setup();
    apiMocks.approveChangeProposal.mockResolvedValueOnce({
      data: {
        id: 11,
        status: 'approved',
        revision: 1,
        updated_at: '2026-07-27T09:00:00.123456Z',
        approval_undo: {
          token: 'approve-undo-token-11',
          expires_at: '2026-07-27T09:00:12.123456Z',
          window_seconds: 12,
        },
      },
    });
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

      const snackbar = await screen.findByTestId('contribution-approve-undo-snackbar');
      expect(within(snackbar).getByText('Der Beitrag wurde angenommen und ist jetzt in der Bibliothek.')).toBeInTheDocument();

      await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(apiMocks.undoApproveChangeProposal).toHaveBeenCalledWith(42, 11, {
        undo_token: 'approve-undo-token-11',
        expected_proposal_updated_at: '2026-07-27T09:00:00.123456Z',
        expected_proposal_revision: 1,
      }));
      await waitFor(() => expect(queueLoadCount()).toBe(3));
      expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'success',
        message: 'Die Freigabe wurde rückgängig gemacht. Der Beitrag ist wieder offen.',
      }));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('shows localized refusal errors for approval undo conflict, expiry, and session requirement', async () => {
    const cases = [
      {
        code: 'approval_undo_conflict',
        message: 'Die Freigabe kann nicht rückgängig gemacht werden, weil der Eintrag, der Beitrag oder eine verknüpfte Projektkultur inzwischen geändert oder importiert wurde.',
      },
      {
        code: 'approval_undo_expired',
        message: 'Die Zeit zum Rückgängigmachen dieser Freigabe ist abgelaufen.',
      },
      {
        code: 'session_required',
        message: 'Eine Freigabe kann nur in der Web-App rückgängig gemacht werden.',
      },
    ];
    for (const testCase of cases) {
      const user = userEvent.setup();
      apiMocks.approveChangeProposal.mockResolvedValueOnce({
        data: {
          id: 11,
          status: 'approved',
          revision: 1,
          updated_at: '2026-07-27T09:00:00.123456Z',
          approval_undo: {
            token: `token-${testCase.code}`,
            expires_at: '2026-07-27T09:00:12.123456Z',
            window_seconds: 12,
          },
        },
      });
      apiMocks.undoApproveChangeProposal.mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: testCase.code === 'session_required' ? 403 : 409, data: { code: testCase.code } },
      });
      const snackbars: GlobalSnackbarDetail[] = [];
      const recordSnackbar = (event: Event) => {
        snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
      };
      window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      const { unmount } = renderPage();
      try {
        await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
        const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
        await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

        const snackbar = await screen.findByTestId('contribution-approve-undo-snackbar');
        await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

        await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
          severity: 'error',
          message: testCase.message,
        })));
      } finally {
        unmount();
        window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      }
    }
  });

  it('shows a localized error when a concurrent moderator action blocks undoing a rejection', async () => {
    const user = userEvent.setup();
    apiMocks.undoRejectChangeProposal.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: 'rejection_undo_conflict' } },
    });
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

      const snackbar = await screen.findByTestId('contribution-reject-undo-snackbar');
      await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: 'Die Ablehnung kann nicht rückgängig gemacht werden, weil dieser Beitrag inzwischen anderweitig bearbeitet wurde.',
      })));
      await waitFor(() => expect(queueLoadCount()).toBe(3));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('shows a localized error when the rejection undo window has expired', async () => {
    const user = userEvent.setup();
    apiMocks.undoRejectChangeProposal.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: 'rejection_undo_expired' } },
    });
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

      const snackbar = await screen.findByTestId('contribution-reject-undo-snackbar');
      await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: 'Die Zeit zum Rückgängigmachen dieser Ablehnung ist abgelaufen.',
      })));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('keeps the undo snackbar available after a retryable failure so the moderator can retry', async () => {
    const user = userEvent.setup();
    apiMocks.undoRejectChangeProposal
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({ data: { id: 11, status: 'pending' } });
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));

      const snackbar = await screen.findByTestId('contribution-reject-undo-snackbar');
      await user.click(within(snackbar).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: 'Die Ablehnung konnte nicht rückgängig gemacht werden.',
      })));
      // Snackbar and token stay available for retry after transient error.
      expect(screen.getByTestId('contribution-reject-undo-snackbar')).toBeInTheDocument();

      await user.click(within(screen.getByTestId('contribution-reject-undo-snackbar')).getByRole('button', { name: /Rückgängig/ }));

      await waitFor(() => expect(apiMocks.undoRejectChangeProposal).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByTestId('contribution-reject-undo-snackbar')).not.toBeInTheDocument());
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('stacks multiple rejection undo snackbars so an earlier rejection stays undoable', async () => {
    const user = userEvent.setup();
    apiMocks.pendingChangeProposals.mockResolvedValue({
      data: {
        count: 2,
        results: [
          {
            id: 11,
            public_crop: 42,
            public_crop_label: 'Tomate (Roma)',
            kind: 'edit',
            summary: 'First edit',
            proposed_data: { growth_duration_pre_cultivation_days: 55 },
            public_crop_version: 4,
            base_version: 3,
            base_status: 'recorded',
            revision: 1,
            status: 'pending',
            proposed_by_label: 'Mara',
            created_at: '2026-07-27T08:00:00Z',
            updated_at: '2026-07-27T08:00:00.123456Z',
          },
          {
            id: 12,
            public_crop: 43,
            public_crop_label: 'Spinat (Matador)',
            kind: 'edit',
            summary: 'Second edit',
            proposed_data: { growth_duration_pre_cultivation_days: 60 },
            public_crop_version: 2,
            base_version: 1,
            base_status: 'recorded',
            revision: 1,
            status: 'pending',
            proposed_by_label: 'Jonas',
            created_at: '2026-07-27T09:00:00Z',
            updated_at: '2026-07-27T09:00:00.123456Z',
          },
        ],
      },
    });
    apiMocks.rejectChangeProposal
      .mockResolvedValueOnce({
        data: {
          id: 11, status: 'rejected', revision: 1, updated_at: '2026-07-27T09:00:00Z',
          rejection_undo: { token: 'token-first', expires_at: '2026-07-27T09:00:12Z', window_seconds: 12 },
        },
      })
      .mockResolvedValueOnce({
        data: {
          id: 12, status: 'rejected', revision: 1, updated_at: '2026-07-27T09:01:00Z',
          rejection_undo: { token: 'token-second', expires_at: '2026-07-27T09:01:12Z', window_seconds: 12 },
        },
      });

    renderPage();

    const reviewButtons1 = await screen.findAllByRole('button', { name: 'Prüfen' });
    await user.click(reviewButtons1[0]);
    const dialog1 = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await user.click(within(dialog1).getByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('contribution-reject-undo-snackbar');

    const reviewButtons2 = await screen.findAllByRole('button', { name: 'Prüfen' });
    await user.click(reviewButtons2[1]);
    const dialog2 = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await user.click(within(dialog2).getByRole('button', { name: 'Ablehnen' }));

    const undoSnackbars = await screen.findAllByTestId('contribution-reject-undo-snackbar');
    expect(undoSnackbars).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Undo the first rejection specifically.
    await user.click(within(undoSnackbars[0]).getByRole('button', { name: /Rückgängig/ }));

    await waitFor(() => expect(apiMocks.undoRejectChangeProposal).toHaveBeenCalledWith(42, 11, {
      undo_token: 'token-first',
      expected_proposal_updated_at: '2026-07-27T09:00:00Z',
      expected_proposal_revision: 1,
    }));
    await waitFor(() => expect(screen.getAllByTestId('contribution-reject-undo-snackbar')).toHaveLength(1));
  });

  it('shows the new-publish wording for a queued brand-new entry', async () => {
    apiMocks.pendingChangeProposals.mockResolvedValue({
      data: {
        count: 1,
        results: [
          {
            id: 12,
            public_crop: 43,
            public_crop_label: 'Rhabarber (Holsteiner)',
            kind: 'new_publish',
            origin_api: false,
            origin_declared_agent: false,
            summary: 'New publish awaiting moderation',
            // Only the backend's internal plumbing keys, never a field diff.
            proposed_data: { _source_crop_id: 5, _publish_as_general: false },
            status: 'pending',
            proposed_by_label: 'Jonas',
            created_at: '2026-07-27T08:00:00Z',
          },
        ],
      },
    });
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Neuer Eintrag')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Prüfen' }));

    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    expect(within(dialog).getByText(/soll neu in die Kulturbibliothek aufgenommen werden/)).toBeInTheDocument();
    // The internal keys must not leak into the moderator's view.
    expect(within(dialog).queryByText(/_source_crop_id/)).not.toBeInTheDocument();
  });

  it('shows an empty state when no contribution is waiting', async () => {
    apiMocks.pendingChangeProposals.mockResolvedValue({ data: { count: 0, results: [] } });
    renderPage();

    expect(await screen.findByText('Keine offenen Beiträge.')).toBeInTheDocument();
  });

  const nameField = (language: string): HTMLElement => screen.getByLabelText(new RegExp(`^Name \\(${language}\\)`));
  const synonymField = (language: string): HTMLElement => screen.getByLabelText(new RegExp(`^Synonyme \\(${language}\\)`));
  const emptyTranslation = (languageCode: string, commonName: string) => ({
    language_code: languageCode, common_name: commonName, synonyms: [], regional_names: {},
  });

  it('reviews crop species proposals and admin moderator requests', async () => {
    const user = userEvent.setup();
    renderPage(tabPath('species'));

    expect(await screen.findByText('Kulturart-Vorschläge')).toBeInTheDocument();
    expect(screen.getAllByText('Baumspinat')).toHaveLength(2);
    expect(screen.getByText('Spinat')).toBeInTheDocument();
    expect(screen.getByText('Moderator-Anfragen')).toBeInTheDocument();
    expect(screen.getByText('Jonas')).toBeInTheDocument();
    const speciesTable = screen.getByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(within(speciesTable).getByRole('columnheader', { name: 'Deutsch' })).toBeInTheDocument();
    expect(within(speciesTable).queryByRole('columnheader', { name: 'Englisch' })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Annehmen' })[0]);

    expect(await screen.findByRole('dialog', { name: 'Kulturart annehmen' })).toBeInTheDocument();
    expect(nameField('Deutsch')).toHaveValue('Baumspinat');
    const approveButtons = screen.getAllByRole('button', { name: 'Annehmen' });
    const approveButton = approveButtons[approveButtons.length - 1];
    const message = 'Gib den Namen in dieser Sprache ein.';
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await user.click(approveButton);
    expect(screen.getAllByText(message)).toHaveLength(3);
    expect(nameField('Englisch')).toHaveFocus();
    expect(nameField('Englisch')).toHaveAccessibleDescription(message);
    await user.click(approveButton);
    expect(nameField('Englisch')).toHaveFocus();
    expect(apiMocks.cropSpeciesApprove).not.toHaveBeenCalled();

    await user.type(nameField('Englisch'), 'Tree spinach');
    expect(screen.getAllByText(message)).toHaveLength(2);
    await user.type(nameField('Französisch'), 'Chénopode géant');
    await user.type(nameField('Spanisch'), 'Cenizo gigante');
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await user.click(approveButton);

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(7, '', [
      emptyTranslation('de', 'Baumspinat'),
      emptyTranslation('en', 'Tree spinach'),
      emptyTranslation('fr', 'Chénopode géant'),
      emptyTranslation('es', 'Cenizo gigante'),
    ], { scientificName: '', confirmSharedScientificName: false }));
  });

  it('prefills the English approval field for an English species proposal', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesList.mockResolvedValue({
      data: {
        results: [
          {
            id: 8,
            name: 'Tree onion',
            status: 'proposed',
            proposed_by_label: 'Mara',
            translations: [{ language_code: 'en', common_name: 'Tree onion' }],
            similar_species: [],
          },
        ],
      },
    });

    renderPage(tabPath('species'));

    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));

    expect(nameField('Englisch')).toHaveValue('Tree onion');
    expect(nameField('Deutsch')).toHaveValue('');

    await user.type(nameField('Deutsch'), 'Baumzwiebel');
    await user.type(nameField('Französisch'), 'Oignon rocambole');
    await user.type(nameField('Spanisch'), 'Cebolla egipcia');
    const approveButtons = screen.getAllByRole('button', { name: 'Annehmen' });
    await user.click(approveButtons[approveButtons.length - 1]);

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(8, '', [
      emptyTranslation('de', 'Baumzwiebel'),
      emptyTranslation('en', 'Tree onion'),
      emptyTranslation('fr', 'Oignon rocambole'),
      emptyTranslation('es', 'Cebolla egipcia'),
    ], { scientificName: '', confirmSharedScientificName: false }));
  });

  it('shows and sends the stored synonyms and regional names of every language', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesList.mockResolvedValue({
      data: {
        results: [
          {
            id: 9,
            name: 'Erdmandel',
            scientific_name: 'Cyperus esculentus',
            family: 'Cyperaceae',
            status: 'proposed',
            proposed_by_label: 'Mara',
            translations: [
              {
                language_code: 'de', common_name: 'Erdmandel', synonyms: ['Tigernuss'],
                regional_names: { switzerland: 'Erdmandeli' },
              },
              { language_code: 'en', common_name: 'Tiger nut', synonyms: ['Chufa'], regional_names: {} },
              { language_code: 'fr', common_name: 'Souchet comestible', synonyms: [], regional_names: {} },
              { language_code: 'es', common_name: 'Chufa', synonyms: ['Juncia avellanada'], regional_names: {} },
            ],
            similar_species: [],
          },
        ],
      },
    });

    renderPage(tabPath('species'));

    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(within(speciesTable).getByText('Cyperus esculentus')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Alle Sprachen anzeigen' }));
    for (const language of ['Deutsch', 'Englisch', 'Französisch', 'Spanisch']) {
      expect(within(speciesTable).getByRole('columnheader', { name: language })).toBeInTheDocument();
    }
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));

    expect(screen.getByLabelText('Lateinischer Name')).toHaveValue('Cyperus esculentus');
    expect(screen.getByText('Pflanzenfamilie: Cyperaceae')).toBeInTheDocument();
    expect(nameField('Spanisch')).toHaveValue('Chufa');
    expect(synonymField('Deutsch')).toHaveValue('Tigernuss');
    expect(screen.getByLabelText('Name in der Schweiz')).toHaveValue('Erdmandeli');

    await user.type(synonymField('Deutsch'), ', Chufa');
    await user.type(screen.getByLabelText('Name in Österreich'), 'Erdmandel');
    const approveButtons = screen.getAllByRole('button', { name: 'Annehmen' });
    await user.click(approveButtons[approveButtons.length - 1]);

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(9, '', [
      {
        language_code: 'de', common_name: 'Erdmandel', synonyms: ['Tigernuss', 'Chufa'],
        regional_names: { switzerland: 'Erdmandeli', austria: 'Erdmandel' },
      },
      { language_code: 'en', common_name: 'Tiger nut', synonyms: ['Chufa'], regional_names: {} },
      { language_code: 'fr', common_name: 'Souchet comestible', synonyms: [], regional_names: {} },
      { language_code: 'es', common_name: 'Chufa', synonyms: ['Juncia avellanada'], regional_names: {} },
    ], { scientificName: 'Cyperus esculentus', confirmSharedScientificName: false }));
  });

  const completeProposal = {
    id: 31,
    name: 'Teststängelkohl',
    scientific_name: 'Brassica olerace',
    status: 'proposed',
    proposed_by_label: 'Mara',
    translations: [
      { language_code: 'de', common_name: 'Teststängelkohl', synonyms: [], regional_names: {} },
      { language_code: 'en', common_name: 'Test stem cole', synonyms: [], regional_names: {} },
      { language_code: 'fr', common_name: 'Chou test', synonyms: [], regional_names: {} },
      { language_code: 'es', common_name: 'Col de prueba', synonyms: [], regional_names: {} },
    ],
    similar_species: [],
  };

  it('lets the moderator correct the Latin name before approving', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { results: [completeProposal] } });

    renderPage(tabPath('species'));
    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));

    const latinName = screen.getByLabelText('Lateinischer Name');
    expect(latinName).toHaveValue('Brassica olerace');
    await user.clear(latinName);
    await user.type(latinName, ' Brassica oleracea ');
    const approveButtons = screen.getAllByRole('button', { name: 'Annehmen' });
    await user.click(approveButtons[approveButtons.length - 1]);

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(
      31, '', expect.any(Array), { scientificName: 'Brassica oleracea', confirmSharedScientificName: false },
    ));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Kulturart annehmen' })).not.toBeInTheDocument());
  });

  it('derives the EPPO source URL in the approval dialog instead of asking for it', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { results: [completeProposal] } });

    renderPage(tabPath('species'));
    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));
    const dialog = screen.getByRole('dialog', { name: 'Kulturart annehmen' });

    expect(within(dialog).queryByLabelText(/Quellen-URL/)).not.toBeInTheDocument();
    const code = within(dialog).getByLabelText(/EPPO-Code/);
    await user.type(code, 'brsol');
    expect(within(dialog).getByRole('link', { name: 'In der EPPO-Datenbank prüfen' }))
      .toHaveAttribute('href', 'https://gd.eppo.int/taxon/BRSOL');
    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(
      31, '', expect.any(Array), expect.objectContaining({
        eppoCode: 'BRSOL', eppoSourceUrl: 'https://gd.eppo.int/taxon/BRSOL',
      }),
    ));
  });

  it('flags an invalid EPPO code in the approval dialog without approving', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { results: [completeProposal] } });

    renderPage(tabPath('species'));
    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));
    const dialog = screen.getByRole('dialog', { name: 'Kulturart annehmen' });
    await user.type(within(dialog).getByLabelText(/EPPO-Code/), 'ab');
    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

    const message = 'Ein EPPO-Code besteht aus 5 oder 6 Buchstaben oder Ziffern.';
    expect(within(dialog).getByText(message)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/EPPO-Code/)).toHaveFocus();
    // Enter submits like the button.
    await user.keyboard('{Enter}');
    expect(within(dialog).getByLabelText(/EPPO-Code/)).toHaveFocus();
    expect(apiMocks.cropSpeciesApprove).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText(/EPPO-Code/), 'cde');
    expect(within(dialog).queryByText(message)).not.toBeInTheDocument();
  });

  const sharedNameReview = (overrides: Record<string, unknown> = {}) => ({
    species: [{ id: 4, name: 'Kale', display_name: 'Grünkohl' }, { id: 5, name: 'Kohlrabi' }],
    species_total: 2,
    species_group: null,
    duplicate_signals: [],
    ...overrides,
  });

  const openApprovalWithLatinName = async (user: ReturnType<typeof userEvent.setup>) => {
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { results: [{ ...completeProposal, scientific_name: 'Brassica oleracea' }] } });
    renderPage(tabPath('species'));
    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    await user.click(within(speciesTable).getByRole('button', { name: 'Annehmen' }));
    return screen.getByRole('dialog', { name: 'Kulturart annehmen' });
  };

  it('shows species sharing the Latin name as information and approves in one step', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesSharedScientificName.mockResolvedValue({ data: sharedNameReview() });
    const dialog = await openApprovalWithLatinName(user);

    const info = await within(dialog).findByTestId('shared-scientific-name-info');
    expect(info).toHaveTextContent('Gleiche botanische Art wie: Grünkohl, Kohlrabi');
    expect(within(info).getByRole('link', { name: 'Grünkohl' })).toHaveAttribute(
      'href', '/app/public-library-moderation?speciesId=4',
    );
    expect(within(dialog).queryByTestId('shared-scientific-name-warning')).not.toBeInTheDocument();
    expect(apiMocks.cropSpeciesSharedScientificName).toHaveBeenCalledWith(31, 'Brassica oleracea', expect.anything());

    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledTimes(1));
    expect(apiMocks.cropSpeciesApprove).toHaveBeenLastCalledWith(
      31, '', expect.any(Array), { scientificName: 'Brassica oleracea', confirmSharedScientificName: false },
    );
  });

  it('shows the species group instead of the list when the Latin name belongs to one', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesSharedScientificName.mockResolvedValue({
      data: sharedNameReview({ species_group: { id: 9, name: 'Cabbage', display_name: 'Kohl' } }),
    });
    const dialog = await openApprovalWithLatinName(user);

    const info = await within(dialog).findByTestId('shared-scientific-name-info');
    expect(info).toHaveTextContent('Gehört zur Sammelart: Kohl');
    expect(within(info).queryByRole('link', { name: 'Grünkohl' })).not.toBeInTheDocument();
  });

  it('asks for confirmation only on a real duplicate signal and names species and reason', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesSharedScientificName.mockResolvedValue({ data: sharedNameReview() });
    apiMocks.cropSpeciesApprove.mockRejectedValueOnce(Object.assign(new Error('conflict'), {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          code: 'shared_scientific_name',
          ...sharedNameReview({
            duplicate_signals: [{
              species_id: 4,
              species_name: 'Kale',
              species_display_name: 'Grünkohl',
              own_name: 'Eissalate',
              matching_name: 'Eissalat',
            }],
          }),
        },
      },
    }));
    const dialog = await openApprovalWithLatinName(user);
    await within(dialog).findByTestId('shared-scientific-name-info');
    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

    const warning = await within(dialog).findByTestId('shared-scientific-name-warning');
    expect(warning).toHaveTextContent('„Eissalate“ ähnelt „Eissalat“ bei Grünkohl.');
    expect(within(warning).getByRole('link', { name: 'Grünkohl' })).toHaveAttribute(
      'href', '/app/public-library-moderation?speciesId=4',
    );
    expect(within(dialog).queryByTestId('shared-scientific-name-info')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Trotzdem annehmen' }));

    await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenLastCalledWith(
      31, '', expect.any(Array), { scientificName: 'Brassica oleracea', confirmSharedScientificName: true },
    ));
  });

  it('drops the confirmation once the Latin name is edited again', async () => {
    const user = userEvent.setup();
    apiMocks.cropSpeciesApprove.mockRejectedValueOnce(Object.assign(new Error('conflict'), {
      isAxiosError: true,
      response: { status: 409, data: { code: 'shared_scientific_name', ...sharedNameReview() } },
    }));
    const dialog = await openApprovalWithLatinName(user);
    await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));
    await within(dialog).findByRole('button', { name: 'Trotzdem annehmen' });

    await user.type(within(dialog).getByLabelText('Lateinischer Name'), ' var. gongylodes');

    expect(within(dialog).queryByTestId('shared-scientific-name-warning')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Annehmen' })).toBeEnabled();
  });

  it('opens the species editor from the deep link of a species link', async () => {
    apiMocks.cropSpeciesGet.mockResolvedValue({
      data: { ...completeProposal, id: 4, status: 'published', scientific_name: 'Brassica oleracea' },
    });

    renderPage('/app/public-library-moderation?speciesId=4');

    await waitFor(() => expect(apiMocks.cropSpeciesGet).toHaveBeenCalledWith(4));
  });

  it('approves several complete proposals at once and reports failures per species', async () => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    const complete = (id: number, de: string, en: string, synonyms: string[] = []) => ({
      id,
      name: de,
      status: 'proposed',
      proposed_by_label: 'Mara',
      translations: [
        { language_code: 'de', common_name: de, synonyms, regional_names: {} },
        { language_code: 'en', common_name: en, synonyms: [], regional_names: {} },
        { language_code: 'fr', common_name: `${en} (fr)`, synonyms: [], regional_names: {} },
        { language_code: 'es', common_name: `${en} (es)`, synonyms: [], regional_names: {} },
      ],
      similar_species: [],
    });
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => Promise.resolve({
      data: {
        results: params?.status === 'proposed'
          ? [
            complete(11, 'Erdmandel', 'Tiger nut', ['Tigernuss']),
            complete(12, 'Akelei', 'Columbine'),
            {
              id: 13, name: 'Baumspinat', status: 'proposed', proposed_by_label: 'Mara',
              translations: [{ language_code: 'de', common_name: 'Baumspinat' }], similar_species: [],
            },
          ]
          : [],
      },
    }));
    apiMocks.cropSpeciesApprove.mockImplementation((id: number) => (
      id === 12 ? Promise.reject(new Error('duplicate')) : Promise.resolve({ data: { id, status: 'published' } })
    ));

    try {
      renderPage(tabPath('species'));
      const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
      expect(within(speciesTable).getByRole('checkbox', { name: '„Baumspinat“ auswählen' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '0 ausgewählte annehmen' })).toBeDisabled();

      await user.click(within(speciesTable).getByRole('checkbox', { name: 'Alle vollständigen Vorschläge auswählen' }));
      expect(within(speciesTable).getByRole('checkbox', { name: '„Erdmandel“ auswählen' })).toBeChecked();
      expect(within(speciesTable).getByRole('checkbox', { name: '„Akelei“ auswählen' })).toBeChecked();
      expect(within(speciesTable).getByRole('checkbox', { name: '„Baumspinat“ auswählen' })).not.toBeChecked();

      await user.click(screen.getByRole('button', { name: '2 ausgewählte annehmen' }));
      const confirmDialog = await screen.findByRole('dialog', { name: 'Kulturarten annehmen' });
      expect(within(confirmDialog).getByText('Erdmandel')).toBeInTheDocument();
      expect(within(confirmDialog).getByText('Akelei')).toBeInTheDocument();
      expect(within(confirmDialog).queryByText('Baumspinat')).not.toBeInTheDocument();
      await user.click(within(confirmDialog).getByRole('button', { name: 'Annehmen' }));

      await waitFor(() => expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledTimes(2));
      expect(apiMocks.cropSpeciesApprove).toHaveBeenCalledWith(11, '', [
        { language_code: 'de', common_name: 'Erdmandel', synonyms: ['Tigernuss'], regional_names: {} },
        { language_code: 'en', common_name: 'Tiger nut', synonyms: [], regional_names: {} },
        { language_code: 'fr', common_name: 'Tiger nut (fr)', synonyms: [], regional_names: {} },
        { language_code: 'es', common_name: 'Tiger nut (es)', synonyms: [], regional_names: {} },
      ]);
      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        severity: 'error',
        message: '1 Kulturart angenommen, 1 fehlgeschlagen: Akelei',
      })));
      // The failed proposal is still in the queue and stays selected for a retry.
      const reloadedTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
      expect(within(reloadedTable).getByRole('checkbox', { name: '„Akelei“ auswählen' })).toBeChecked();
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  const erdmandelProposal = {
    id: 21,
    name: 'Erdmandel',
    status: 'proposed',
    proposed_by_label: 'Mara',
    translations: [
      {
        language_code: 'de', common_name: 'Erdmandel', synonyms: ['Tigernuss', 'Chufa'],
        regional_names: { switzerland: 'Erdmandeli' },
      },
      { language_code: 'en', common_name: 'Tiger nut', synonyms: [], regional_names: {} },
      { language_code: 'fr', common_name: 'Souchet comestible', synonyms: ['Amande de terre'], regional_names: {} },
    ],
    similar_species: [],
  };

  it('shows only the current language with readable synonyms and regional names by default', async () => {
    window.localStorage.removeItem('moderationSpeciesAllLanguages');
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => Promise.resolve({
      data: { results: params?.status === 'proposed' ? [erdmandelProposal] : [] },
    }));
    renderPage(tabPath('species'));
    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(within(speciesTable).getByRole('columnheader', { name: 'Deutsch' })).toBeInTheDocument();
    expect(within(speciesTable).queryByRole('columnheader', { name: 'Französisch' })).not.toBeInTheDocument();
    expect(within(speciesTable).getByText('Synonyme: Tigernuss, Chufa')).toBeInTheDocument();
    expect(within(speciesTable).getByText('Name in der Schweiz: Erdmandeli')).toBeInTheDocument();
    expect(within(speciesTable).queryByText('Souchet comestible')).not.toBeInTheDocument();
    expect(within(speciesTable).getByLabelText('Übersetzungen: 3/8')).toBeInTheDocument();
  });

  it('switches the proposal table to one column per language and remembers the choice', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('moderationSpeciesAllLanguages');
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => Promise.resolve({
      data: { results: params?.status === 'proposed' ? [erdmandelProposal] : [] },
    }));
    const { unmount } = renderPage(tabPath('species'));

    const speciesTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(within(speciesTable).getByRole('columnheader', { name: 'Deutsch' })).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Alle Sprachen anzeigen' }));

    for (const language of ['Deutsch', 'Englisch', 'Französisch', 'Spanisch', 'Italienisch', 'Portugiesisch', 'Niederländisch', 'Schwedisch']) {
      expect(within(speciesTable).getByRole('columnheader', { name: language })).toBeInTheDocument();
    }
    expect(within(speciesTable).queryByRole('columnheader', { name: 'Sprachen' })).not.toBeInTheDocument();
    expect(within(speciesTable).getByText('Souchet comestible')).toBeInTheDocument();
    expect(within(speciesTable).getByText('Synonyme: Tigernuss, Chufa')).toBeInTheDocument();
    expect(within(speciesTable).getByText('Name in der Schweiz: Erdmandeli')).toBeInTheDocument();
    expect(within(speciesTable).getAllByText('fehlt')).toHaveLength(5);
    expect(window.localStorage.getItem('moderationSpeciesAllLanguages')).toBe('true');

    unmount();
    renderPage(tabPath('species'));
    const reloadedTable = await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(within(reloadedTable).getByRole('columnheader', { name: 'Spanisch' })).toBeInTheDocument();
    window.localStorage.removeItem('moderationSpeciesAllLanguages');
  });

  it('counts nonblank names in all supported languages and preserves selection across columns and UI language', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('moderationSpeciesAllLanguages');
    const translations = SUPPORTED_LANGUAGES.map(({ code }) => ({
      language_code: code, common_name: `${code} name`, synonyms: [`${code} synonym`],
    }));
    const proposals = [
      { id: 71, name: 'All languages', translations },
      { id: 72, name: 'Required only', translations: translations.map((item) => ({
        ...item, common_name: ['de', 'en', 'fr', 'es'].includes(item.language_code) ? item.common_name : '   ',
      })) },
      { id: 73, name: 'Missing required', translations: translations.map((item) => ({
        ...item, common_name: item.language_code === 'en' ? '   ' : item.common_name,
      })) },
    ];
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => Promise.resolve({
      data: { results: params?.status === 'proposed' ? proposals : [] },
    }));
    renderPage(tabPath('species'));
    const full = await screen.findByRole('row', { name: /All languages/ });
    expect(within(full).getByLabelText('Übersetzungen: 8/8')).toBeInTheDocument();
    const required = screen.getByRole('row', { name: /Required only/ });
    expect(within(required).getByLabelText('Übersetzungen: 4/8')).toBeInTheDocument();
    expect(within(required).getByRole('checkbox')).toBeEnabled();
    const missing = screen.getByRole('row', { name: /Missing required/ });
    expect(within(missing).getByLabelText('Übersetzungen: 7/8')).toBeInTheDocument();
    expect(within(missing).getByRole('checkbox')).toBeDisabled();
    await user.click(within(full).getByRole('checkbox'));
    await user.click(screen.getByRole('switch', { name: 'Alle Sprachen anzeigen' }));
    for (const code of ['it', 'pt', 'nl', 'sv']) {
      expect(within(full).getByText(`${code} name`)).toBeInTheDocument();
      expect(within(full).getByText(`Synonyme: ${code} synonym`)).toBeInTheDocument();
    }
    expect(full.querySelectorAll('[lang]')).toHaveLength(SUPPORTED_LANGUAGES.length);
    expect(within(full).getByRole('checkbox')).toBeChecked();
    try {
      await act(async () => { await loadLanguages(['it']); await i18n.changeLanguage('it'); });
      const translated = await screen.findByRole('row', { name: /All languages/ });
      expect(within(translated).getByRole('checkbox')).toBeChecked();
      await user.click(screen.getByRole('switch', { name: 'Mostra tutte le lingue' }));
      const current = screen.getByRole('row', { name: /All languages/ });
      expect(current.querySelectorAll('[lang]')).toHaveLength(1);
      expect(within(current).getByText('it name')).toBeInTheDocument();
      expect(within(current).queryByText('de name')).not.toBeInTheDocument();
      expect(within(current).getByRole('checkbox')).toBeChecked();
    } finally {
      await act(async () => { await i18n.changeLanguage('de'); });
      window.localStorage.removeItem('moderationSpeciesAllLanguages');
    }
  });

  it('lists removed public crops and restores one', async () => {
    const user = userEvent.setup();
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 9,
            name: 'Tomate',
            variety: 'Roma',
            status: 'removed',
            removal_reason: 'duplicate',
            updated_at: '2026-07-27T08:00:00Z',
          },
        ],
      },
    });
    renderPage(tabPath('published'));

    expect(await screen.findByText('Entfernte Kulturen')).toBeInTheDocument();
    expect(apiMocks.publicCropList).toHaveBeenCalledWith({ status: 'removed' });
    expect(screen.getByText('Tomate · Roma')).toBeInTheDocument();
    expect(screen.getByText('Duplikat')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Wiederherstellen' }));

    await waitFor(() => expect(apiMocks.publicCropRestore).toHaveBeenCalledWith(9));
  });

  it('keeps an entry in the removed list and explains when its crop species was rejected (#3399)', async () => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    try {
      apiMocks.publicCropList.mockResolvedValue({
        data: {
          results: [
            {
              id: 11,
              name: 'Scheinkultur',
              variety: 'Früh',
              status: 'removed',
              removal_reason: 'species_rejected',
              updated_at: '2026-12-30T08:00:00Z',
            },
          ],
        },
      });
      apiMocks.publicCropRestore.mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 400, data: { code: 'crop_species_rejected' } },
      });
      renderPage(tabPath('published'));

      expect(await screen.findByText('Scheinkultur · Früh')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Wiederherstellen' }));

      await waitFor(() => expect(apiMocks.publicCropRestore).toHaveBeenCalledWith(11));
      await waitFor(() => expect(snackbars).toHaveLength(1));
      expect(snackbars[0]).toEqual({
        message: 'Die Kulturart wurde abgelehnt. Der Eintrag kann unter dieser Kulturart nicht veröffentlicht werden. Das geht wieder, sobald die Kulturart erneut vorgeschlagen wurde.',
        severity: 'error',
      });
      expect(screen.getByText('Scheinkultur · Früh')).toBeInTheDocument();
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    }
  });

  it('says in the row which removed entries are blocked by a rejected crop species (#3474)', async () => {
    const removed = (id: number, variety: string, rest: Record<string, unknown>) => ({
      id, name: 'Scheinkultur', variety, status: 'removed', removal_reason: 'species_rejected',
      updated_at: '2026-12-30T08:00:00Z', ...rest,
    });
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          removed(11, 'Abgelehnt', { crop_species_status: 'rejected' }),
          removed(12, 'Erneut', { crop_species_status: 'proposed' }),
          removed(13, 'Angenommen', { crop_species_status: 'published' }),
          removed(14, 'Duplikat', { crop_species_status: 'rejected', removal_reason: 'duplicate' }),
          removed(15, 'Ersetzt', {
            crop_species_status: 'rejected',
            removal_reason: 'species_change',
            replaced_by: {
              change_id: 4, change_type: 'merge', committed_at: '2026-12-21T10:00:00Z',
              successors: [{ crop_species_id: 7, display_name: 'Gartensalat', public_crop_id: 12 }],
            },
          }),
        ],
      },
    });
    renderPage(tabPath('published'));

    await screen.findByText('Scheinkultur · Abgelehnt');
    const rowsWithNote = screen
      .getAllByRole('row')
      .filter((row) => row.textContent?.includes('Kulturart noch abgelehnt'))
      .map((row) => row.getAttribute('aria-label'));
    expect(rowsWithNote).toEqual(['Scheinkultur · Abgelehnt', 'Scheinkultur · Duplikat']);
  });

  it('renders a localized removal reason for withdrawn new-publish proposals', async () => {
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 10,
            name: 'Mangold',
            variety: 'Bright Lights',
            status: 'removed',
            removal_reason: 'proposal_withdrawn',
            updated_at: '2026-07-28T08:00:00Z',
          },
        ],
      },
    });
    renderPage(tabPath('published'));

    expect(await screen.findByText('Entfernte Kulturen')).toBeInTheDocument();
    expect(screen.getByText('Mangold · Bright Lights')).toBeInTheDocument();
    expect(screen.getByText('Veröffentlichungsvorschlag zurückgezogen')).toBeInTheDocument();
    expect(screen.queryByText('library.removeReasons.proposal_withdrawn')).not.toBeInTheDocument();
  });

  it('names the successors of an entry a crop species change withdrew (#2762)', async () => {
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 11,
            name: 'Salat',
            variety: '',
            status: 'removed',
            removal_reason: 'species_change',
            replaced_by: {
              change_id: 4,
              change_type: 'merge',
              committed_at: '2026-12-21T10:00:00Z',
              successors: [{ crop_species_id: 7, display_name: 'Gartensalat', public_crop_id: 12 }],
            },
            updated_at: '2026-12-21T10:00:00Z',
          },
        ],
      },
    });
    renderPage(tabPath('published'));

    expect(await screen.findByText('Entfernte Kulturen')).toBeInTheDocument();
    expect(screen.getByText('Durch Kulturart-Änderung ersetzt')).toBeInTheDocument();
    expect(screen.getByTestId('removed-entry-successors')).toHaveTextContent(
      'Der Eintrag wurde in Gartensalat zusammengeführt.',
    );
  });

  it('shows localized display_name in removed crops table while keeping variety untranslated', async () => {
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 11,
            name: 'Kale',
            display_name: 'Grünkohl',
            variety: 'Red Russian',
            status: 'removed',
            removal_reason: 'duplicate',
            updated_at: '2026-07-28T08:00:00Z',
          },
        ],
      },
    });
    renderPage(tabPath('published'));

    expect(await screen.findByText('Entfernte Kulturen')).toBeInTheDocument();
    expect(screen.getByText('Grünkohl · Red Russian')).toBeInTheDocument();
    expect(screen.queryByText('Kale · Red Russian')).not.toBeInTheDocument();
  });

  it('shows an empty state when there are no removed public crops', async () => {
    renderPage(tabPath('published'));

    expect(await screen.findByText('Entfernte Kulturen')).toBeInTheDocument();
    expect(screen.getByText('Keine entfernten Kulturen.')).toBeInTheDocument();
  });

  it('names the translated species group of a member species in the species list', async () => {
    const beefsteakTomato = {
      id: 80,
      name: 'Beefsteak tomato',
      display_name: 'Fleischtomate',
      status: 'published',
      is_species_group: false,
      species_group: {
        id: 79, name: 'Tomato', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 5,
      },
      translations: [],
    };
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => (
      params?.status === 'proposed'
        ? Promise.resolve({ data: { results: [] } })
        : Promise.resolve({ data: { results: [beefsteakTomato] } })
    ));

    renderPage(tabPath('species'));

    const speciesSection = await screen.findByRole('table', { name: 'Kulturarten' });
    expect(await within(speciesSection).findByText('Gehört zur Sammelart Tomate (5 Kulturarten)')).toBeInTheDocument();
  });

  it('lists retired species for editing and marks them as no longer selectable (#2762)', async () => {
    const salat = {
      id: 81, name: 'Salat', display_name: 'Salat', status: 'published', is_retired: true, translations: [],
    };
    const gartensalat = {
      id: 82, name: 'Gartensalat', display_name: 'Gartensalat', status: 'published', is_retired: false, translations: [],
    };
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => (
      params?.status === 'proposed'
        ? Promise.resolve({ data: { results: [] } })
        : Promise.resolve({ data: { results: [salat, gartensalat] } })
    ));

    renderPage(tabPath('species'));

    const speciesSection = await screen.findByRole('table', { name: 'Kulturarten' });
    const salatRow = (await within(speciesSection).findByText('Salat')).closest('tr') as HTMLElement;
    const gartenRow = within(speciesSection).getByText('Gartensalat').closest('tr') as HTMLElement;
    expect(within(salatRow).getByText('Nicht mehr wählbar')).toBeInTheDocument();
    expect(within(gartenRow).queryByText('Nicht mehr wählbar')).not.toBeInTheDocument();
    expect(apiMocks.cropSpeciesList).toHaveBeenCalledWith(
      expect.objectContaining({ include_retired: true }),
    );
  });

  it('confirms a changed Latin name of a published species only on a real duplicate signal', async () => {
    const user = userEvent.setup();
    const potato = {
      id: 12, name: 'Kartoffel', display_name: 'Kartoffel', status: 'published', scientific_name: '',
      translations: [{ language_code: 'de', common_name: 'Kartoffel', synonyms: [], regional_names: {} }],
    };
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { results: [potato] } });
    apiMocks.cropSpeciesGet.mockResolvedValue({ data: potato });
    apiMocks.cropSpeciesUpdate.mockRejectedValueOnce(Object.assign(new Error('conflict'), {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          code: 'shared_scientific_name',
          species: [{ id: 4, name: 'Tomate' }],
          species_total: 1,
          species_group: null,
          duplicate_signals: [{
            species_id: 4, species_name: 'Tomate', own_name: 'Erdapfel', matching_name: 'Erdapfel ',
          }],
        },
      },
    })).mockResolvedValue({ data: { ...potato, scientific_name: 'Solanum lycopersicum' } });

    renderPage(tabPath('species'));
    const speciesSection = await screen.findByRole('table', { name: 'Kulturarten' });
    await user.click(within(speciesSection).getByRole('button', { name: 'Kulturart bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Kulturart bearbeiten' });
    await user.type(await within(dialog).findByLabelText('Lateinischer Name der Kulturart'), 'Solanum lycopersicum');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    expect(await within(dialog).findByTestId('shared-scientific-name-warning')).toHaveTextContent('Tomate');
    await user.click(within(dialog).getByRole('button', { name: 'Trotzdem speichern' }));

    await waitFor(() => expect(apiMocks.cropSpeciesUpdate).toHaveBeenLastCalledWith(
      12, { scientific_name: 'Solanum lycopersicum' }, { confirmSharedScientificName: true },
    ));
  });

  it('edits the synonyms of a published crop species in the shared species dialog', async () => {
    const potato = {
      id: 12,
      name: 'Kartoffel',
      display_name: 'Kartoffel',
      status: 'published',
      translations: [
        {
          language_code: 'de',
          common_name: 'Kartoffel',
          synonyms: ['Erdapfel'],
          regional_names: {},
        },
      ],
    };
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => (
      params?.status === 'proposed'
        ? Promise.resolve({ data: { results: [] } })
        : Promise.resolve({ data: { results: [potato] } })
    ));
    apiMocks.cropSpeciesGet.mockResolvedValue({ data: potato });
    apiMocks.cropSpeciesUpdate.mockResolvedValue({
      data: {
        ...potato,
        translations: [{
          language_code: 'de',
          common_name: 'Kartoffel',
          synonyms: ['Erdapfel', 'Grundbirne'],
          regional_names: {},
        }],
      },
    });

    renderPage(tabPath('species'));

    const speciesSection = await screen.findByRole('table', { name: 'Kulturarten' });
    expect(screen.getByRole('heading', { name: 'Kulturarten' })).toBeInTheDocument();
    expect(within(speciesSection).getByText('Kartoffel')).toBeInTheDocument();
    expect(within(speciesSection).getByText('Erdapfel')).toBeInTheDocument();

    const openButton = within(speciesSection).getByRole('button', { name: 'Kulturart bearbeiten' });
    await userEvent.click(openButton);

    expect(await screen.findByRole('dialog', { name: 'Kulturart bearbeiten' })).toBeInTheDocument();
    const aliasField = await screen.findByLabelText('Synonyme (Deutsch)');
    expect(apiMocks.cropSpeciesGet).toHaveBeenCalledWith(12);
    expect(aliasField).toHaveValue('Erdapfel');
    await userEvent.type(aliasField, ', Grundbirne');
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => {
      expect(apiMocks.cropSpeciesUpdate).toHaveBeenCalledWith(12, {
        translations: [{
          language_code: 'de',
          common_name: 'Kartoffel',
          synonyms: ['Erdapfel', 'Grundbirne'],
          regional_names: {},
        }],
      });
    });
    await waitFor(() => {
      expect(screen.queryByLabelText('Synonyme (Deutsch)')).not.toBeInTheDocument();
    });
    expect(await within(speciesSection).findByText('Grundbirne')).toBeInTheDocument();
    await waitFor(() => expect(openButton).toHaveFocus());
  });

  it('hides moderator request management from non-admin moderators', async () => {
    authUser.is_staff = false;
    renderPage();

    expect(await screen.findByText('Kulturart-Vorschläge')).toBeInTheDocument();
    expect(screen.queryByText('Moderator-Anfragen')).not.toBeInTheDocument();
    expect(apiMocks.moderatorRequestList).not.toHaveBeenCalled();
  });

  it('keeps the earlier moderation page while contributor trust is inactive (#2419)', async () => {
    authUser.crop_library_contributor_trust_enabled = false;
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    renderPage();

    expect(await screen.findByText('Beiträge zur Kulturbibliothek')).toBeInTheDocument();
    expect(screen.queryByTestId('live-contributions-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contribution-policy-panel')).not.toBeInTheDocument();
    expect(apiMocks.liveContributions).not.toHaveBeenCalled();
    expect(apiMocks.contributionPolicy).not.toHaveBeenCalled();
    expect(apiMocks.contributionStats).not.toHaveBeenCalled();
  });

  it('lists direct publications apart from the queue and marks them as seen', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const feed = await screen.findByTestId('live-contributions-panel');
    const row = await within(feed).findByTestId('live-contribution-row-21');
    expect(row).toHaveTextContent('Spinat (Matador)');
    expect(row).toHaveTextContent('Rest: #22');
    expect(row).toHaveTextContent('1 Meldung');
    // The feed asks for unseen live contributions first; "seen" is not a review.
    expect(apiMocks.liveContributions).toHaveBeenCalledWith(expect.objectContaining({ status: 'live', seen: 'unseen' }));

    await user.click(within(row).getByRole('button', { name: 'Gesehen' }));
    await waitFor(() => expect(apiMocks.markLiveContributionsSeen).toHaveBeenCalledWith([21]));
    expect(screen.getByTestId('contribution-stat-conflict')).toHaveTextContent('1');
  });

  it('reverts only the field groups no later edit changed, against the previewed version', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution({ paired_contribution: null })] },
    });
    apiMocks.liveContributionRevertPreview.mockResolvedValue({
      data: {
        contribution: 21,
        kind: 'edit',
        current_version: 7,
        live_version: 6,
        blocker: null,
        later_versions: 0,
        groups: [
          {
            group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], status: 'revertible',
            live: { growth_duration_pre_cultivation_days: 49 }, previous: { growth_duration_pre_cultivation_days: null },
            current: { growth_duration_pre_cultivation_days: 49 },
          },
          {
            group: 'notes', fields: ['notes'], status: 'conflict',
            live: { notes: 'A' }, previous: { notes: '' }, current: { notes: 'B' },
          },
        ],
      },
    });
    apiMocks.revertLiveContribution.mockResolvedValue({
      data: { contribution: liveContribution({ status: 'reverted' }), preview: {} },
    });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Zurücknehmen' }));
    const dialog = await screen.findByRole('dialog', { name: /Beitrag zu „Spinat \(Matador\)“ zurücknehmen/ });
    expect(await within(dialog).findByTestId('live-contribution-revert-group-notes')).toHaveTextContent('Später geändert – bleibt');
    expect(within(dialog).getByTestId('live-contribution-revert-group-growth_duration_pre_cultivation_days')).toHaveTextContent('Wird zurückgesetzt');

    await user.click(within(dialog).getByRole('button', { name: 'Zurücknehmen' }));
    await waitFor(() => expect(apiMocks.revertLiveContribution).toHaveBeenCalledWith(21, 7));
  });

  it('grants and records contributor trust with a reason, validating missing fields on submit (#2711)', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.setContributorTrust.mockResolvedValue({
      data: trustDetail({
        trust_level: 'established',
        transitions: [{
          from_level: 'new', to_level: 'established', reason: 'Verlässliche Quellen',
          actor: { display_name: 'Moderation' }, created_at: '2026-12-10T08:00:00Z',
        }],
      }),
    });
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const user = userEvent.setup();

    try {
      renderPage(tabPath('published'));

      const row = await screen.findByTestId('live-contribution-row-21');
      await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
      expect(await within(dialog).findByText('Keine Moderationsrechte.', { exact: false })).toBeInTheDocument();

      const form = dialog.querySelector('form');
      expect(form).toHaveAttribute('novalidate');

      const save = within(dialog).getByRole('button', { name: 'Stufe speichern' });
      const levelGroup = within(dialog).getByRole('radiogroup', { name: 'Stufe' });
      const reasonInput = within(dialog).getByRole('textbox', { name: /Grund/ });
      const hintText = within(dialog).getByText(
        'Nur für die Moderation sichtbar. Sachlich und beitragsbezogen, ohne private Angaben.',
      );

      // Nothing is red and save stays enabled when the dialog opens.
      expect(save).toBeEnabled();
      expect(levelGroup).not.toHaveAttribute('aria-invalid', 'true');
      expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true');
      expect(within(dialog).queryByText('Wähle eine andere Stufe.')).not.toBeInTheDocument();
      expect(within(dialog).queryByText('Gib einen Grund an.')).not.toBeInTheDocument();

      // Submitting with both level unchanged and reason empty shows both errors and focuses level first.
      await user.click(save);
      expect(apiMocks.setContributorTrust).not.toHaveBeenCalled();
      const levelError = within(dialog).getByText('Wähle eine andere Stufe.');
      const reasonError = within(dialog).getByText('Gib einen Grund an.');
      expect(levelGroup).toHaveAttribute('aria-invalid', 'true');
      expect(levelGroup).toHaveAttribute('aria-describedby', levelError.id);
      expect(reasonInput).toHaveAttribute('aria-invalid', 'true');
      expect(reasonInput.getAttribute('aria-describedby')).toContain(reasonError.id);
      expect(reasonInput.getAttribute('aria-describedby')).toContain(hintText.id);
      expect(hintText).toBeVisible();
      expect(hintText).not.toHaveClass('Mui-error');
      expect(within(dialog).getByRole('radio', { name: /^Standard/ })).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

      // Picking a different level clears the level error while keeping the reason error.
      await user.click(within(dialog).getByRole('radio', { name: /^Vertrauenswürdig/ }));
      expect(within(dialog).queryByText('Wähle eine andere Stufe.')).not.toBeInTheDocument();
      expect(levelGroup).not.toHaveAttribute('aria-invalid', 'true');
      expect(within(dialog).getByText('Gib einen Grund an.')).toBeInTheDocument();

      // Whitespace-only input does not clear the reason error and still sends no request.
      scrollIntoView.mockClear();
      await user.type(reasonInput, '   ');
      expect(within(dialog).getByText('Gib einen Grund an.')).toBeInTheDocument();
      await user.click(save);
      expect(apiMocks.setContributorTrust).not.toHaveBeenCalled();
      expect(reasonInput).toHaveValue('   ');
      expect(reasonInput).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

      // Entering a real reason clears the error and allows saving.
      await user.clear(reasonInput);
      await user.type(reasonInput, 'Verlässliche Quellen');
      expect(within(dialog).queryByText('Gib einen Grund an.')).not.toBeInTheDocument();
      expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true');
      await user.click(save);

      await waitFor(() => expect(apiMocks.setContributorTrust).toHaveBeenCalledWith(77, {
        level: 'established', reason: 'Verlässliche Quellen', expected_level: 'new',
        expected_decision_id: null,
      }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitragsstufe von Mara' })).not.toBeInTheDocument());
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('replaces the reason of the current decision without changing the level (#2531, #2711)', async () => {
    const current = {
      from_level: 'new', to_level: 'review_required', reason: 'Spam von mara@example.com',
      actor: { display_name: 'Moderation' }, created_at: '2026-12-10T08:00:00Z',
    };
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.contributorTrust.mockResolvedValue({
      data: trustDetail({ trust_level: 'review_required', current_decision_id: 5, transitions: [current] }),
    });
    apiMocks.setContributorTrust.mockResolvedValue({
      data: trustDetail({
        trust_level: 'review_required',
        current_decision_id: 6,
        transitions: [{
          ...current, from_level: 'review_required', reason: 'Wiederholt ungeprüfte Werte',
          created_at: '2026-12-12T08:00:00Z',
        }, current],
      }),
    });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    expect(
      await within(dialog).findByText('Ersetzte Einträge werden spätestens 6 Monate danach gelöscht.'),
    ).toBeInTheDocument();
    const replace = within(dialog).getByRole('button', { name: 'Grund ersetzen' });
    const reasonInput = within(dialog).getByRole('textbox', { name: /Grund/ });
    expect(replace).toBeEnabled();

    await user.click(replace);
    expect(apiMocks.setContributorTrust).not.toHaveBeenCalled();
    expect(within(dialog).queryByText('Wähle eine andere Stufe.')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Gib einen Grund an.')).toBeInTheDocument();
    expect(reasonInput).toHaveAttribute('aria-invalid', 'true');
    expect(reasonInput).toHaveFocus();

    await user.type(reasonInput, 'Wiederholt ungeprüfte Werte');
    expect(within(dialog).queryByText('Gib einen Grund an.')).not.toBeInTheDocument();
    await user.click(replace);

    await waitFor(() => expect(apiMocks.setContributorTrust).toHaveBeenCalledWith(77, {
      level: 'review_required', reason: 'Wiederholt ungeprüfte Werte', expected_level: 'review_required',
      expected_decision_id: 5,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitragsstufe von Mara' })).not.toBeInTheDocument());

    apiMocks.contributorTrust.mockResolvedValue(await apiMocks.setContributorTrust.mock.results[0].value);
    await user.click(within(await screen.findByTestId('live-contribution-row-21')).getByRole('button', { name: 'Stufe verwalten' }));
    const reopened = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    expect(await within(reopened).findByText('Wiederholt ungeprüfte Werte')).toBeInTheDocument();
  });

  it('submits the trust dialog with Enter and prevents double submission while saving (#2711)', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    let resolveSave: ((value: { data: ReturnType<typeof trustDetail> }) => void) | undefined;
    apiMocks.setContributorTrust.mockImplementation(() => new Promise((resolve) => {
      resolveSave = resolve;
    }));
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    const standardRadio = await within(dialog).findByRole('radio', { name: /^Standard/ });
    standardRadio.focus();

    // Enter on an invalid form validates without sending a request.
    await user.keyboard('{Enter}');
    expect(apiMocks.setContributorTrust).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Wähle eine andere Stufe.')).toBeInTheDocument();
    expect(within(dialog).getByText('Gib einen Grund an.')).toBeInTheDocument();

    const establishedRadio = within(dialog).getByRole('radio', { name: /^Vertrauenswürdig/ });
    await user.click(establishedRadio);
    await user.type(within(dialog).getByRole('textbox', { name: /Grund/ }), 'Verlässliche Quellen');
    establishedRadio.focus();

    // Enter submits once; a second Enter or click while in flight is ignored and button shows loading state.
    await user.keyboard('{Enter}');
    const savingButton = within(dialog).getByRole('button', { name: 'Speichere…' });
    expect(savingButton).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(apiMocks.setContributorTrust).toHaveBeenCalledTimes(1);

    resolveSave?.({ data: trustDetail({ trust_level: 'established' }) });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitragsstufe von Mara' })).not.toBeInTheDocument());
  });

  it('returns focus to the opening button after the trust dialog closes (#2668)', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.setContributorTrust.mockResolvedValue({
      data: trustDetail({ trust_level: 'established' }),
    });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    await user.click(await within(dialog).findByRole('radio', { name: /^Vertrauenswürdig/ }));
    await user.type(within(dialog).getByRole('textbox', { name: /Grund/ }), 'Verlässliche Quellen');
    await user.click(within(dialog).getByRole('button', { name: 'Stufe speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitragsstufe von Mara' })).not.toBeInTheDocument());
    await waitFor(() => expect(
      within(screen.getByTestId('live-contribution-row-21')).getByRole('button', { name: 'Stufe verwalten' }),
    ).toHaveFocus());
  });

  it('falls back to the section when the opening row disappears during the refresh (#2668)', async () => {
    apiMocks.liveContributions
      .mockResolvedValueOnce({ data: { count: 1, next: null, previous: null, results: [liveContribution()] } })
      .mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.setContributorTrust.mockResolvedValue({ data: trustDetail({ trust_level: 'established' }) });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    await user.click(await within(dialog).findByRole('radio', { name: /^Vertrauenswürdig/ }));
    await user.type(within(dialog).getByRole('textbox', { name: /Grund/ }), 'Verlässliche Quellen');
    await user.click(within(dialog).getByRole('button', { name: 'Stufe speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Beitragsstufe von Mara' })).not.toBeInTheDocument());
    expect(screen.getByTestId('live-contributions-panel')).toBeInTheDocument();
  });

  it('keeps the trust dialog open with level and reason when saving fails (#2668)', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.setContributorTrust.mockRejectedValueOnce(new Error('boom'));
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    await user.click(await within(dialog).findByRole('radio', { name: /^Vertrauenswürdig/ }));
    await user.type(within(dialog).getByRole('textbox', { name: /Grund/ }), 'Verlässliche Quellen');
    await user.click(within(dialog).getByRole('button', { name: 'Stufe speichern' }));

    await waitFor(() => expect(within(dialog).getByRole('alert')).toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Beitragsstufe von Mara' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: /Grund/ })).toHaveValue('Verlässliche Quellen');
    expect(within(dialog).getByRole('radio', { name: /^Vertrauenswürdig/ })).toBeChecked();
  });

  it('reloads the decision when another moderator replaced it in the meantime (#2531)', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.contributorTrust.mockResolvedValue({
      data: trustDetail({ trust_level: 'review_required', current_decision_id: 5 }),
    });
    apiMocks.setContributorTrust.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: 'trust_decision_changed' } },
    });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    await within(dialog).findByRole('radio', { name: /^Standard/ });
    const loads = apiMocks.contributorTrust.mock.calls.length;
    await user.click(within(dialog).getByRole('radio', { name: /^Standard/ }));
    await user.type(within(dialog).getByRole('textbox', { name: /Grund/ }), 'Einsicht');
    await user.click(within(dialog).getByRole('button', { name: 'Stufe speichern' }));

    expect(
      await within(dialog).findByText('Eine andere Moderator:in hat die Entscheidung inzwischen geändert. Prüfe den aktuellen Stand.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Beitragsstufe von Mara' })).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: /Grund/ })).toHaveValue('Einsicht');
    await waitFor(() => expect(apiMocks.contributorTrust.mock.calls.length).toBeGreaterThan(loads));
  });

  it('shows the trust level as read-only when the moderator may not change it', async () => {
    apiMocks.liveContributions.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [liveContribution()] },
    });
    apiMocks.contributorTrust.mockResolvedValue({ data: trustDetail({ can_change: false, is_moderator: true }) });
    const user = userEvent.setup();
    renderPage(tabPath('published'));

    const row = await screen.findByTestId('live-contribution-row-21');
    await user.click(within(row).getByRole('button', { name: 'Stufe verwalten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitragsstufe von Mara' });
    expect(await within(dialog).findByText('Diese Stufe kannst du nicht ändern.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Stufe speichern' })).not.toBeInTheDocument();
  });

  it('pauses ordinary direct publication with field validation on submit and prevents double submit (#2711)', async () => {
    let resolveToggle: ((value: { data: Record<string, unknown> }) => void) | undefined;
    apiMocks.setDirectPublication.mockImplementation(() => new Promise((resolve) => {
      resolveToggle = resolve;
    }));
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    const user = userEvent.setup();

    try {
      renderPage(tabPath('contributors'));

      const panel = await screen.findByTestId('contribution-policy-panel');
      await user.click(await within(panel).findByRole('switch', { name: /Direkte Veröffentlichung für Standardkonten/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Direkte Veröffentlichung pausieren?' });
      expect(dialog.querySelector('form')).toHaveAttribute('novalidate');

      const confirm = within(dialog).getByRole('button', { name: 'Pausieren' });
      const reasonInput = within(dialog).getByRole('textbox', { name: /Grund/ });
      const hintText = within(dialog).getByText(
        'Nur für die Moderation sichtbar. Sachlich und beitragsbezogen, ohne private Angaben.',
      );

      // Button starts enabled and field is not red.
      expect(confirm).toBeEnabled();
      expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true');
      expect(within(dialog).queryByText('Gib einen Grund an.')).not.toBeInTheDocument();

      // Clicking confirm without a reason shows the error, preserves the hint, scrolls and focuses the field.
      await user.click(confirm);
      expect(apiMocks.setDirectPublication).not.toHaveBeenCalled();
      const reasonError = within(dialog).getByText('Gib einen Grund an.');
      expect(reasonInput).toHaveAttribute('aria-invalid', 'true');
      expect(reasonInput.getAttribute('aria-describedby')).toContain(reasonError.id);
      expect(reasonInput.getAttribute('aria-describedby')).toContain(hintText.id);
      expect(hintText).toBeVisible();
      expect(hintText).not.toHaveClass('Mui-error');
      expect(reasonInput).toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

      // Whitespace-only input does not clear the error or submit.
      await user.type(reasonInput, '   ');
      expect(within(dialog).getByText('Gib einen Grund an.')).toBeInTheDocument();
      await user.click(confirm);
      expect(apiMocks.setDirectPublication).not.toHaveBeenCalled();
      expect(reasonInput).toHaveValue('   ');

      // Entering a reason clears the error; submitting disables the button and blocks double submit.
      await user.clear(reasonInput);
      await user.type(reasonInput, 'Spamwelle');
      expect(within(dialog).queryByText('Gib einen Grund an.')).not.toBeInTheDocument();
      expect(reasonInput).not.toHaveAttribute('aria-invalid', 'true');

      confirm.focus();
      await user.keyboard('{Enter}');
      const savingButton = within(dialog).getByRole('button', { name: 'Speichere…' });
      expect(savingButton).toBeDisabled();
      await user.keyboard('{Enter}');
      expect(apiMocks.setDirectPublication).toHaveBeenCalledTimes(1);
      expect(apiMocks.setDirectPublication).toHaveBeenCalledWith({
        direct_publication_enabled: false, reason: 'Spamwelle', expected_enabled: true,
      });

      resolveToggle?.({
        data: {
          direct_publication_enabled: false,
          changed_at: '2026-12-10T08:00:00Z',
          reason: 'Spamwelle',
          history: [{
            direct_publication_enabled: false, reason: 'Spamwelle', actor: { display_name: 'Moderation' },
            created_at: '2026-12-10T08:00:00Z',
          }],
        },
      });
      expect(await within(panel).findByTestId('direct-publication-paused')).toBeInTheDocument();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('switches the contributions queue to Rejected and reopens a rejected proposal (#2603)', async () => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const onSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);

    const rejectedItem = {
      id: 91,
      public_crop: 42,
      public_crop_label: 'Spinat (Matador)',
      public_crop_name: 'Spinat',
      kind: 'edit',
      status: 'rejected',
      proposed_by_label: 'Mara',
      reviewed_by_label: 'Mod',
      reviewed_at: '2026-12-14T11:00:00Z',
      review_note: 'Versehentlich abgelehnt',
      created_at: '2026-12-14T09:00:00Z',
      updated_at: '2026-12-14T11:00:00.123456Z',
      revision: 2,
      proposed_data: { notes: 'Gute Sorte' },
    };
    apiMocks.pendingChangeProposals.mockImplementation((params?: { status?: string }) => (
      params?.status === 'rejected'
        ? Promise.resolve({ data: { results: [rejectedItem] } })
        : Promise.resolve({ data: { results: [] } })
    ));
    apiMocks.reopenChangeProposal.mockResolvedValueOnce({ data: { ...rejectedItem, status: 'pending' } });

    try {
      renderPage();
      const rejectedTab = await screen.findByRole('button', { name: 'Abgelehnt' });
      await user.click(rejectedTab);

      await waitFor(() => expect(apiMocks.pendingChangeProposals).toHaveBeenCalledWith({ status: 'rejected' }));
      expect(await screen.findByText('Spinat (Matador)')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Wieder öffnen' }));
      await waitFor(() => expect(apiMocks.reopenChangeProposal).toHaveBeenCalledWith(42, 91, {
        expected_proposal_updated_at: '2026-12-14T11:00:00.123456Z',
        expected_proposal_revision: 2,
      }));
      expect(snackbars).toContainEqual(expect.objectContaining({
        message: 'Der Beitrag wurde wieder als offen in die Warteschlange verschoben.',
        severity: 'success',
      }));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    }
  });

  it('shows a localized conflict error and reloads when reopening fails with a state conflict (#2603)', async () => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const onSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);

    const rejectedItem = {
      id: 92,
      public_crop: 42,
      public_crop_label: 'Spinat (Conflict)',
      public_crop_name: 'Spinat',
      kind: 'edit',
      status: 'rejected',
      proposed_by_label: 'Mara',
      reviewed_by_label: 'Mod',
      reviewed_at: '2026-12-14T11:00:00Z',
      created_at: '2026-12-14T09:00:00Z',
      updated_at: '2026-12-14T11:00:00.123456Z',
      revision: 1,
      proposed_data: { notes: 'Konflikt' },
    };
    apiMocks.pendingChangeProposals.mockImplementation((params?: { status?: string }) => (
      params?.status === 'rejected'
        ? Promise.resolve({ data: { results: [rejectedItem] } })
        : Promise.resolve({ data: { results: [] } })
    ));
    apiMocks.reopenChangeProposal.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: 'proposal_reopen_conflict' } },
    });

    try {
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Abgelehnt' }));
      expect(await screen.findByText('Spinat (Conflict)')).toBeInTheDocument();
      const callsBefore = apiMocks.pendingChangeProposals.mock.calls.length;

      await user.click(screen.getByRole('button', { name: 'Wieder öffnen' }));
      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        message: 'Dieser Beitrag kann nicht wieder geöffnet werden, weil sich sein Status oder der zugehörige Eintrag inzwischen geändert hat.',
        severity: 'error',
      })));
      await waitFor(() => expect(apiMocks.pendingChangeProposals.mock.calls.length).toBeGreaterThan(callsBefore));
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    }
  });

  it.each([
    [
      'proposal_merge_conflict',
      'Die Vorschläge können nicht zusammengeführt werden, weil sich inzwischen ein Vorschlag geändert hat.',
      true,
    ],
    [
      'proposal_review_stale',
      'Der Beitrag oder der Bibliothekseintrag hat sich während der Prüfung geändert. Prüfe ihn erneut.',
      true,
    ],
    [
      'unexpected_error',
      'Die Vorschläge konnten nicht zusammengeführt werden.',
      false,
    ],
  ])('handles merge failure (%s) with localized message and conditional queue reload (#2760)', async (
    code,
    expectedMessage,
    shouldReload,
  ) => {
    const user = userEvent.setup();
    const snackbars: GlobalSnackbarDetail[] = [];
    const onSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);

    apiMocks.changeProposalReview.mockResolvedValueOnce({
      data: growthReview({
        merge_candidates: [{
          proposal_id: 12,
          public_crop_id: 42,
          public_crop_label: 'Tomate (Roma)',
          kind: 'edit',
          match_reason: 'same_contributor_duplicate',
          can_merge: true,
          created_at: '2026-07-27T09:00:00Z',
          updated_at: '2026-07-27T09:00:00Z',
          contributor: { id: 77, display_name: 'Mara' },
        }],
      }),
    });
    apiMocks.mergeChangeProposal.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: shouldReload ? 409 : 500, data: { code } },
    });

    try {
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      const mergeButton = await within(dialog).findByRole('button', { name: 'Zusammenführen' });
      const callsBefore = apiMocks.pendingChangeProposals.mock.calls.length;

      await user.click(mergeButton);
      await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
        message: expectedMessage,
        severity: 'error',
      })));
      if (shouldReload) {
        await waitFor(() => expect(apiMocks.pendingChangeProposals.mock.calls.length).toBeGreaterThan(callsBefore));
      } else {
        expect(apiMocks.pendingChangeProposals.mock.calls.length).toBe(callsBefore);
      }
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    }
  });

  describe('packages of prepared changes (#2931)', () => {
    const packagedChange = (id: number) => ({
      id,
      public_crop: 1000 + id,
      public_crop_label: `Salat ${id}`,
      kind: 'edit',
      summary: '',
      proposed_data: { notes: 'Neu' },
      status: 'pending',
      proposed_by_label: 'Ada',
      created_at: '2026-12-20T10:00:00Z',
      package: 5,
    });
    const changePackage = (count: number, overrides: Record<string, unknown> = {}) => ({
      id: 5,
      token_name: 'Library sync',
      token_prefix: 'abcd1234',
      status: 'open',
      prepared_by_label: 'Ada',
      is_mine: false,
      pending_count: count,
      confirmed_count: 0,
      proposals: Array.from({ length: count }, (_, index) => packagedChange(100 + index)),
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:00:00Z',
      ...overrides,
    });

    it('lists the queue without packaged changes and confirms a package of 55 in one step', async () => {
      apiMocks.changePackages.mockResolvedValue({ data: { results: [changePackage(55)] } });
      apiMocks.bulkChangeProposalReview.mockImplementation((ids: number[]) => Promise.resolve({
        data: {
          limit: 50,
          results: ids.map((id) => ({
            proposal: id, eligible: true, blocker: null, depends_on: null,
            review: {
              proposal: id, proposal_updated_at: '2026-12-20T10:00:00Z', kind: 'edit', status: 'approvable',
              base_status: 'recorded', base_version: 1, current_version: 2, bulk_eligible: true, groups: [],
              inherited: {}, inherits_from: null, identity_conflict: null, decisions: [],
            },
          })),
        },
      }));
      apiMocks.bulkApproveChangeProposals.mockImplementation((items: { proposal: number }[]) => Promise.resolve({
        data: {
          results: items.map((item) => ({ proposal: item.proposal, outcome: 'approved', reason: null, status: 'approved' })),
          approved: items.length, skipped: 0, failed: 0,
        },
      }));
      const user = userEvent.setup();
      renderPage();

      const row = await screen.findByRole('region', { name: 'Paket „Library sync“' });
      expect(apiMocks.pendingChangeProposals).toHaveBeenCalledWith({ without_packages: 1 });
      await user.click(within(row).getByRole('button', { name: 'Alle prüfen' }));
      const panel = await screen.findByRole('dialog', { name: 'Paket „Library sync“ prüfen' });
      await user.click(await within(panel).findByRole('button', { name: 'Alle bestätigen (55)' }));

      expect(await within(panel).findByText('Angenommen: 55 · Übersprungen: 0 · Fehlgeschlagen: 0')).toBeVisible();
      expect(apiMocks.bulkChangeProposalReview).toHaveBeenCalledTimes(2);
      expect(apiMocks.bulkApproveChangeProposals).toHaveBeenCalledTimes(2);
      // Only the last batch completes the package.
      expect(apiMocks.bulkApproveChangeProposals.mock.calls[0][0]).toHaveLength(50);
      expect(apiMocks.bulkApproveChangeProposals.mock.calls[0][1]).toBeUndefined();
      expect(apiMocks.bulkApproveChangeProposals.mock.calls[1][0]).toHaveLength(5);
      expect(apiMocks.bulkApproveChangeProposals.mock.calls[1][1]).toBe(5);
    });

    it('discards the preparer\'s package and says how many changes were withdrawn', async () => {
      const snackbars: GlobalSnackbarDetail[] = [];
      const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
      window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      apiMocks.changePackages
        .mockResolvedValueOnce({ data: { results: [changePackage(2, { is_mine: true })] } })
        .mockResolvedValue({ data: { results: [] } });
      apiMocks.discardChangePackage.mockResolvedValue({ data: { withdrawn: 2 } });
      const user = userEvent.setup();

      try {
        renderPage();
        const row = await screen.findByRole('region', { name: 'Paket „Library sync“' });
        await user.click(within(row).getByRole('button', { name: 'Verwerfen' }));
        const confirm = await screen.findByRole('dialog', { name: 'Vorbereitete Änderungen verwerfen?' });
        await user.click(within(confirm).getByRole('button', { name: 'Verwerfen' }));

        await waitFor(() => expect(apiMocks.discardChangePackage).toHaveBeenCalledWith(5));
        await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
          severity: 'success', message: '2 Änderungen verworfen.',
        })));
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Paket „Library sync“' })).not.toBeInTheDocument());
      } finally {
        window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
      }
    });
  });

  describe('staying in place after a decision (#2935)', () => {
    const request = (id: number, name: string) => ({
      id, user: id, user_label: name, motivation: 'Ich möchte helfen.', status: 'pending',
      created_at: '2026-07-27T08:00:00Z',
    });
    const requests = (...rows: ReturnType<typeof request>[]) => ({ data: { count: rows.length, results: rows } });
    const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
    const approveRequest = (name: string) => within(row(name)).getByRole('button', { name: 'Annehmen' });
    const recordSnackbars = () => {
      const snackbars: GlobalSnackbarDetail[] = [];
      const record = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
      window.addEventListener(GLOBAL_SNACKBAR_EVENT, record);
      return { snackbars, stop: () => window.removeEventListener(GLOBAL_SNACKBAR_EVENT, record) };
    };

    beforeEach(() => {
      apiMocks.moderatorRequestList.mockResolvedValue(requests(request(3, 'Jonas'), request(4, 'Kim')));
    });

    it('keeps the lists shown while refreshing and focuses the row that moved up, not an action', async () => {
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');
      apiMocks.moderatorRequestList.mockReturnValue(new Promise(() => undefined));

      await user.click(approveRequest('Jonas'));

      await waitFor(() => expect(screen.queryByText('Jonas')).not.toBeInTheDocument());
      // The other lists stay mounted while the refresh is still running.
      expect(screen.getByText('Tomate (Roma)')).toBeInTheDocument();
      await waitFor(() => expect(row('Kim')).toHaveFocus());
      expect(row('Kim')).toHaveAccessibleName('Kim');
    });

    it('does nothing to the next entry on a second Enter', async () => {
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');
      apiMocks.moderatorRequestList.mockReturnValue(new Promise(() => undefined));
      within(row('Jonas')).getByRole('button', { name: 'Ablehnen' }).focus();

      await user.keyboard('{Enter}');
      await waitFor(() => expect(row('Kim')).toHaveFocus());
      await user.keyboard('{Enter}');
      await user.keyboard(' ');

      expect(apiMocks.moderatorRequestReject).toHaveBeenCalledTimes(1);
      expect(apiMocks.moderatorRequestApprove).not.toHaveBeenCalled();
    });

    it('leaves the focus where the moderator moved it in the meantime', async () => {
      let finishApproval: () => void = () => undefined;
      apiMocks.moderatorRequestApprove.mockReturnValue(new Promise((resolve) => {
        finishApproval = () => resolve({ data: {} });
      }));
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');
      apiMocks.moderatorRequestList.mockReturnValue(new Promise(() => undefined));
      await user.click(approveRequest('Jonas'));
      const elsewhere = screen.getByRole('tab', { name: /Mitwirkende/ });
      elsewhere.focus();

      await act(async () => {
        finishApproval();
        // Longer than the hook waits for the lists to settle.
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

      expect(screen.queryByText('Jonas')).not.toBeInTheDocument();
      expect(elsewhere).toHaveFocus();
    });

    it('focuses the section heading once the list is empty', async () => {
      apiMocks.moderatorRequestList.mockResolvedValueOnce(requests(request(3, 'Jonas')))
        .mockResolvedValue(requests());
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');

      await user.click(approveRequest('Jonas'));

      await waitFor(() => expect(screen.getByRole('heading', { name: 'Moderator-Anfragen' })).toHaveFocus());
    });

    it('keeps the decided row away and offers a retry when the refresh fails', async () => {
      const { snackbars, stop } = recordSnackbars();
      const user = userEvent.setup();
      try {
        renderPage(tabPath('contributors'));
        await screen.findByText('Jonas');
        apiMocks.moderatorRequestList.mockRejectedValue(new Error('offline'));

        await user.click(approveRequest('Jonas'));

        await waitFor(() => expect(snackbars).toContainEqual(expect.objectContaining({
          severity: 'error', message: 'Die Moderationsdaten konnten nicht geladen werden.', actionLabel: expect.any(String),
        })));
        expect(screen.queryByText('Jonas')).not.toBeInTheDocument();
        expect(screen.getByText('Kim')).toBeInTheDocument();
        expect(screen.getByText('Tomate (Roma)')).toBeInTheDocument();
      } finally {
        stop();
      }
    });

    it('keeps the row and returns focus to it when the decision fails', async () => {
      apiMocks.moderatorRequestApprove.mockRejectedValue(new Error('offline'));
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');

      await user.click(approveRequest('Jonas'));

      // The row, or still the button the moderator used: never anything about another entry.
      await waitFor(() => expect(row('Jonas')).toContainElement(document.activeElement as HTMLElement));
      expect(screen.getByText('Kim')).toBeInTheDocument();
    });

    it('never lets an overtaken refresh bring a decided row back', async () => {
      const user = userEvent.setup();
      renderPage(tabPath('contributors'));
      await screen.findByText('Jonas');
      let resolveFirst: (value: unknown) => void = () => undefined;
      apiMocks.moderatorRequestList
        .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
        .mockResolvedValue(requests());

      await user.click(approveRequest('Jonas'));
      await waitFor(() => expect(approveRequest('Kim')).toBeEnabled());
      await user.click(approveRequest('Kim'));
      await screen.findByText('Keine offenen Moderator-Anfragen.');
      await act(async () => { resolveFirst(requests(request(4, 'Kim'))); });

      expect(screen.queryByText('Kim')).not.toBeInTheDocument();
    });

    it('keeps queue filters and the remaining selection after a decision', async () => {
      const proposal = (await apiMocks.pendingChangeProposals()).data.results[0];
      apiMocks.pendingChangeProposals.mockResolvedValue({
        data: {
          count: 3,
          results: [
            proposal,
            { ...proposal, id: 12, public_crop: 43, public_crop_label: 'Salat (Bijou)' },
            { ...proposal, id: 13, public_crop: 44, public_crop_label: 'Kohl', proposed_by_label: 'Kim' },
          ],
        },
      });
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Salat (Bijou)');
      await user.click(screen.getByRole('combobox', { name: 'Eingereicht von' }));
      await user.click(await screen.findByRole('option', { name: 'Mara' }));
      await user.click(screen.getByRole('checkbox', { name: '„Salat (Bijou)“ auswählen' }));
      apiMocks.pendingChangeProposals.mockReturnValue(new Promise(() => undefined));

      await user.click(within(row('Tomate (Roma)')).getByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await within(dialog).findByRole('region');
      await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.queryByText('Tomate (Roma)')).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Eingereicht von' })).toHaveTextContent('Mara');
      expect(screen.queryByText('Kohl')).not.toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: '„Salat (Bijou)“ auswählen' })).toBeChecked();
      await waitFor(() => expect(row('Salat (Bijou)')).toHaveFocus());
    });
  });

  describe('what a decision updates before the refresh answers (#2935)', () => {
    const approveFirst = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await within(dialog).findByRole('region');
      apiMocks.pendingChangeProposals.mockReturnValue(new Promise(() => undefined));
      await user.click(within(dialog).getByRole('button', { name: 'Annehmen' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    };

    it('takes the decided contribution off the tab count', async () => {
      const user = userEvent.setup();
      renderPage();
      expect(await screen.findByRole('tab', { name: 'Beiträge (1)' })).toBeInTheDocument();

      await approveFirst(user);

      expect(screen.getByRole('tab', { name: 'Beiträge' })).toBeInTheDocument();
    });

    it('keeps a decided contribution in the view of new replies', async () => {
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Neue Antworten (1)' }));
      await waitFor(() => expect(apiMocks.pendingChangeProposals).toHaveBeenCalledWith({ status: 'new_replies' }));

      await approveFirst(user);

      expect(screen.getByText('Tomate (Roma)')).toBeInTheDocument();
    });

    it('keeps a chosen filter value after its last row is decided', async () => {
      const proposal = (await apiMocks.pendingChangeProposals()).data.results[0];
      apiMocks.pendingChangeProposals.mockResolvedValue({
        data: {
          count: 2,
          results: [proposal, { ...proposal, id: 12, public_crop: 43, public_crop_label: 'Kohl', proposed_by_label: 'Kim' }],
        },
      });
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Kohl');
      await user.click(screen.getByRole('combobox', { name: 'Eingereicht von' }));
      await user.click(await screen.findByRole('option', { name: 'Kim' }));

      await approveFirst(user);

      expect(screen.queryByText('Kohl')).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Eingereicht von' })).toHaveTextContent('Kim');
    });
  });

  describe('tabs (#2935)', () => {
    const tab = (name: string | RegExp) => screen.getByRole('tab', { name });
    const tabNames = () => screen.getAllByRole('tab').map((element) => element.textContent);

    const Location = () => <output data-testid="location">{useLocation().search}</output>;
    const renderWithLocation = (entry: string) => render(
      <MemoryRouter initialEntries={[entry]}>
        <PublicLibraryModerationPage />
        <Location />
      </MemoryRouter>,
    );

    it('opens on the contributions tab and counts open work only', async () => {
      apiMocks.plantHealthList.mockResolvedValue({ data: { count: 4, results: [] } });

      renderPage();

      await waitFor(() => expect(tabNames()).toEqual([
        'Beiträge (1)', 'Kulturarten (1)', 'Krankheiten & Schädlinge (4)', 'Veröffentlicht & entfernt', 'Mitwirkende (1)',
      ]));
      expect(tab('Beiträge (1)')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tabpanel', { name: 'Beiträge (1)' })).toHaveTextContent('Tomate (Roma)');
      expect(screen.queryByRole('heading', { name: 'Moderator-Anfragen' })).not.toBeInTheDocument();
    });

    it('takes the tab from the URL and writes a switch there', async () => {
      const user = userEvent.setup();
      renderWithLocation('/app/public-library-moderation?tab=species');
      expect(await screen.findByRole('tab', { name: /Kulturarten/ })).toHaveAttribute('aria-selected', 'true');

      await user.click(tab(/Mitwirkende/));

      expect(screen.getByTestId('location')).toHaveTextContent('?tab=contributors');
      expect(screen.getByRole('heading', { name: 'Moderator-Anfragen' })).toBeInTheDocument();
    });

    it('shows the default tab for an unknown value', async () => {
      renderPage(tabPath('nonsense'));

      expect(await screen.findByRole('tab', { name: /Beiträge/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('keeps the filters of another tab while switching', async () => {
      const user = userEvent.setup();
      renderPage(tabPath('species'));
      const search = await screen.findByRole('textbox', { name: /Kulturart/ });
      await user.type(search, 'Spin');

      await user.click(tab(/Beiträge/));
      await user.click(tab(/Kulturarten/));

      expect(screen.getByRole('textbox', { name: /Kulturart/ })).toHaveValue('Spin');
    });

    it.each([
      ['?contributionId=11', /Beiträge/],
      ['?speciesId=4', /Kulturarten/],
    ])('opens the tab of the deep link %s', async (search, name) => {
      apiMocks.cropSpeciesGet.mockResolvedValue({ data: null });
      renderWithLocation(`/app/public-library-moderation${search}`);

      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\?tab=/));
      expect(screen.getByRole('tab', { name, hidden: true })).toHaveAttribute('aria-selected', 'true');
    });

    it('shows the contributors tab with the moderation team card for non-admin moderators (#3166)', async () => {
      authUser.is_staff = false;
      authUser.crop_library_contributor_trust_enabled = false;

      renderPage(tabPath('contributors'));

      expect(await screen.findByRole('tab', { name: /Mitwirkende/ })).toHaveAttribute('aria-selected', 'true');
      expect(await screen.findByTestId('moderation-team-card')).toBeInTheDocument();
      expect(screen.getByText('Moderationsteam')).toBeInTheDocument();
      expect(screen.getByText('Team Alpha')).toBeInTheDocument();
      expect(screen.queryByText('Moderator-Anfragen')).not.toBeInTheDocument();
      expect(apiMocks.moderatorOverview).not.toHaveBeenCalled();
      expect(apiMocks.moderatorTeam).toHaveBeenCalled();
    });
  });

  describe('how long a decision offers undo (#3475)', () => {
    const decisions = [
      { name: 'a species rejection', testId: 'species-reject-undo-snackbar' },
      { name: 'a contribution rejection', testId: 'contribution-reject-undo-snackbar' },
      { name: 'a contribution approval', testId: 'contribution-approve-undo-snackbar' },
    ] as const;
    const [speciesRejection, contributionRejection] = decisions;

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      apiMocks.approveChangeProposal.mockResolvedValue({
        data: {
          id: 11,
          status: 'approved',
          approval_undo: {
            token: 'approve-undo-token-11',
            expires_at: '2026-07-27T09:00:17Z',
            window_seconds: 12,
          },
        },
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const setupUser = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    const decide = async (
      user: ReturnType<typeof setupUser>,
      { testId }: (typeof decisions)[number],
    ): Promise<HTMLElement> => {
      if (testId === 'species-reject-undo-snackbar') {
        renderPage(tabPath('species'));
        const row = await screen.findByRole('row', { name: 'Baumspinat' });
        await user.click(within(row).getByRole('button', { name: 'Ablehnen' }));
      } else {
        renderPage();
        await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
        const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
        const action = testId === 'contribution-approve-undo-snackbar' ? 'Annehmen' : 'Ablehnen';
        await user.click(within(dialog).getByRole('button', { name: action }));
      }
      return screen.findByTestId(testId);
    };
    const undoButtonIn = (snackbar: HTMLElement) => within(snackbar).getByRole('button', { name: /Rückgängig/ });

    it.each(decisions)('offers undo of $name for 12 seconds', async (decision) => {
      await decide(setupUser(), decision);

      await advance(10_500);
      expect(screen.getByTestId(decision.testId)).toBeInTheDocument();
      await advance(1_500);
      expect(screen.queryByTestId(decision.testId)).not.toBeInTheDocument();
    });

    it('closes the message under the pointer', async () => {
      const user = setupUser();
      await user.hover(await decide(user, speciesRejection));

      await advance(12_000);

      expect(screen.queryByTestId(speciesRejection.testId)).not.toBeInTheDocument();
    });

    it('closes a focused message and keeps focus in the list', async () => {
      const snackbar = await decide(setupUser(), speciesRejection);
      await advance(500);
      act(() => { undoButtonIn(snackbar).focus(); });

      // In steps, so React renders the removal before focus is moved.
      for (let step = 0; step < 125; step += 1) await advance(100);

      expect(screen.queryByTestId(speciesRejection.testId)).not.toBeInTheDocument();
      expect(document.activeElement?.closest('[data-decision-list="species"]')).not.toBeNull();
    });

    it.each([
      ['the tab is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
      ['the window gets focus again', () => window.dispatchEvent(new Event('focus'))],
    ])('no longer offers undo when %s after the 12 seconds', async (_case, comeBack) => {
      await decide(setupUser(), contributionRejection);
      act(() => { window.dispatchEvent(new Event('blur')); });
      // Moves the clock without running timers, as a throttled background tab does.
      vi.setSystemTime(Date.now() + 30_000);

      act(() => { comeBack(); });

      expect(screen.queryByTestId(contributionRejection.testId)).not.toBeInTheDocument();
    });

    it('does not extend the offer when a failed undo is retried', async () => {
      const user = setupUser();
      apiMocks.undoRejectChangeProposal.mockRejectedValue(new Error('Network error'));
      await decide(user, contributionRejection);
      await advance(5_000);

      await user.click(undoButtonIn(screen.getByTestId(contributionRejection.testId)));
      await waitFor(() => expect(undoButtonIn(screen.getByTestId(contributionRejection.testId))).toBeEnabled());
      await user.click(undoButtonIn(screen.getByTestId(contributionRejection.testId)));
      expect(apiMocks.undoRejectChangeProposal).toHaveBeenCalledTimes(2);
      // The pointer stays where the retry was clicked.
      await user.hover(screen.getByTestId(contributionRejection.testId));

      await advance(5_500);
      expect(screen.getByTestId(contributionRejection.testId)).toBeInTheDocument();
      await advance(1_500);
      expect(screen.queryByTestId(contributionRejection.testId)).not.toBeInTheDocument();
    });

    it('closes on time while an undo chosen just before is still running', async () => {
      const user = setupUser();
      let answer: (value: unknown) => void = () => undefined;
      apiMocks.undoRejectChangeProposal.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      const succeeded = vi.fn();
      window.addEventListener(GLOBAL_SNACKBAR_EVENT, succeeded);
      try {
        await decide(user, contributionRejection);
        await advance(10_500);
        await user.click(undoButtonIn(screen.getByTestId(contributionRejection.testId)));
        await advance(1_500);
        expect(screen.queryByTestId(contributionRejection.testId)).not.toBeInTheDocument();
        expect(succeeded).not.toHaveBeenCalled();

        await act(async () => { answer({ data: { id: 11, status: 'pending' } }); });

        await waitFor(() => expect(succeeded).toHaveBeenCalled());
      } finally {
        window.removeEventListener(GLOBAL_SNACKBAR_EVENT, succeeded);
      }
    });

    it('closes each of several messages at its own time', async () => {
      const user = setupUser();
      await decide(user, contributionRejection);
      await advance(5_000);
      apiMocks.rejectChangeProposal.mockResolvedValue({
        data: {
          id: 11,
          status: 'rejected',
          rejection_undo: { token: 'undo-token-later', expires_at: '2026-07-27T09:00:22Z', window_seconds: 12 },
        },
      });
      await user.click(await screen.findByRole('button', { name: 'Prüfen' }));
      const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await user.click(within(dialog).getByRole('button', { name: 'Ablehnen' }));
      await waitFor(() => expect(screen.getAllByTestId(contributionRejection.testId)).toHaveLength(2));

      await advance(5_500);
      expect(screen.getAllByTestId(contributionRejection.testId)).toHaveLength(2);
      await advance(1_500);
      expect(screen.getAllByTestId(contributionRejection.testId)).toHaveLength(1);
      await advance(5_000);
      expect(screen.queryByTestId(contributionRejection.testId)).not.toBeInTheDocument();
    });
  });
});

describe('PublicLibraryModerationPage sorting (#3223)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    authUser.is_public_library_moderator = true;
    authUser.is_staff = true;
    authUser.crop_library_contributor_trust_enabled = false;
    apiMocks.moderatorOverview.mockResolvedValue({ data: { moderators: [], invitations: [] } });
    apiMocks.moderatorTeam.mockResolvedValue({ data: { members: [] } });
    apiMocks.moderatorRoleEvents.mockResolvedValue({ data: { results: [], next: null } });
    apiMocks.plantHealthList.mockResolvedValue({ data: { count: 0, results: [] } });
    apiMocks.cropSpeciesList.mockResolvedValue({ data: { count: 0, results: [] } });
    apiMocks.moderatorRequestList.mockResolvedValue({ data: { count: 0, results: [] } });
    apiMocks.publicCropList.mockResolvedValue({ data: { results: [] } });
    apiMocks.speciesChanges.mockResolvedValue({ data: { count: 0, results: [] } });
    apiMocks.changePackages.mockResolvedValue({ data: { results: [] } });
    apiMocks.pendingChangeProposals.mockResolvedValue({ data: { count: 0, results: [] } });
    apiMocks.moderationSuggestionEvaluation.mockResolvedValue({
      data: { window_days: 90, matched: 0, changed: 0, opposite: 0, unclear: 0, total: 0 },
    });
  });

  const rowNames = (tableName: string): (string | null)[] => (
    within(screen.getByRole('table', { name: tableName })).getAllByRole('row').slice(1)
      .map((row) => row.getAttribute('aria-label'))
  );
  const sortBy = async (user: ReturnType<typeof userEvent.setup>, table: string, column: string): Promise<void> => {
    await user.click(within(screen.getByRole('table', { name: table })).getByRole('button', { name: column }));
  };

  it('lists and sorts more than 100 rejected contributions, each once', async () => {
    const user = userEvent.setup();
    const results = Array.from({ length: 120 }, (_, index) => ({
      id: index + 1,
      public_crop: index + 1,
      public_crop_label: `Kultur ${120 - index}`,
      kind: 'edit',
      status: 'rejected',
      proposed_by_label: 'Mara',
      reviewed_at: '2026-12-14T11:00:00Z',
      proposed_data: {},
    }));
    apiMocks.pendingChangeProposals.mockImplementation((params?: { status?: string }) => Promise.resolve({
      // Pages that shifted while loading repeat a row.
      data: { count: 120, results: params?.status === 'rejected' ? [...results, results[99]] : [] },
    }));
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Abgelehnt' }));
    expect(await screen.findByText('Kultur 1')).toBeInTheDocument();
    await sortBy(user, 'Beiträge zur Kulturbibliothek', 'Eintrag');

    const names = rowNames('Beiträge zur Kulturbibliothek');
    expect(names).toHaveLength(120);
    expect(names.slice(0, 3)).toEqual(['Kultur 1', 'Kultur 2', 'Kultur 3']);
  }, 30000);

  it('sorts species proposals and lists the bulk approval in the visible order', async () => {
    const user = userEvent.setup();
    const species = (id: number, name: string, by: string) => ({
      id,
      name,
      status: 'proposed',
      proposed_by_label: by,
      translations: SUPPORTED_LANGUAGES.map(({ code }) => ({ language_code: code, common_name: name })),
    });
    apiMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => Promise.resolve({
      data: {
        results: params?.status === 'proposed' ? [species(1, 'Amarant', 'Zoe'), species(2, 'Borretsch', 'Ada')] : [],
      },
    }));
    renderPage(tabPath('species'));

    await screen.findByRole('table', { name: 'Kulturart-Vorschläge' });
    expect(rowNames('Kulturart-Vorschläge')).toEqual(['Amarant', 'Borretsch']);
    await sortBy(user, 'Kulturart-Vorschläge', 'Vorgeschlagen von');
    expect(rowNames('Kulturart-Vorschläge')).toEqual(['Borretsch', 'Amarant']);
    expect(apiMocks.cropSpeciesList).toHaveBeenCalledWith({ status: 'proposed', include_proposed: true });

    await user.click(screen.getByRole('checkbox', { name: /Alle vollständigen/ }));
    await user.click(screen.getByRole('button', { name: '2 ausgewählte annehmen' }));
    const listed = within(await screen.findByRole('dialog')).getAllByRole('listitem').map((item) => item.textContent);
    expect(listed).toEqual(['Borretsch', 'Amarant']);
  });

  it('sorts removed crops by name, reason and date', async () => {
    const user = userEvent.setup();
    const crop = (id: number, name: string, reason: string, updatedAt: string) => ({
      id, name, variety: '', status: 'removed', removal_reason: reason, updated_at: updatedAt,
    });
    apiMocks.publicCropList.mockResolvedValue({
      data: {
        results: [
          crop(1, 'Zwiebel', '', '2026-01-01T00:00:00Z'),
          crop(2, 'Apfel', 'spam', '2026-03-01T00:00:00Z'),
          crop(3, 'Mais', 'duplicate', '2026-02-01T00:00:00Z'),
        ],
      },
    });
    renderPage(tabPath('published'));

    await screen.findByRole('table', { name: 'Entfernte Kulturen' });
    expect(rowNames('Entfernte Kulturen')).toEqual(['Apfel', 'Mais', 'Zwiebel']);
    await sortBy(user, 'Entfernte Kulturen', 'Datum');
    expect(rowNames('Entfernte Kulturen')).toEqual(['Zwiebel', 'Mais', 'Apfel']);
    // A row without a reason stays last in both directions.
    for (let click = 0; click < 2; click += 1) {
      await sortBy(user, 'Entfernte Kulturen', 'Grund');
      expect(rowNames('Entfernte Kulturen').at(-1)).toBe('Zwiebel');
    }
  });

  it('sorts moderator requests by user and date', async () => {
    const user = userEvent.setup();
    const request = (id: number, label: string, createdAt: string) => ({
      id, user: id, user_label: label, motivation: 'Hilfe', status: 'pending', created_at: createdAt,
    });
    apiMocks.moderatorRequestList.mockResolvedValue({
      data: {
        results: [request(1, 'Cem', '2026-03-01T00:00:00Z'), request(2, 'Ada', '2026-02-01T00:00:00Z')],
      },
    });
    renderPage(tabPath('contributors'));

    await screen.findByRole('table', { name: 'Moderator-Anfragen' });
    expect(rowNames('Moderator-Anfragen')).toEqual(['Cem', 'Ada']);
    await sortBy(user, 'Moderator-Anfragen', 'Nutzer');
    expect(rowNames('Moderator-Anfragen')).toEqual(['Ada', 'Cem']);
    await sortBy(user, 'Moderator-Anfragen', 'Datum');
    expect(rowNames('Moderator-Anfragen')).toEqual(['Ada', 'Cem']);
  });

  it('orders removed crops with the same reason or date by their shown name in both directions (#3359)', async () => {
    const user = userEvent.setup();
    // Server delivers rows ordered by their stored name (in different languages),
    // while the UI displays their localized `display_name`.
    const removed = [
      {
        id: 1, name: 'Carrot', display_name: 'Karotte', variety: '', status: 'removed',
        removal_reason: 'spam', updated_at: '2026-02-01T00:00:00Z',
      },
      {
        id: 2, name: 'Lettuce', display_name: 'Salat', variety: 'Saladin', status: 'removed',
        removal_reason: 'duplicate', updated_at: '2026-03-01T00:00:00Z',
      },
      {
        id: 3, name: 'Salat', display_name: 'Salat', variety: 'Grazer Krauthäuptel', status: 'removed',
        removal_reason: 'duplicate', updated_at: '2026-03-01T00:00:00Z',
      },
      {
        id: 4, name: 'Sla', display_name: 'Salat', variety: 'Lollo Rosso', status: 'removed',
        removal_reason: 'duplicate', updated_at: '2026-03-01T00:00:00Z',
      },
    ];
    apiMocks.publicCropList.mockResolvedValue({ data: { results: removed } });
    renderPage(tabPath('published'));

    await screen.findByRole('table', { name: 'Entfernte Kulturen' });
    const alphaSalads = ['Salat · Grazer Krauthäuptel', 'Salat · Lollo Rosso', 'Salat · Saladin'];
    expect(rowNames('Entfernte Kulturen')).toEqual(['Karotte', ...alphaSalads]);

    // First click on Grund: Doppelter Eintrag before Spam, salads alphabetically inside.
    await sortBy(user, 'Entfernte Kulturen', 'Grund');
    expect(rowNames('Entfernte Kulturen')).toEqual([...alphaSalads, 'Karotte']);

    // Second click on Grund: Spam before Doppelter Eintrag, salads still alphabetically inside.
    await sortBy(user, 'Entfernte Kulturen', 'Grund');
    expect(rowNames('Entfernte Kulturen')).toEqual(['Karotte', ...alphaSalads]);

    // Same date: salads stay alphabetically ordered in both directions.
    await sortBy(user, 'Entfernte Kulturen', 'Datum');
    expect(rowNames('Entfernte Kulturen')).toEqual(['Karotte', ...alphaSalads]);
    await sortBy(user, 'Entfernte Kulturen', 'Datum');
    expect(rowNames('Entfernte Kulturen')).toEqual([...alphaSalads, 'Karotte']);
  });

  it('shows the count of new replies on its view switch and updates it after marking replies done (#3359)', async () => {
    const user = userEvent.setup();
    const makeReplyProposal = (id: number, status: 'pending' | 'approved') => ({
      id,
      public_crop: 100 + id,
      public_crop_label: `Kultur ${id}`,
      kind: 'edit',
      status,
      proposed_by_label: 'Mara',
      created_at: '2026-12-01T08:00:00Z',
      updated_at: '2026-12-10T08:00:00Z',
      reply_waiting_since: `2026-12-1${id}T08:00:00Z`,
      message_state: 'reply_received',
      proposed_data: {},
    });
    let replies = [
      makeReplyProposal(1, 'pending'),
      makeReplyProposal(2, 'approved'),
      makeReplyProposal(3, 'approved'),
      makeReplyProposal(4, 'approved'),
      makeReplyProposal(5, 'approved'),
    ];
    apiMocks.pendingChangeProposals.mockImplementation((params?: { status?: string; page_size?: number }) => {
      if (params?.status === 'new_replies') {
        const decidedCount = replies.filter((item) => item.status !== 'pending').length;
        return Promise.resolve({
          data: {
            count: replies.length,
            decided_count: decidedCount,
            results: params.page_size === 1 ? replies.slice(0, 1) : replies,
          },
        });
      }
      return Promise.resolve({
        data: { count: 79, results: [replies[0]].filter(Boolean) },
      });
    });
    apiMocks.moderatorContributionMessages.mockImplementation((contributionId: number) => Promise.resolve({
      data: {
        contribution: contributionId,
        status: 'approved',
        entries: [{
          id: 900 + contributionId,
          kind: 'message',
          author_role: 'contributor',
          author_label: 'Mara',
          is_self: false,
          status: null,
          body: 'Nachgereichte Quelle.',
          created_at: '2026-12-15T08:00:00Z',
          handled: false,
        }],
        state: 'reply_received',
        max_length: 2000,
        can_send: true,
        has_unhandled_reply: true,
      },
    }));
    apiMocks.markContributionRepliesDone.mockImplementation((contributionId: number) => {
      replies = replies.filter((item) => item.id !== contributionId);
      return Promise.resolve({
        data: {
          contribution: contributionId,
          status: 'approved',
          entries: [],
          state: 'reply_handled',
          max_length: 2000,
          can_send: true,
          has_unhandled_reply: false,
        },
      });
    });
    apiMocks.contributionInternalNotes.mockResolvedValue({
      data: { contribution: 2, status: 'approved', can_write: true, max_length: 2000, notes: [] },
    });

    renderPage();

    // Tab counts 79 open + 4 decided with new replies = 83; button shows all 5 new replies.
    expect(await screen.findByRole('tab', { name: 'Beiträge (83)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Offen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abgelehnt' })).toBeInTheDocument();
    const newRepliesButton = screen.getByRole('button', { name: 'Neue Antworten (5)' });

    await user.click(newRepliesButton);
    await waitFor(() => expect(rowNames('Beiträge zur Kulturbibliothek')).toHaveLength(5));

    // Mark one decided contribution's reply as done -> both button and list show 4, tab shows 82.
    const row2 = screen.getByRole('row', { name: 'Kultur 2' });
    await user.click(within(row2).getByRole('button', { name: 'Details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await user.click(await within(dialog).findByRole('button', { name: 'Als erledigt markieren' }));
    await waitFor(() => expect(apiMocks.markContributionRepliesDone).toHaveBeenCalledWith(2));
    await user.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Neue Antworten (4)' })).toBeInTheDocument());
    expect(rowNames('Beiträge zur Kulturbibliothek')).toHaveLength(4);
    expect(screen.getByRole('tab', { name: 'Beiträge (82)' })).toBeInTheDocument();

    // Once no new replies remain, the button drops the number.
    replies = [];
    await user.click(screen.getByRole('button', { name: 'Offen' }));
    await user.click(screen.getByRole('button', { name: 'Neue Antworten (4)' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Neue Antworten' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Neue Antworten \(/ })).not.toBeInTheDocument();
  });
});
