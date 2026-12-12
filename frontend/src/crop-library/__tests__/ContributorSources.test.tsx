import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LiveContribution, PublicCropChangeProposal } from '../../api/types';
import { publicCropAPI } from '../../api/api';
import { AuthContext, type AuthContextValue } from '../../auth/authContextShared';
import { ContributorSourceSection } from '../../crops/ContributorSourceSection';
import ChangeProposalQueue from '../components/ChangeProposalQueue';
import LiveContributionsPanel from '../components/LiveContributionsPanel';
import {
  buildContributorProposedProvenance,
  contributedGroupsForCrop,
  contributedGroupsForFields,
  createEmptyContributorSourcesState,
  summarizeProposedProvenance,
  validateContributorSourcesState,
  type ContributorSourcesState,
} from '../contributorSources';

vi.mock('../../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/api')>();
  return {
    ...actual,
    publicCropAPI: {
      ...actual.publicCropAPI,
      liveContributions: vi.fn(),
      markLiveContributionsSeen: vi.fn(),
    },
  };
});

function makeAuthValue(publicDisplayName: string | null): AuthContextValue {
  return {
    user: {
      id: 7,
      username: 'grower',
      email: 'grower@example.org',
      is_staff: false,
      public_display_name: publicDisplayName ?? '',
    } as unknown as AuthContextValue['user'],
    isLoading: false,
    isAuthUnavailable: false,
    retryAuthCheck: vi.fn().mockResolvedValue(undefined),
    isSessionUnchecked: false,
    activeProjectId: 1,
    login: vi.fn(),
    startGuestDemo: vi.fn(),
    endGuestDemo: vi.fn(),
    logout: vi.fn(),
    register: vi.fn(),
    acceptConsent: vi.fn(),
    activate: vi.fn(),
    resendActivation: vi.fn(),
    requestPasswordReset: vi.fn(),
    confirmPasswordReset: vi.fn(),
    requestAccountDeletion: vi.fn(),
    restoreAccount: vi.fn(),
    switchActiveProject: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(null),
  };
}

