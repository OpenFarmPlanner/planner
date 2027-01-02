import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { LiveContribution, PublicCropChangeProposal } from '../../api/types';
import { publicCropAPI } from '../../api/api';
import { AuthContext, type AuthContextValue } from '../../auth/authContextShared';
import i18n from '../../i18n/config';
import { groupLabel } from '../changeProposalReview';
import { ContributorSourceSection } from '../../crops/ContributorSourceSection';
import ChangeProposalQueue from '../components/ChangeProposalQueue';
import LiveContributionsPanel from '../components/LiveContributionsPanel';
import {
  buildContributorProposedProvenance,
  contributedGroupsForCrop,
  contributorSourcesBlockedReason,
  contributedGroupsForFields,
  createEmptyContributorSourcesState,
  summarizeProposedProvenance,
  validateContributorSourcesState,
  type ContributorSourcesState,
} from '../contributorSources';
import { testMeasurements } from '../../__tests__/helpers/measurements';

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

const GROUPS = contributedGroupsForFields([
  'growth_duration_pre_cultivation_days',
  'germination_temperature_optimal_min_c',
  'germination_temperature_optimal_max_c',
  'notes',
]);
const identityT = ((key: string) => key) as unknown as Parameters<typeof validateContributorSourcesState>[2];

function stateWith(patch: Partial<ContributorSourcesState>): ContributorSourcesState {
  return { ...createEmptyContributorSourcesState(), ...patch };
}

