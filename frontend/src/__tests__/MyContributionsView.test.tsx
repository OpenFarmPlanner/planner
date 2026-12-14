import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ThemeProvider } from '@mui/material/styles';
import type {
  CropLibraryContribution,
  CropLibraryContributionDetail,
  CropLibraryContributionsListResponse,
} from '../api/types';
import { MyContributionsView } from '../crop-library/components/MyContributionsView';
import theme from '../theme';

const apiMocks = vi.hoisted(() => ({
  myContributions: vi.fn(),
  myContribution: vi.fn(),
  withdrawContribution: vi.fn(),
  projectContributions: vi.fn(),
  projectContribution: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  user: {
    id: 10,
    email: 'grower@example.com',
    memberships: [{ project_id: 1, project_name: 'Pilot Farm', role: 'member' }],
    crop_library_contributor_trust_enabled: true as boolean | undefined,
  },
  activeProjectId: 1 as number | null,
}));

vi.mock('../api/api', () => ({
  publicCropAPI: {
    myContributions: apiMocks.myContributions,
    myContribution: apiMocks.myContribution,
    withdrawContribution: apiMocks.withdrawContribution,
    projectContributions: apiMocks.projectContributions,
    projectContribution: apiMocks.projectContribution,
  },
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

const PENDING_CONTRIBUTION: CropLibraryContribution = {
  id: 101,
  status: 'pending',
  kind: 'sync_push',
  proposal_kind: 'edit',
  summary: 'Update awaiting moderation: Tomate (Roma)',
  origin_api: false,
  origin_declared_agent: false,
  public_crop: {
    id: 7,
    label: 'Tomate (Roma)',
    name: 'Tomate',
    variety: 'Roma',
    status: 'published',
    version: 2,
    crop_species_id: 1,
    crop_species_name: 'Tomate',
  },
  source_project: { id: 1, name: 'Pilot Farm' },
  base_version: 2,
  base_status: 'recorded',
  restore_version: null,
  contributor: { display_name: 'Bob Public', is_self: true },
  reviewer: null,
  reviewed_at: null,
  review_note: '',
  withdrawn_at: null,
  merged_into: null,
  can_withdraw: true,
  created_at: '2026-12-10T10:00:00Z',
  updated_at: '2026-12-10T10:00:00Z',
};

const PARTIAL_DETAIL: CropLibraryContributionDetail = {
  ...PENDING_CONTRIBUTION,
  id: 102,
  status: 'partially_approved',
  kind: 'edit',
  can_withdraw: false,
  reviewer: { display_name: 'Mona Reviewer' },
  reviewed_at: '2026-12-10T12:00:00Z',
  review_note: 'Danke für die Beschreibung.',
  proposed_data: { growth_duration_days: 85, notes: 'Neue Notiz' },
  group_decisions: [
    { group: 'notes', fields: ['notes'], decision: 'accept', note: '' },
    { group: 'growth_duration_days', fields: ['growth_duration_days'], decision: 'reject', note: 'Bewährter Wert' },
  ],
  review: {
    proposal: 102,
    proposal_updated_at: '2026-12-10T12:00:00Z',
    kind: 'edit',
    status: 'not_pending',
    base_status: 'recorded',
    base_version: 2,
    current_version: 3,
    bulk_eligible: false,
    groups: [
      {
        key: 'notes',
        fields: ['notes'],
        status: 'apply',
        base: { notes: { value: 'Alte Notiz', effective: 'Alte Notiz', inherited_from: null } },
        current: { notes: { value: 'Neue Notiz', effective: 'Neue Notiz', inherited_from: null } },
        proposed: { notes: 'Neue Notiz' },
        changes: { notes: 'changed' },
        decidable: true,
        rejectable: true,
      },
      {
        key: 'growth_duration_days',
        fields: ['growth_duration_days'],
        status: 'apply',
        base: { growth_duration_days: { value: 75, effective: 75, inherited_from: null } },
        current: { growth_duration_days: { value: 75, effective: 75, inherited_from: null } },
        proposed: { growth_duration_days: 85 },
        changes: { growth_duration_days: 'changed' },
        decidable: true,
        rejectable: true,
      },
    ],
    inherited: {},
    inherits_from: null,
    identity_conflict: null,
    decisions: [
      { group: 'notes', fields: ['notes'], decision: 'accept', note: '' },
      { group: 'growth_duration_days', fields: ['growth_duration_days'], decision: 'reject', note: 'Bewährter Wert' },
    ],
  },
  moderator_comments: [],
};

const LIST_RESPONSE: CropLibraryContributionsListResponse = {
  count: 2,
  next: null,
  previous: null,
  status_counts: {
    all: 2,
    pending: 1,
    approved: 0,
    partially_approved: 1,
    rejected: 0,
    withdrawn: 0,
    merged: 0,
    live: 0,
    reverted: 0,
  },
  results: [PENDING_CONTRIBUTION, PARTIAL_DETAIL],
};

/** The published half of a mixed submission (#2419): live, never reviewed. */
const LIVE_DETAIL: CropLibraryContributionDetail = {
  ...PENDING_CONTRIBUTION,
  id: 103,
  status: 'live',
  kind: 'new_publish',
  can_withdraw: false,
  paired_contribution: { id: 104, status: 'pending' },
  proposed_data: {},
  group_decisions: [],
  review: { ...PARTIAL_DETAIL.review, proposal: 103, groups: [], decisions: [] },
  moderator_comments: [],
};

function renderView(props: Partial<ComponentProps<typeof MyContributionsView>> = {}) {
  return render(
    <ThemeProvider theme={theme}>
      <MemoryRouter>
        <MyContributionsView {...props} />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('MyContributionsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.user = {
      id: 10,
      email: 'grower@example.com',
      memberships: [{ project_id: 1, project_name: 'Pilot Farm', role: 'member' }],
      crop_library_contributor_trust_enabled: true,
    };
    authState.activeProjectId = 1;
    apiMocks.myContributions.mockResolvedValue({ data: LIST_RESPONSE });
    apiMocks.myContribution.mockResolvedValue({ data: PARTIAL_DETAIL });
    apiMocks.projectContributions.mockResolvedValue({
      data: {
        ...LIST_RESPONSE,
        count: 1,
        results: [{ ...PENDING_CONTRIBUTION, id: 201, can_withdraw: false, contributor: { display_name: 'Team Member', is_self: false } }],
      },
    });
    apiMocks.withdrawContribution.mockResolvedValue({
      data: { ...PARTIAL_DETAIL, id: 101, status: 'withdrawn', can_withdraw: false, withdrawn_at: '2026-12-10T13:00:00Z' },
    });
  });

  it('lists own contributions with header status counts and hides project toggle for normal members', async () => {
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-row-101')).toBeInTheDocument());
    expect(screen.getByTestId('contributions-filter-all')).toHaveTextContent('Alle (2)');
    expect(screen.getByTestId('contributions-filter-pending')).toHaveTextContent('In Prüfung (1)');
    expect(screen.getByTestId('contributions-filter-partially_approved')).toHaveTextContent('Teilweise angenommen (1)');
    expect(screen.queryByTestId('contributions-scope-toggle')).not.toBeInTheDocument();
  });

  it('opens detail dialog with read-only field diff, per-field decisions, moderator comment, and library link', async () => {
    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-open-102')).toBeInTheDocument());
    await user.click(screen.getByTestId('contribution-open-102'));

    const dialog = await screen.findByTestId('contribution-detail-dialog');
    expect(within(dialog).getByTestId('contribution-moderator-comment')).toHaveTextContent('Danke für die Beschreibung.');
    expect(within(dialog).getByTestId('proposal-group-decision-notes')).toHaveTextContent('Übernommen');
    expect(within(dialog).getByTestId('proposal-group-decision-growth_duration_days')).toHaveTextContent('Nicht übernommen');
    expect(within(dialog).getByTestId('proposal-group-note-growth_duration_days')).toHaveTextContent('Bewährter Wert');
    expect(within(dialog).getByTestId('contribution-open-library-entry')).toHaveAttribute('href', '/app/crop-library?cropId=7');
    expect(within(dialog).queryByTestId('contribution-detail-withdraw')).not.toBeInTheDocument();
  });

  it('withdraws a pending contribution only after explicit confirmation', async () => {
    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-withdraw-101')).toBeInTheDocument());
    await user.click(screen.getByTestId('contribution-withdraw-101'));

    const confirmDialog = await screen.findByRole('dialog');
    expect(within(confirmDialog).getByText('Beitrag zurückziehen?')).toBeInTheDocument();
    await user.click(within(confirmDialog).getByRole('button', { name: 'Beitrag zurückziehen' }));

    await waitFor(() => expect(apiMocks.withdrawContribution).toHaveBeenCalledWith(101));
  });

  it('shows read-only project contributions switch for project admins', async () => {
    authState.user.memberships = [{ project_id: 1, project_name: 'Pilot Farm', role: 'admin' }];
    const user = userEvent.setup();
    renderView();

    const toggle = await screen.findByTestId('contributions-scope-toggle');
    const projectButton = within(toggle).getByRole('button', { name: /Beiträge aus diesem Projekt/ });
    expect(projectButton).toHaveAttribute('title', 'Beiträge aus dem Projekt Pilot Farm');
    await user.click(projectButton);

    await waitFor(() => expect(apiMocks.projectContributions).toHaveBeenCalled());
    const row = await screen.findByTestId('contribution-row-201');
    expect(within(row).getByText('Team Member')).toBeInTheDocument();
    expect(within(row).queryByTestId('contribution-withdraw-201')).not.toBeInTheDocument();
  });

  it('offers no direct-publication filters while contributor trust is inactive (#2419)', async () => {
    authState.user.crop_library_contributor_trust_enabled = false;
    renderView();

    await waitFor(() => expect(screen.getByTestId('contributions-filter-pending')).toBeInTheDocument());
    expect(screen.queryByTestId('contributions-filter-live')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contributions-filter-reverted')).not.toBeInTheDocument();
  });

  it('shows a direct publication as published but not reviewed, with its queued half (#2419)', async () => {
    apiMocks.myContributions.mockResolvedValue({
      data: {
        ...LIST_RESPONSE,
        count: 1,
        status_counts: { ...LIST_RESPONSE.status_counts, all: 1, pending: 0, partially_approved: 0, live: 1 },
        results: [LIVE_DETAIL],
      },
    });
    apiMocks.myContribution.mockResolvedValue({ data: LIVE_DETAIL });
    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-row-103')).toBeInTheDocument());
    expect(screen.getByTestId('contributions-filter-live')).toHaveTextContent('Direkt veröffentlicht (1)');
    expect(screen.getByTestId('contribution-publication-note-103'))
      .toHaveTextContent('Nicht von der Moderation geprüft · Rest in Prüfung: #104');
    expect(screen.queryByRole('button', { name: 'Zurückziehen' })).not.toBeInTheDocument();

    await user.click(screen.getByTestId('contribution-open-103'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('contribution-live-notice'))
      .toHaveTextContent('nicht von der Moderation geprüft');
    expect(within(dialog).getByTestId('contribution-paired-notice')).toHaveTextContent('#104');
    expect(within(dialog).queryByText(/Entschieden am/)).not.toBeInTheDocument();
  });

  it('shows own_unused_entry and species_pending labels without leaking internal trust reasons (#2578)', async () => {
    const ownUnusedLive: CropLibraryContributionDetail = {
      ...LIVE_DETAIL,
      id: 105,
      kind: 'edit',
      paired_contribution: null,
      routing: {
        whole_review_reason: null,
        groups: [
          { group: 'growth_duration_days', fields: ['growth_duration_days'], route: 'live', reason: 'own_unused_entry' },
        ],
      },
    };
    const pendingSpecies: CropLibraryContributionDetail = {
      ...PARTIAL_DETAIL,
      id: 106,
      status: 'pending',
      kind: 'new_publish',
      can_withdraw: true,
      routing: {
        whole_review_reason: 'species_pending',
        groups: [
          { group: 'growth_duration_days', fields: ['growth_duration_days'], route: 'review', reason: 'account_review_required' },
        ],
      },
    };
    apiMocks.myContributions.mockResolvedValue({
      data: {
        ...LIST_RESPONSE,
        count: 2,
        status_counts: { ...LIST_RESPONSE.status_counts, all: 2, pending: 1, live: 1 },
        results: [ownUnusedLive, pendingSpecies],
      },
    });
    apiMocks.myContribution.mockImplementation((id: number) =>
      Promise.resolve({ data: id === 105 ? ownUnusedLive : pendingSpecies }),
    );
    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-row-105')).toBeInTheDocument());
    expect(screen.getByTestId('contribution-publication-note-105'))
      .toHaveTextContent('Nicht von der Moderation geprüft · eigener ungenutzter Eintrag');

    await user.click(screen.getByTestId('contribution-open-105'));
    const liveDialog = await screen.findByRole('dialog');
    expect(await within(liveDialog).findByTestId('contribution-live-reasons'))
      .toHaveTextContent('Direkt veröffentlicht, weil: eigener ungenutzter Eintrag');
    await user.click(within(liveDialog).getAllByRole('button', { name: 'Schließen' })[0]);

    await user.click(screen.getByTestId('contribution-open-106'));
    const pendingDialog = await screen.findByRole('dialog');
    const reviewLine = await within(pendingDialog).findByTestId('contribution-review-reasons');
    expect(reviewLine).toHaveTextContent('Zur Prüfung, weil: Kulturart noch in Prüfung');
    expect(reviewLine).not.toHaveTextContent('Konto mit Prüfpflicht');
  });

  it.each([
    ['pending', { ...PARTIAL_DETAIL, id: 107, status: 'pending' as const, routing: {} }],
    ['live', { ...LIVE_DETAIL, id: 108, routing: {} }],
  ])('opens a legacy %s contribution with empty routing without crashing (#2602)', async (_label, legacy: CropLibraryContributionDetail) => {
    apiMocks.myContributions.mockResolvedValue({
      data: {
        ...LIST_RESPONSE,
        count: 1,
        status_counts: { ...LIST_RESPONSE.status_counts, all: 1 },
        results: [legacy],
      },
    });
    apiMocks.myContribution.mockResolvedValue({ data: legacy });
    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId(`contribution-row-${legacy.id}`)).toBeInTheDocument());
    await user.click(screen.getByTestId(`contribution-open-${legacy.id}`));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByTestId('contribution-detail-status')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('contribution-review-reasons')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('contribution-live-reasons')).not.toBeInTheDocument();
  });

  it('offers a back link to the crop library only when a handler is given', async () => {
    const onBack = vi.fn();
    const { unmount } = renderView({ onBack });
    await screen.findByTestId('my-contributions-view');
    await userEvent.click(screen.getByRole('button', { name: 'Zurück zur Kulturbibliothek' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    unmount();

    renderView();
    await screen.findByTestId('my-contributions-view');
    expect(screen.queryByRole('button', { name: 'Zurück zur Kulturbibliothek' })).not.toBeInTheDocument();
  });
});