describe('contributorSources helpers (#2579)', () => {
  it('applies one optional source to all contributed groups and supports per-group overrides', () => {
    const groups = contributedGroupsForFields([
      'growth_duration_days',
      'germination_temperature_optimal_min_c',
      'germination_temperature_optimal_max_c',
      'notes',
    ]);
    expect(groups.map((g) => g.key)).toEqual([
      'growth_duration_days',
      'germination_temperature_optimal',
      'notes',
    ]);

    const emptyState = createEmptyContributorSourcesState();
    expect(buildContributorProposedProvenance(emptyState, groups)).toBeUndefined();

    const populated: ContributorSourcesState = {
      defaultSource: {
        kind: 'community',
        title: 'Eigene Anbauerfahrung 2026',
        url: '',
        note: 'gemessen 2026, drei Sätze, Direktsaat',
        scope: 'Niederösterreich, Freiland',
      },
      groupOverrides: {
        germination_temperature_optimal: {
          kind: 'seed_supplier',
          title: 'Saatgutkatalog 2026',
          url: 'https://example.org/catalogue',
          note: '',
          scope: 'Mitteleuropa',
        },
      },
    };
    const payload = buildContributorProposedProvenance(populated, groups);
    expect(payload).toEqual({
      growth_duration_days: {
        sources: [{
          kind: 'community',
          title: 'Eigene Anbauerfahrung 2026',
          url: '',
          note: 'gemessen 2026, drei Sätze, Direktsaat',
        }],
        scope: 'Niederösterreich, Freiland',
      },
      germination_temperature_optimal: {
        sources: [{
          kind: 'seed_supplier',
          title: 'Saatgutkatalog 2026',
          url: 'https://example.org/catalogue',
          note: '',
        }],
        scope: 'Mitteleuropa',
      },
      notes: {
        sources: [{
          kind: 'community',
          title: 'Eigene Anbauerfahrung 2026',
          url: '',
          note: 'gemessen 2026, drei Sätze, Direktsaat',
        }],
        scope: 'Niederösterreich, Freiland',
      },
    });

    const summaries = summarizeProposedProvenance(payload);
    expect(summaries).toHaveLength(2);
    expect(summaries[0].groups).toEqual(['growth_duration_days', 'notes']);
    expect(summaries[1].groups).toEqual(['germination_temperature_optimal']);
  });

  it('validates title when URL or note is entered and rejects non-http(s) URLs', () => {
    const t = ((key: string) => key) as unknown as Parameters<typeof validateContributorSourcesState>[2];
    const groups = contributedGroupsForFields(['growth_duration_days']);

    expect(validateContributorSourcesState(createEmptyContributorSourcesState(), groups, t).valid).toBe(true);

    const missingTitle: ContributorSourcesState = {
      defaultSource: { kind: 'reference', title: '', url: 'https://example.org', note: '', scope: '' },
      groupOverrides: {},
    };
    expect(validateContributorSourcesState(missingTitle, groups, t)).toMatchObject({
      valid: false,
      defaultError: 'library.provenance.dialog.sourceTitleRequired',
    });

    const badUrl: ContributorSourcesState = {
      defaultSource: { kind: 'reference', title: 'Book', url: 'javascript:alert(1)', note: '', scope: '' },
      groupOverrides: {},
    };
    expect(validateContributorSourcesState(badUrl, groups, t)).toMatchObject({
      valid: false,
      defaultError: 'library.provenance.dialog.sourceUrlInvalid',
    });
  });

  it('falls back to effective_values when a raw list field is empty', () => {
    const groups = contributedGroupsForCrop({
      id: 1,
      name: 'Spinat',
      variety: 'Matador',
      cultivation_types: [],
      cultivation_type: '',
      effective_values: {
        cultivation_types: ['direct_sowing'],
        growth_duration_days: 55,
      },
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0]);

    expect(groups.map((group) => group.key)).toEqual(['cultivation', 'growth_duration_days']);
  });

  it('excludes variety-only seed_type from general-publish source groups', () => {
    const generalGroups = contributedGroupsForCrop({
      id: 1,
      name: 'Spinat',
      variety: '',
      seed_type: 'open_pollinated',
      growth_duration_days: 55,
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0], undefined, {
      publishAsGeneral: true,
    });
    expect(generalGroups.map((group) => group.key)).toEqual(['growth_duration_days']);

    const varietyGroups = contributedGroupsForCrop({
      id: 2,
      name: 'Spinat',
      variety: 'Matador',
      seed_type: 'open_pollinated',
      growth_duration_days: 55,
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0], undefined, {
      publishAsGeneral: false,
    });
    expect(varietyGroups.map((group) => group.key)).toEqual(['seed_type', 'growth_duration_days']);
  });
});

function ControlledContributorSourceSection({
  groups,
  showErrors = false,
}: {
  groups: ReturnType<typeof contributedGroupsForFields>;
  showErrors?: boolean;
}) {
  const [state, setState] = useState<ContributorSourcesState>(createEmptyContributorSourcesState);
  const validation = validateContributorSourcesState(
    state,
    groups,
    ((key: string) => key) as unknown as Parameters<typeof validateContributorSourcesState>[2],
  );
  return (
    <ContributorSourceSection
      value={state}
      onChange={setState}
      groups={groups}
      validation={validation}
      showErrors={showErrors}
    />
  );
}

describe('ContributorSourceSection (#2579)', () => {
  it('starts collapsed, expands on click, shows anonymous public-name notice, and supports overrides', async () => {
    const user = userEvent.setup();
    const groups = contributedGroupsForFields(['growth_duration_days', 'notes']);

    render(
      <AuthContext.Provider value={makeAuthValue('')}>
        <ControlledContributorSourceSection groups={groups} />
      </AuthContext.Provider>,
    );

    const toggle = screen.getByTestId('contributor-source-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText(/Titel der Quelle|Source title/i)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText(/Titel der Quelle|Source title/i)).toBeInTheDocument();
    // Signed-in user without public_display_name sees the inline public-name prompt.
    expect(screen.getByRole('button', { name: /Öffentlichen Namen festlegen|Set public name/i })).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Titel der Quelle|Source title/i), 'Hofdaten 2026');
    expect(screen.getByTestId('contributor-source-toggle')).toHaveTextContent(/1 Quelle|1 source/i);
  });

  it('hides the anonymous notice when the contributor already has a public display name', async () => {
    const user = userEvent.setup();
    const groups = contributedGroupsForFields(['growth_duration_days']);

    render(
      <AuthContext.Provider value={makeAuthValue('Hof Sonnenfeld')}>
        <ControlledContributorSourceSection groups={groups} />
      </AuthContext.Provider>,
    );

    await user.click(screen.getByTestId('contributor-source-toggle'));
    expect(screen.queryByRole('button', { name: /Öffentlichen Namen festlegen|Set public name/i })).not.toBeInTheDocument();
  });
});

