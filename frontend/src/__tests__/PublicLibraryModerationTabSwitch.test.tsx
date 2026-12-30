import { memo } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n/config';

const renderCounts = vi.hoisted(() => ({
  changeProposalQueue: 0,
  cropSpeciesChanges: 0,
  plantHealth: 0,
  liveContributions: 0,
  moderatorsCard: 0,
  moderationTeamCard: 0,
  contributionPolicy: 0,
}));

const authUser = vi.hoisted(() => ({
  is_public_library_moderator: true,
  is_staff: true,
  is_superuser: false,
  crop_library_contributor_trust_enabled: true,
}));

const apiMocks = vi.hoisted(() => ({
  moderatorOverview: vi.fn(),
  moderatorTeam: vi.fn(),
  moderatorRoleEvents: vi.fn(),
  cropSpeciesList: vi.fn(),
  cropSpeciesReject: vi.fn(),
  moderatorRequestList: vi.fn(),
  publicCropList: vi.fn(),
  pendingChangeProposals: vi.fn(),
  changePackages: vi.fn(),
  moderationSuggestionEvaluation: vi.fn(),
  liveContributions: vi.fn(),
  contributionStats: vi.fn(),
  contributionPolicy: vi.fn(),
  contributorTrustList: vi.fn(),
  speciesChanges: vi.fn(),
  plantHealthList: vi.fn(),
}));

const REACT_MEMO_TYPE = vi.hoisted(() => Symbol.for('react.memo'));
const realMemoFlags = vi.hoisted(() => ({
  changeProposalQueue: false,
  cropSpeciesChanges: false,
  plantHealth: false,
  liveContributions: false,
  moderatorsCard: false,
  moderationTeamCard: false,
  contributionPolicy: false,
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: authUser }),
}));

vi.mock('../crop-library/components/ChangeProposalQueue', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/ChangeProposalQueue')>(
    '../crop-library/components/ChangeProposalQueue',
  );
  realMemoFlags.changeProposalQueue = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingChangeProposalQueue(props: Parameters<typeof Real>[0]) {
      renderCounts.changeProposalQueue += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/components/CropSpeciesChangesPanel', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/CropSpeciesChangesPanel')>(
    '../crop-library/components/CropSpeciesChangesPanel',
  );
  realMemoFlags.cropSpeciesChanges = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingCropSpeciesChangesPanel(props: Parameters<typeof Real>[0]) {
      renderCounts.cropSpeciesChanges += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/plant-health/PlantHealthCataloguePanel', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/plant-health/PlantHealthCataloguePanel')>(
    '../crop-library/plant-health/PlantHealthCataloguePanel',
  );
  realMemoFlags.plantHealth = (actual.PlantHealthCataloguePanel as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.PlantHealthCataloguePanel;
  return {
    ...actual,
    PlantHealthCataloguePanel: memo(function CountingPlantHealthCataloguePanel(props: Parameters<typeof Real>[0]) {
      renderCounts.plantHealth += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/components/LiveContributionsPanel', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/LiveContributionsPanel')>(
    '../crop-library/components/LiveContributionsPanel',
  );
  realMemoFlags.liveContributions = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingLiveContributionsPanel(props: Parameters<typeof Real>[0]) {
      renderCounts.liveContributions += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/components/ModeratorsCard', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/ModeratorsCard')>(
    '../crop-library/components/ModeratorsCard',
  );
  realMemoFlags.moderatorsCard = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingModeratorsCard(props: Parameters<typeof Real>[0]) {
      renderCounts.moderatorsCard += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/components/ModerationTeamCard', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/ModerationTeamCard')>(
    '../crop-library/components/ModerationTeamCard',
  );
  realMemoFlags.moderationTeamCard = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingModerationTeamCard(props: Parameters<typeof Real>[0]) {
      renderCounts.moderationTeamCard += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../crop-library/components/ContributionPolicyPanel', async () => {
  const actual = await vi.importActual<typeof import('../crop-library/components/ContributionPolicyPanel')>(
    '../crop-library/components/ContributionPolicyPanel',
  );
  realMemoFlags.contributionPolicy = (actual.default as unknown as { $$typeof?: symbol }).$$typeof === REACT_MEMO_TYPE;
  const Real = actual.default;
  return {
    ...actual,
    default: memo(function CountingContributionPolicyPanel(props: Parameters<typeof Real>[0]) {
      renderCounts.contributionPolicy += 1;
      return <Real {...props} />;
    }),
  };
});

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    publicLibraryModeratorAPI: {
      ...actual.publicLibraryModeratorAPI,
      overview: apiMocks.moderatorOverview,
      team: apiMocks.moderatorTeam,
      roleEvents: apiMocks.moderatorRoleEvents,
    },
    cropSpeciesAPI: {
      ...actual.cropSpeciesAPI,
      list: apiMocks.cropSpeciesList,
      listAll: async (params?: unknown) => (await apiMocks.cropSpeciesList(params)).data,
      reject: apiMocks.cropSpeciesReject,
    },
    publicLibraryModeratorRequestAPI: {
      ...actual.publicLibraryModeratorRequestAPI,
      list: apiMocks.moderatorRequestList,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: async () => ({ data: { count: 0, results: [] } }),
      listAll: apiMocks.publicCropList,
      pendingChangeProposals: apiMocks.pendingChangeProposals,
      allPendingChangeProposals: async (params?: unknown) => (await apiMocks.pendingChangeProposals(params)).data,
      changePackages: apiMocks.changePackages,
      moderationSuggestionEvaluation: apiMocks.moderationSuggestionEvaluation,
      liveContributions: apiMocks.liveContributions,
      contributionStats: apiMocks.contributionStats,
      contributionPolicy: apiMocks.contributionPolicy,
      contributorTrustList: apiMocks.contributorTrustList,
      speciesChanges: apiMocks.speciesChanges,
    },
  };
});