describe('contributorSources helpers (#2579, #2629)', () => {
  it('maps the first source to every group and the specific block to its selected groups', () => {
    expect(GROUPS.map((g) => g.key)).toEqual([
      'growth_duration_pre_cultivation_days',
      'germination_temperature_optimal',
      'notes',
    ]);
    expect(buildContributorProposedProvenance(createEmptyContributorSourcesState(), GROUPS)).toBeUndefined();

    const payload = buildContributorProposedProvenance(stateWith({
      defaultSource: { kind: 'community', title: 'Eigene Anbauerfahrung 2026', url: '' },
      specificSource: { kind: 'seed_supplier', title: 'Saatgutkatalog 2026', url: 'https://example.org/catalogue' },
      specificGroupKeys: ['germination_temperature_optimal'],
    }), GROUPS);

    expect(payload).toEqual({
      growth_duration_pre_cultivation_days: {
        sources: [{ kind: 'community', title: 'Eigene Anbauerfahrung 2026', url: '' }],
        scope: '',
      },
      germination_temperature_optimal: {
        sources: [{ kind: 'seed_supplier', title: 'Saatgutkatalog 2026', url: 'https://example.org/catalogue' }],
        scope: '',
      },
      notes: {
        sources: [{ kind: 'community', title: 'Eigene Anbauerfahrung 2026', url: '' }],
        scope: '',
      },
    });

    const summaries = summarizeProposedProvenance(payload);
    expect(summaries).toHaveLength(2);
    expect(summaries[0].groups).toEqual(['growth_duration_pre_cultivation_days', 'notes']);
    expect(summaries[1].groups).toEqual(['germination_temperature_optimal']);
  });

  it('gives groups outside the specific block no source when the first source has no kind', () => {
    const payload = buildContributorProposedProvenance(stateWith({
      specificSource: { kind: 'reference', title: 'Merkblatt', url: '' },
      specificGroupKeys: ['notes'],
    }), GROUPS);
    expect(Object.keys(payload ?? {})).toEqual(['notes']);
  });

  it('stores a kind alone and a link alone as a source', () => {
    const kindOnly = buildContributorProposedProvenance(stateWith({
      defaultSource: { kind: 'community', title: '', url: '' },
    }), contributedGroupsForFields(['growth_duration_pre_cultivation_days']));
    expect(kindOnly).toEqual({
      growth_duration_pre_cultivation_days: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
    });

    const linkOnly = buildContributorProposedProvenance(stateWith({
      defaultSource: { kind: null, title: '', url: ' https://example.org/guide ' },
    }), contributedGroupsForFields(['growth_duration_pre_cultivation_days']));
    expect(linkOnly).toEqual({
      growth_duration_pre_cultivation_days: { sources: [{ title: '', url: 'https://example.org/guide' }], scope: '' },
    });
  });

  it('ignores a completely empty specific block and a block without selected groups', () => {
    const groupsOnly = buildContributorProposedProvenance(stateWith({
      defaultSource: { kind: 'reference', title: 'Buch', url: '' },
      specificSource: { kind: null, title: '', url: '' },
      specificGroupKeys: ['notes'],
    }), GROUPS);
    expect(groupsOnly?.notes.sources[0].title).toBe('Buch');
    expect(validateContributorSourcesState(stateWith({
      specificSource: { kind: null, title: '', url: '' },
      specificGroupKeys: ['notes'],
    }), GROUPS, identityT).valid).toBe(true);
  });

  it('accepts kind-only and link-only sources and blocks only bad links and an unassigned block', () => {
    const groups = contributedGroupsForFields(['growth_duration_pre_cultivation_days']);
    expect(validateContributorSourcesState(createEmptyContributorSourcesState(), groups, identityT).valid).toBe(true);
    expect(validateContributorSourcesState(stateWith({
      defaultSource: { kind: 'community', title: '', url: '' },
    }), groups, identityT).valid).toBe(true);
    expect(validateContributorSourcesState(stateWith({
      defaultSource: { kind: 'reference', title: '', url: 'https://example.org' },
    }), groups, identityT).valid).toBe(true);

    expect(validateContributorSourcesState(stateWith({
      defaultSource: { kind: 'reference', title: 'Book', url: 'javascript:alert(1)' },
    }), groups, identityT)).toMatchObject({
      valid: false,
      defaultError: 'library.provenance.dialog.sourceUrlInvalid',
    });
  });

  it('requires a group for a specific block that has content', () => {
    const validation = validateContributorSourcesState(stateWith({
      defaultSource: { kind: 'community', title: '', url: '' },
      specificSource: { kind: 'other', title: '', url: '' },
      specificGroupKeys: ['group_that_is_not_contributed'],
    }), GROUPS, identityT);
    expect(validation).toMatchObject({ valid: false, specificNeedsGroups: true });
    expect(contributorSourcesBlockedReason(validation, identityT))
      .toBe('library.provenance.contributor.specificNeedsGroups');

    const assigned = validateContributorSourcesState(stateWith({
      specificSource: { kind: 'other', title: '', url: '' },
      specificGroupKeys: ['notes'],
    }), GROUPS, identityT);
    expect(assigned.valid).toBe(true);
    expect(contributorSourcesBlockedReason(assigned, identityT)).toBe('');
  });

  it('summarizes a source that is only a kind', () => {
    expect(summarizeProposedProvenance({
      notes: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
    })).toEqual([expect.objectContaining({ kind: 'community', title: '', url: '', groups: ['notes'] })]);
  });

  it('uses backend-supplied contributed groups plus inline updates instead of falling back to effective_values', () => {
    const varietyWithInherited = {
      id: 1,
      name: 'Spinat',
      variety: 'Matador',
      crop_family: '',
      cultivation_types: [],
      cultivation_type: '',
      growth_duration_pre_cultivation_days: null,
      notes: 'Winterhart',
      library_pinned_fields: ['row_spacing_m'],
      row_spacing_m: 0.3,
      effective_values: {
        crop_family: 'Amaranthaceae',
        cultivation_types: ['direct_sowing'],
        growth_duration_pre_cultivation_days: 55,
      },
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0];

    // Without a backend list, inherited effective_values and pinned fields are omitted.
    expect(contributedGroupsForCrop(varietyWithInherited).map((group) => group.key))
      .toEqual(['notes']);

    // With backendGroupKeys from publish-public/preview/, those exact groups are ordered
    // canonically and merged with any non-empty inline publish updates.
    const fromBackend = contributedGroupsForCrop(
      varietyWithInherited,
      { growth_duration_days: 60 },
      { backendGroupKeys: ['notes', 'seed_type'] },
    );
    expect(fromBackend.map((group) => group.key))
      .toEqual(['seed_type', 'growth_duration_direct_sowing_days', 'notes']);

    // An explicit empty backend list is authoritative (no fallback to raw crop fields).
    expect(contributedGroupsForCrop(varietyWithInherited, undefined, { backendGroupKeys: [] }))
      .toEqual([]);
  });

  it('excludes variety-only seed_type from general-publish source groups', () => {
    const generalGroups = contributedGroupsForCrop({
      id: 1,
      name: 'Spinat',
      variety: '',
      seed_type: 'open_pollinated',
      growth_duration_pre_cultivation_days: 55,
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0], undefined, {
      publishAsGeneral: true,
    });
    expect(generalGroups.map((group) => group.key)).toEqual(['growth_duration_pre_cultivation_days']);

    const varietyGroups = contributedGroupsForCrop({
      id: 2,
      name: 'Spinat',
      variety: 'Matador',
      seed_type: 'open_pollinated',
      growth_duration_pre_cultivation_days: 55,
    } as unknown as Parameters<typeof contributedGroupsForCrop>[0], undefined, {
      publishAsGeneral: false,
    });
    expect(varietyGroups.map((group) => group.key)).toEqual(['seed_type', 'growth_duration_pre_cultivation_days']);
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
      growthDurationTypes={['pre_cultivation']}
      validation={validation}
      showErrors={showErrors}
    />
  );
}

const publicNameMocks = vi.hoisted(() => ({ updatePublicDisplayName: vi.fn() }));
vi.mock('../../auth/authApi', async () => {
  const actual = await vi.importActual<typeof import('../../auth/authApi')>('../../auth/authApi');
  return { ...actual, updatePublicDisplayName: publicNameMocks.updatePublicDisplayName };
});

function renderSection(options: { publicName?: string; groupFields?: string[] } = {}) {
  const { publicName = '', groupFields = ['growth_duration_pre_cultivation_days', 'notes'] } = options;
  const user = userEvent.setup();
  render(
    <AuthContext.Provider value={makeAuthValue(publicName)}>
      <ControlledContributorSourceSection groups={contributedGroupsForFields(groupFields)} />
    </AuthContext.Provider>,
  );
  return { user, toggle: screen.getByTestId('contributor-source-toggle') };
}

describe('ContributorSourceSection (#2579, #2629)', () => {
  it('starts collapsed with no intro text and offers four unselected kind chips when expanded', async () => {
    const { user, toggle } = renderSection();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Quelle angeben (optional)');
    expect(screen.queryByText('Woher stammen die Werte?')).not.toBeInTheDocument();

    await user.click(toggle);

    expect(screen.getByText('Woher stammen die Werte?')).toBeInTheDocument();
    const chips = screen.getAllByRole('button', { pressed: false });
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Eigene Erfahrung', 'Literatur / Merkblatt', 'Saatgutanbieter', 'Andere',
    ]);
    expect(screen.queryByRole('button', { pressed: true })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Angabe (optional)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Hinweis|Geltungsbereich/)).not.toBeInTheDocument();
  });

  it('shows the kind-specific placeholder, hides the link for own experience, and clears on a second click', async () => {
    const { user, toggle } = renderSection({ publicName: 'Hof Sonnenfeld' });
    await user.click(toggle);

    await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
    expect(screen.getByRole('button', { name: 'Eigene Erfahrung' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Angabe (optional)')).toHaveAttribute('placeholder', 'z. B. 3 Sätze 2025, Freiland');
    expect(screen.queryByLabelText('Link (optional)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Literatur / Merkblatt' }));
    expect(screen.getByRole('button', { name: 'Eigene Erfahrung' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByLabelText('Angabe (optional)'))
      .toHaveAttribute('placeholder', 'z. B. Titel des Buchs oder Merkblatts');
    expect(screen.getByLabelText('Link (optional)')).toHaveAttribute('placeholder', 'https://…');
    await user.type(screen.getByLabelText('Angabe (optional)'), 'Handbuch');

    await user.click(screen.getByRole('button', { name: 'Literatur / Merkblatt' }));
    expect(screen.queryByLabelText('Angabe (optional)')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { pressed: true })).not.toBeInTheDocument();
    expect(toggle).not.toHaveTextContent(/Literatur|Quellen?$/);
  });

  it('summarizes the chosen kind or the number of sources in the collapsed header', async () => {
    const { user, toggle } = renderSection({ publicName: 'Hof Sonnenfeld' });
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Saatgutanbieter' }));
    expect(toggle).toHaveTextContent('Quelle angeben (optional)Saatgutanbieter');

    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));
    const block = screen.getByTestId('contributor-source-specific');
    await user.click(within(block).getByRole('button', { name: 'Andere' }));
    expect(toggle).toHaveTextContent('2 Quellen');
  });

  it('adds one block for specific values only on request and maps the chosen groups', async () => {
    const { user, toggle } = renderSection({ publicName: 'Hof Sonnenfeld' });
    await user.click(toggle);

    // Choosing a kind never creates the block.
    await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
    expect(screen.queryByTestId('contributor-source-specific')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));
    expect(screen.queryByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' })).not.toBeInTheDocument();
    expect(screen.getByText('Woher stammen die übrigen Werte?')).toBeInTheDocument();

    const block = screen.getByTestId('contributor-source-specific');
    expect(within(block).getByText('Wähle aus, für welche Werte diese Quelle gilt.')).toBeInTheDocument();
    const groupChips = within(screen.getByRole('group', { name: 'Gilt für' })).getAllByRole('button');
    expect(groupChips.map((chip) => chip.textContent)).toEqual(['Wachstumsdauer (Tage)', 'Notizen']);

    await user.click(groupChips[1]);
    expect(within(block).queryByText('Wähle aus, für welche Werte diese Quelle gilt.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte entfernen' }));
    expect(screen.queryByTestId('contributor-source-specific')).not.toBeInTheDocument();
    expect(screen.getByText('Woher stammen die Werte?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' })).toBeInTheDocument();
  });

  it('offers no block for specific values when only one group is contributed', async () => {
    const { user, toggle } = renderSection({ groupFields: ['growth_duration_pre_cultivation_days'] });
    await user.click(toggle);
    expect(screen.queryByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' })).not.toBeInTheDocument();
  });

  it('prompts for a public name only once a kind is chosen and edits it inline', async () => {
    publicNameMocks.updatePublicDisplayName.mockResolvedValue({ detail: 'ok', user: {} });
    const { user, toggle } = renderSection();
    await user.click(toggle);
    expect(screen.queryByText('Deine Quelle erscheint ohne Namen.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
    expect(screen.getByText('Deine Quelle erscheint ohne Namen.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Öffentlichen Namen festlegen' }));

    const field = screen.getByRole('textbox', { name: 'Öffentlicher Name' });
    expect(field).toHaveAttribute('placeholder', 'z. B. Vorname oder Hofname');
    expect(screen.getByText(/Wird öffentlich als Autor deiner Beiträge/)).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Speichern' });
    expect(save).toBeEnabled();

    await user.type(field, '   ');
    await user.click(save);
    expect(publicNameMocks.updatePublicDisplayName).not.toHaveBeenCalled();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Gib einen Namen ein.')).toBeVisible();
    expect(screen.getByText(/Wird öffentlich als Autor deiner Beiträge/)).toBeVisible();
    expect(field).toHaveFocus();

    await user.clear(field);
    await user.type(field, ' Hof Sonnenfeld ');
    expect(screen.queryByText('Gib einen Namen ein.')).not.toBeInTheDocument();
    await user.click(save);
    expect(publicNameMocks.updatePublicDisplayName).toHaveBeenCalledWith('Hof Sonnenfeld');
  });

  it('closes the public-name editor on cancel', async () => {
    const { user, toggle } = renderSection();
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Andere' }));
    await user.click(screen.getByRole('button', { name: 'Öffentlichen Namen festlegen' }));
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByRole('textbox', { name: 'Öffentlicher Name' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Öffentlichen Namen festlegen' })).toBeInTheDocument();
  });

  it('shows nothing about a public name when the contributor already has one', async () => {
    const { user, toggle } = renderSection({ publicName: 'Hof Sonnenfeld' });
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
    expect(screen.queryByText('Deine Quelle erscheint ohne Namen.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Öffentlichen Namen festlegen' })).not.toBeInTheDocument();
  });
});

describe('groupLabel (#2629, #2790)', () => {
  it('names cultivation types and primary cultivation type distinctly while deduplicating shared field labels', () => {
    const t = i18n.getFixedT('de', 'crops') as unknown as Parameters<typeof groupLabel>[1];
    expect(groupLabel(
      ['cultivation_types', 'cultivation_type', 'seed_rate_by_cultivation', 'propagation_duration_days'],
      t,
      testMeasurements(),
    )).toBe('Anbauarten / Primäre Anbauart / Saatgutbedarf / Anzuchtdauer (Tage)');
    expect(groupLabel(
      ['crop_family', 'crop_family_id', 'seed_rate_by_cultivation', 'seeding_requirement'],
      t,
      testMeasurements(),
    )).toBe('Pflanzenfamilie / Saatgutbedarf');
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

  it('shows a source that is only a kind to moderators in LiveContributionsPanel', async () => {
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
          sources: [{ title: '', url: '', kind: 'community' }],
          scope: '',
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
    expect(screen.getByTestId('live-contribution-sources-88')).toHaveTextContent('Quelle: Praxiserfahrung');
  });

});