describe('Moderation source visibility (#2579)', () => {
  it('shows a source badge on ChangeProposalQueue rows with proposed_provenance', () => {
    const proposals: PublicCropChangeProposal[] = [
      {
        id: 41,
        public_crop: 10,
        public_crop_label: 'Spinat',
        kind: 'edit',
        summary: 'Update awaiting moderation: Spinat',
        proposed_data: { notes: 'Winterhart' },
        proposed_provenance: {
          notes: {
            status: 'community',
            protected: false,
            sources: [{ title: 'Saatgutkatalog', url: 'https://example.org/katalog', kind: 'seed_supplier' }],
            scope: 'Mitteleuropa',
          },
        },
        status: 'pending',
        proposed_by_label: 'Hof A',
        created_at: '2026-12-12T10:00:00Z',
      },
    ];

    render(
      <ChangeProposalQueue
        proposals={proposals}
        loading={false}
        busyAction={null}
        formatDate={() => '12.12.2026'}
        loadReview={vi.fn()}
        onReview={vi.fn()}
      />,
    );

    expect(screen.getByTestId('proposal-sources-chip-41')).toHaveTextContent(/1 Quelle|1 source/i);
  });

  it('renders contributor sources with rel="nofollow ugc noopener" in LiveContributionsPanel', async () => {
    const row: LiveContribution = {
      id: 88,
      status: 'live',
      kind: 'edit',
      proposal_kind: 'edit',
      summary: 'Published directly: Spinat',
      origin_api: false,
      origin_declared_agent: false,
      public_crop: {
        id: 10,
        label: 'Spinat',
        name: 'Spinat',
        variety: '',
        status: 'published',
        version: 2,
        crop_species_id: 1,
        crop_species_name: 'Spinat',
      },
      contributor: { id: 5, display_name: 'Hof B', trust_level: 'new' },
      changed_fields: ['thousand_kernel_weight_g'],
      proposed_provenance: {
        thousand_kernel_weight_g: {
          sources: [{
            title: 'Saatgutkatalog 2026',
            url: 'https://example.org/seed-2026',
            kind: 'seed_supplier',
            note: 'Charge 2026-A',
          }],
          scope: 'Mitteleuropa',
        },
      },
      base_version: 1,
      live_version: 2,
      routing: null,
      paired_contribution: null,
      open_report_count: 0,
      moderator_seen_at: null,
      seen_by: null,
      reverted_at: null,
      reverted_by: null,
      revert_result: null,
      created_at: '2026-12-12T10:00:00Z',
    };
    vi.mocked(publicCropAPI.liveContributions).mockResolvedValueOnce({
      data: { count: 1, next: null, previous: null, results: [row] },
    } as never);

    render(
      <LiveContributionsPanel
        formatDate={() => '12.12.2026'}
        onManageContributor={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('live-contribution-sources-88')).toBeInTheDocument();
    });
    const sourceBlock = screen.getByTestId('live-contribution-sources-88');
    expect(sourceBlock).toHaveTextContent('Charge 2026-A');
    expect(sourceBlock).toHaveTextContent('Mitteleuropa');
    const link = screen.getByRole('link', { name: 'Saatgutkatalog 2026' });
    expect(link).toHaveAttribute('href', 'https://example.org/seed-2026');
    expect(link).toHaveAttribute('rel', 'nofollow ugc noopener');
  });
});