vi.mock('../crop-library/plant-health/api', () => ({
  plantHealthAPI: {
    list: apiMocks.plantHealthList,
  },
}));

import PublicLibraryModerationPage from '../crop-library/pages/PublicLibraryModerationPage';

const renderPage = () => render(
  <MemoryRouter initialEntries={['/app/public-library-moderation?tab=contributions']}>
    <PublicLibraryModerationPage />
  </MemoryRouter>,
);

describe('PublicLibraryModerationPage tab switch performance (#2954)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('de');
    authUser.is_public_library_moderator = true;
    authUser.is_staff = true;
    authUser.is_superuser = false;
    authUser.crop_library_contributor_trust_enabled = true;
    Object.keys(renderCounts).forEach((key) => {
      renderCounts[key as keyof typeof renderCounts] = 0;
    });

    apiMocks.moderatorOverview.mockResolvedValue({ data: { moderators: [], invitations: [] } });
    apiMocks.moderatorTeam.mockResolvedValue({ data: { members: [] } });
    apiMocks.moderatorRoleEvents.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.cropSpeciesList.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', status: 'proposed', translations: [] },
          { id: 2, name: 'Paprika', status: 'proposed', translations: [] },
        ],
      },
    });
    apiMocks.cropSpeciesReject.mockResolvedValue({ data: { id: 1, status: 'rejected' } });
    apiMocks.moderatorRequestList.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [{ id: 1, user_label: 'Anna', motivation: 'Hilfe', created_at: '2026-12-01T00:00:00Z' }] },
    });
    apiMocks.publicCropList.mockResolvedValue({ results: [] });
    apiMocks.pendingChangeProposals.mockResolvedValue({
      data: {
        count: 3,
        decided_count: 0,
        results: [],
      },
    });
    apiMocks.changePackages.mockResolvedValue({ data: { results: [] } });
    apiMocks.moderationSuggestionEvaluation.mockResolvedValue({ data: { total: 0, agreed: 0, disagreed: 0, partially_agreed: 0 } });
    apiMocks.liveContributions.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.contributionStats.mockResolvedValue({
      data: { queued: 3, live: 0, partial_submissions: 0, accepted: 0, partially_accepted: 0, rejected: 0, reverted: 0, conflict: 0, unseen_live: 0 },
    });
    apiMocks.contributionPolicy.mockResolvedValue({
      data: { direct_publication_enabled: true, changed_at: null, reason: '', history: [] },
    });
    apiMocks.contributorTrustList.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.speciesChanges.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    apiMocks.plantHealthList.mockResolvedValue({ data: { count: 4, next: null, previous: null, results: [] } });
  });

  it('memoizes every panel component and skips re-rendering panels on tab switches', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('tab', { name: /Beiträge \(3\)/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Kulturarten \(2\)/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Krankheiten & Schädlinge \(4\)/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Mitwirkende \(1\)/ })).toBeInTheDocument();

    await waitFor(() => expect(renderCounts.liveContributions).toBeGreaterThan(0));

    expect(realMemoFlags.changeProposalQueue).toBe(true);
    expect(realMemoFlags.cropSpeciesChanges).toBe(true);
    expect(realMemoFlags.plantHealth).toBe(true);
    expect(realMemoFlags.liveContributions).toBe(true);
    expect(realMemoFlags.moderatorsCard).toBe(true);
    expect(realMemoFlags.moderationTeamCard).toBe(true);
    expect(realMemoFlags.contributionPolicy).toBe(true);

    const baseline = { ...renderCounts };

    // Keep typing in species alias search and ensure it survives switching away and back.
    await user.click(screen.getByRole('tab', { name: /Kulturarten/ }));
    const searchInput = screen.getByRole('textbox', { name: /Kulturart suchen/i });
    await user.type(searchInput, 'Solanum');

    await user.click(screen.getByRole('tab', { name: /Krankheiten & Schädlinge/ }));
    await user.click(screen.getByRole('tab', { name: /Veröffentlicht & entfernt/ }));
    await user.click(screen.getByRole('tab', { name: /Mitwirkende/ }));
    await user.click(screen.getByRole('tab', { name: /Beiträge/ }));
    await user.click(screen.getByRole('tab', { name: /Kulturarten/ }));

    expect(searchInput).toHaveValue('Solanum');
    expect(renderCounts).toEqual(baseline);
  });

  it('skips re-rendering ModerationTeamCard on tab switches for non-admin moderators', async () => {
    authUser.is_staff = false;
    authUser.is_superuser = false;
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('tab', { name: /Beiträge \(3\)/ })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(renderCounts.moderationTeamCard).toBeGreaterThan(0));

    const baseline = { ...renderCounts };

    await user.click(screen.getByRole('tab', { name: /Mitwirkende/ }));
    await user.click(screen.getByRole('tab', { name: /Kulturarten/ }));
    await user.click(screen.getByRole('tab', { name: /Beiträge/ }));

    expect(renderCounts).toEqual(baseline);
  });

  it('updates tab count and keeps focus on the next row after rejecting a species proposal', async () => {
    apiMocks.cropSpeciesReject.mockImplementation(async () => {
      apiMocks.cropSpeciesList.mockResolvedValue({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [{ id: 2, name: 'Paprika', status: 'proposed', translations: [] }],
        },
      });
      return { data: { id: 1, status: 'rejected' } };
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: /Kulturarten \(2\)/ }));
    const rejectButtons = screen.getAllByRole('button', { name: 'Ablehnen' });
    await user.click(rejectButtons[0]);

    await waitFor(() => expect(apiMocks.cropSpeciesReject).toHaveBeenCalledWith(1));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Kulturarten \(1\)/ })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('row', { name: 'Paprika' })).toHaveFocus());
  });
});
