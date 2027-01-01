import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { ThemeProvider } from '@mui/material/styles';
import type {
  ContributionMessageEntry,
  ContributorMessageThread,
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
  myContributionMessages: vi.fn(),
  sendContributionReply: vi.fn(),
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
    myContributionMessages: apiMocks.myContributionMessages,
    sendContributionReply: apiMocks.sendContributionReply,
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
  proposed_data: { growth_duration_pre_cultivation_days: 85, notes: 'Neue Notiz' },
  group_decisions: [
    { group: 'notes', fields: ['notes'], decision: 'accept', note: '' },
    { group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], decision: 'reject', note: 'Bewährter Wert' },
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
        key: 'growth_duration_pre_cultivation_days',
        fields: ['growth_duration_pre_cultivation_days'],
        status: 'apply',
        base: { growth_duration_pre_cultivation_days: { value: 75, effective: 75, inherited_from: null } },
        current: { growth_duration_pre_cultivation_days: { value: 75, effective: 75, inherited_from: null } },
        proposed: { growth_duration_pre_cultivation_days: 85 },
        changes: { growth_duration_pre_cultivation_days: 'changed' },
        decidable: true,
        rejectable: true,
      },
    ],
    inherited: {},
    inherits_from: null,
    identity_conflict: null,
    decisions: [
      { group: 'notes', fields: ['notes'], decision: 'accept', note: '' },
      { group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], decision: 'reject', note: 'Bewährter Wert' },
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
    closed: 0,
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

/** The decision note of the partially approved contribution, as the thread lists it (#2753). */
const DECISION_ENTRY: ContributionMessageEntry = {
  id: null,
  kind: 'decision',
  author_role: 'moderator',
  author_label: 'Mona Reviewer',
  is_self: false,
  status: 'partially_approved',
  body: 'Danke für die Beschreibung.',
  groups: [
    { fields: ['notes'], decision: 'accept' },
    { fields: ['growth_duration_pre_cultivation_days'], decision: 'reject', note: 'Bewährter Wert' },
  ],
  created_at: '2026-12-10T12:00:00Z',
  handled: true,
};

const messageThread = (overrides: Partial<ContributorMessageThread> = {}): ContributorMessageThread => ({
  contribution: 102,
  status: 'partially_approved',
  entries: [DECISION_ENTRY],
  state: null,
  max_length: 2000,
  can_reply: true,
  reply_unavailable_reason: null,
  streak_limit: 5,
  ...overrides,
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderView(props: Partial<ComponentProps<typeof MyContributionsView>> = {}) {
  return render(
    <ThemeProvider theme={theme}>
      <MemoryRouter>
        <MyContributionsView {...props} />
        <LocationProbe />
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
    apiMocks.myContributionMessages.mockResolvedValue({ data: messageThread() });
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
    expect(await within(dialog).findByTestId('contribution-moderator-comment')).toHaveTextContent('Danke für die Beschreibung.');
    expect(within(dialog).getByTestId('proposal-group-decision-notes')).toHaveTextContent('Übernommen');
    expect(within(dialog).getByTestId('proposal-group-decision-growth_duration_pre_cultivation_days')).toHaveTextContent('Nicht übernommen');
    expect(within(dialog).getByTestId('proposal-group-note-growth_duration_pre_cultivation_days')).toHaveTextContent('Bewährter Wert');
    expect(within(dialog).getByTestId('contribution-open-library-entry')).toHaveAttribute('href', '/app/crop-library?cropId=7');
    expect(within(dialog).queryByTestId('contribution-detail-withdraw')).not.toBeInTheDocument();
  });

  it.each([
    ['2026-12-11T09:30:00Z', 1],
    [null, 0],
  ])('shows when an updated contribution was last changed (%s, #3495)', async (updatedAt, lines) => {
    apiMocks.myContribution.mockResolvedValue({ data: { ...PARTIAL_DETAIL, values_updated_at: updatedAt } });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByTestId('contribution-open-102'));

    const dialog = await screen.findByTestId('contribution-detail-dialog');
    await within(dialog).findByText(/^Eingereicht am 10\.12\.2026/);
    expect(within(dialog).queryAllByText(/^Aktualisiert am 11\.12\.2026/)).toHaveLength(lines);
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
          { group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], route: 'live', reason: 'own_unused_entry' },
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
          { group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], route: 'review', reason: 'account_review_required' },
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

  describe('messages with the moderators (#2753)', () => {
    const openPartialDetail = async () => {
      const user = userEvent.setup();
      renderView();
      await waitFor(() => expect(screen.getByTestId('contribution-open-102')).toBeInTheDocument());
      await user.click(screen.getByTestId('contribution-open-102'));
      const dialog = await screen.findByTestId('contribution-detail-dialog');
      await within(dialog).findByTestId('contribution-messages');
      return { user, dialog };
    };

    it('shows the conversation in time order with the decision note at its place', async () => {
      apiMocks.myContributionMessages.mockResolvedValue({
        data: messageThread({
          entries: [
            {
              ...DECISION_ENTRY, id: 1, kind: 'message', status: null, body: 'Welche Quelle?',
              created_at: '2026-12-10T11:00:00Z',
            },
            {
              ...DECISION_ENTRY, id: 2, kind: 'message', status: null, author_role: 'contributor',
              author_label: 'Bob Public', is_self: true, body: '<b>Katalog</b> https://example.com',
              created_at: '2026-12-10T11:30:00Z',
            },
            DECISION_ENTRY,
          ],
        }),
      });
      const { dialog } = await openPartialDetail();

      const messages = within(dialog).getByTestId('contribution-messages');
      const items = within(messages).getAllByRole('listitem');
      expect(items.map((item) => item.textContent)).toEqual([
        expect.stringContaining('Welche Quelle?'),
        expect.stringContaining('Eigene Nachricht'),
        expect.stringContaining('Rückmeldung der Moderation'),
      ]);
      // A message is plain text: markup and links are shown, never rendered.
      expect(items[1]).toHaveTextContent('<b>Katalog</b> https://example.com');
      expect(within(items[1]).queryByRole('link')).not.toBeInTheDocument();
      expect(apiMocks.myContributionMessages).toHaveBeenCalledWith(102);
    });

    it('sends a reply to the moderators without changing the contribution', async () => {
      const reply: ContributionMessageEntry = {
        ...DECISION_ENTRY, id: 3, kind: 'message', status: null, author_role: 'contributor',
        author_label: 'Bob Public', is_self: true, body: 'Laut Saatgutkatalog 85 Tage.',
        created_at: '2026-12-10T13:00:00Z', handled: false,
      };
      apiMocks.sendContributionReply.mockResolvedValue({
        data: messageThread({ entries: [DECISION_ENTRY, reply], state: 'reply_received' }),
      });
      const { user, dialog } = await openPartialDetail();

      await user.click(within(dialog).getByRole('button', { name: 'Antworten' }));
      const field = within(dialog).getByRole('textbox', { name: 'Antwort an die Moderation' });
      expect(within(dialog).getByText('Nur du und die Moderation können diese Nachrichten sehen.')).toBeInTheDocument();
      await user.type(field, '  Laut Saatgutkatalog 85 Tage.  ');
      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));

      await waitFor(() => expect(apiMocks.sendContributionReply).toHaveBeenCalledWith(102, 'Laut Saatgutkatalog 85 Tage.'));
      expect(await within(dialog).findByText('Laut Saatgutkatalog 85 Tage.')).toBeInTheDocument();
      expect(within(dialog).queryByRole('textbox', { name: 'Antwort an die Moderation' })).not.toBeInTheDocument();
      expect(within(dialog).getByTestId('contribution-detail-status')).toHaveTextContent('Teilweise angenommen');
    });

    it('refuses an empty reply at the field and shows a refused long one there too', async () => {
      apiMocks.sendContributionReply.mockRejectedValue(Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 400, data: { code: 'message_too_long', field: 'body' } },
      }));
      const { user, dialog } = await openPartialDetail();

      await user.click(within(dialog).getByRole('button', { name: 'Antworten' }));
      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));
      expect(within(dialog).getByText('Schreib eine Nachricht.')).toBeInTheDocument();
      expect(apiMocks.sendContributionReply).not.toHaveBeenCalled();

      await user.type(within(dialog).getByRole('textbox', { name: 'Antwort an die Moderation' }), 'Zu lang');
      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));
      expect(await within(dialog).findByText('Höchstens 2000 Zeichen.')).toBeInTheDocument();
    });

    it('explains that the moderators answer next after five replies in a row', async () => {
      apiMocks.myContributionMessages.mockResolvedValue({
        data: messageThread({ can_reply: false, reply_unavailable_reason: 'limit_reached' }),
      });
      const { dialog } = await openPartialDetail();

      expect(within(dialog).getByTestId('contribution-reply-limit')).toHaveTextContent(
        'Die Moderation antwortet als Nächstes.',
      );
      expect(within(dialog).queryByRole('button', { name: 'Antworten' })).not.toBeInTheDocument();
    });

    it('keeps the conversation of a withdrawn contribution read-only', async () => {
      apiMocks.myContributionMessages.mockResolvedValue({
        data: messageThread({ status: 'withdrawn', can_reply: false, reply_unavailable_reason: 'closed' }),
      });
      const { dialog } = await openPartialDetail();

      expect(within(dialog).getByText('Danke für die Beschreibung.')).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Antworten' })).not.toBeInTheDocument();
    });

    it('shows a partial decision without a general note above the reply button (#3233)', async () => {
      apiMocks.myContributionMessages.mockResolvedValue({
        data: messageThread({ entries: [{ ...DECISION_ENTRY, body: '' }] }),
      });
      const { dialog } = await openPartialDetail();

      const entry = within(dialog).getByTestId('contribution-moderator-comment');
      expect(entry).toHaveTextContent('Rückmeldung der Moderation');
      expect(within(entry).getByText('Teilweise angenommen')).toBeInTheDocument();
      expect(within(entry).getByText('Übernommen: Notizen')).toBeInTheDocument();
      expect(within(entry).getByText('Nicht übernommen: Pflanzung: Wachstumsdauer (Tage) – Bewährter Wert')).toBeInTheDocument();
      const reply = within(dialog).getByRole('button', { name: 'Antworten' });
      expect(entry.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows the general note once, in the same entry as the partial decision (#3233)', async () => {
      const { dialog } = await openPartialDetail();

      const entry = within(dialog).getByTestId('contribution-moderator-comment');
      expect(within(entry).getByText('Übernommen: Notizen')).toBeInTheDocument();
      expect(within(dialog).getAllByText('Danke für die Beschreibung.')).toHaveLength(1);
    });

    it('shows only the note for a complete decision (#3233)', async () => {
      apiMocks.myContributionMessages.mockResolvedValue({
        data: messageThread({
          status: 'approved',
          entries: [{ ...DECISION_ENTRY, status: 'approved', groups: [] }],
        }),
      });
      const { dialog } = await openPartialDetail();

      const entry = within(dialog).getByTestId('contribution-moderator-comment');
      expect(entry).toHaveTextContent('Danke für die Beschreibung.');
      expect(entry).not.toHaveTextContent('Übernommen');
      expect(entry).not.toHaveTextContent('angenommen');
    });

    it.each(['', 'Danke für die Beschreibung.'])(
      'summarizes a partial decision in the read-only project view, note "%s" (#3233)',
      async (note) => {
        authState.user.memberships = [{ project_id: 1, project_name: 'Pilot Farm', role: 'admin' }];
        apiMocks.projectContribution.mockResolvedValue({ data: { ...PARTIAL_DETAIL, review_note: note } });
        const user = userEvent.setup();
        renderView();
        const toggle = await screen.findByTestId('contributions-scope-toggle');
        await user.click(within(toggle).getByRole('button', { name: /Beiträge aus diesem Projekt/ }));
        await user.click(await screen.findByTestId('contribution-open-201'));

        const dialog = await screen.findByTestId('contribution-detail-dialog');
        const box = await within(dialog).findByTestId('contribution-moderator-comment');
        expect(within(box).getByText('Teilweise angenommen')).toBeInTheDocument();
        expect(within(box).getByText('Übernommen: Notizen')).toBeInTheDocument();
        expect(within(box).getByText('Nicht übernommen: Pflanzung: Wachstumsdauer (Tage) – Bewährter Wert')).toBeInTheDocument();
        expect(within(box).queryAllByText('Danke für die Beschreibung.')).toHaveLength(note ? 1 : 0);
      },
    );

    it('never loads the conversation in the read-only project view', async () => {
      authState.user.memberships = [{ project_id: 1, project_name: 'Pilot Farm', role: 'admin' }];
      apiMocks.projectContribution.mockResolvedValue({ data: PARTIAL_DETAIL });
      const user = userEvent.setup();
      renderView();
      const toggle = await screen.findByTestId('contributions-scope-toggle');
      await user.click(within(toggle).getByRole('button', { name: /Beiträge aus diesem Projekt/ }));
      await user.click(await screen.findByTestId('contribution-open-201'));

      const dialog = await screen.findByTestId('contribution-detail-dialog');
      expect(await within(dialog).findByTestId('contribution-moderator-comment')).toHaveTextContent('Danke für die Beschreibung.');
      expect(within(dialog).queryByTestId('contribution-messages')).not.toBeInTheDocument();
      expect(apiMocks.myContributionMessages).not.toHaveBeenCalled();
    });
  });

  describe('keyboard focus of the reply field (#3391)', () => {
    const openReplyField = async () => {
      const user = userEvent.setup();
      renderView();
      await user.click(await screen.findByTestId('contribution-open-102'));
      const dialog = await screen.findByTestId('contribution-detail-dialog');
      await user.click(await within(dialog).findByRole('button', { name: 'Antworten' }));
      return { user, dialog };
    };
    const press = async (user: ReturnType<typeof userEvent.setup>, button: HTMLElement) => {
      button.focus();
      await user.keyboard('{Enter}');
    };

    it('returns to "Antworten" after canceling', async () => {
      const { user, dialog } = await openReplyField();

      await press(user, within(dialog).getByRole('button', { name: 'Abbrechen' }));

      expect(within(dialog).getByRole('button', { name: 'Antworten' })).toHaveFocus();
    });

    it.each([
      [true, 'Antworten'],
      [false, 'Nachrichten'],
    ])('returns to the section after sending (can reply: %s)', async (canReply, target) => {
      apiMocks.sendContributionReply.mockResolvedValue({ data: messageThread({ can_reply: canReply }) });
      const { user, dialog } = await openReplyField();
      await user.type(within(dialog).getByRole('textbox', { name: 'Antwort an die Moderation' }), 'Quelle folgt.');

      await press(user, within(dialog).getByTestId('contribution-message-send'));

      await waitFor(() => expect(canReply
        ? within(dialog).getByRole('button', { name: target })
        : within(dialog).getByRole('heading', { name: target })).toHaveFocus());
    });
  });

  describe('an unsent reply (#3390)', () => {
    const writeReply = async (text = 'Mein Entwurf') => {
      const user = userEvent.setup();
      renderView();
      await user.click(await screen.findByTestId('contribution-open-102'));
      const dialog = await screen.findByTestId('contribution-detail-dialog');
      await user.click(await within(dialog).findByRole('button', { name: 'Antworten' }));
      const field = within(dialog).getByRole('textbox', { name: 'Antwort an die Moderation' });
      await user.type(field, text);
      return { user, dialog, field };
    };
    const question = () => screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
    const questionGone = () => waitFor(() => expect(
      screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' }),
    ).not.toBeInTheDocument());
    const dialogGone = () => waitFor(() => expect(
      screen.queryByTestId('contribution-detail-dialog'),
    ).not.toBeInTheDocument());
    const below = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Abbrechen' });
    const closeButtons = (dialog: HTMLElement) => within(dialog).getAllByRole('button', { name: 'Schließen' });

    it('asks before "Abbrechen" below the field discards it, and returns to the field', async () => {
      const { user, dialog, field } = await writeReply();

      await user.click(below(dialog));
      await user.click(within(await question()).getByRole('button', { name: 'Weiter bearbeiten' }));
      await questionGone();
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
      await waitFor(() => expect(field).toHaveFocus());

      await user.click(below(dialog));
      await user.click(within(await question()).getByRole('button', { name: 'Verwerfen' }));
      await questionGone();
      expect(field).not.toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: 'Antworten' }));
      expect(within(dialog).getByRole('textbox', { name: 'Antwort an die Moderation' })).toHaveValue('');
      await user.click(below(dialog));
      await user.click(closeButtons(dialog)[1]);
      await dialogGone();
    });

    it.each(['', '   '])('closes a field holding "%s" at once', async (text) => {
      const { user, dialog, field } = await writeReply(text || ' {Backspace}');

      await user.click(below(dialog));

      expect(field).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();
    });

    it.each(['Escape', 'the close icon', '"Schließen"'])('asks before %s closes the dialog', async (way) => {
      const { user, dialog, field } = await writeReply();
      const leave = async (): Promise<void> => {
        if (way === 'Escape') await user.keyboard('{Escape}');
        else await user.click(closeButtons(dialog)[way === 'the close icon' ? 0 : 1]);
      };

      await leave();
      await question();
      // Escape inside the question closes only the question.
      await user.keyboard('{Escape}');
      await questionGone();
      expect(dialog).toBeInTheDocument();
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
      await waitFor(() => expect(field).toHaveFocus());

      await leave();
      await user.click(within(await question()).getByRole('button', { name: 'Verwerfen' }));
      await dialogGone();
    });

    it('keeps dialog and text on a click beside the dialog', async () => {
      const { user, field } = await writeReply();

      await user.click(document.querySelector('.MuiDialog-container') as HTMLElement);

      expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
    });

    it('closes on a click beside the dialog without text', async () => {
      const { user } = await writeReply('  ');

      await user.click(document.querySelector('.MuiDialog-container') as HTMLElement);

      await dialogGone();
    });

    it('asks before the library link leaves the dialog', async () => {
      const { user, dialog } = await writeReply();
      const link = within(dialog).getByTestId('contribution-open-library-entry');

      await user.click(link);
      await user.click(within(await question()).getByRole('button', { name: 'Weiter bearbeiten' }));
      await questionGone();
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);

      await user.click(link);
      await user.click(within(await question()).getByRole('button', { name: 'Verwerfen' }));
      await dialogGone();
      expect(screen.getByTestId('location')).toHaveTextContent('/app/crop-library?cropId=7');
    });

    it('asks before another contribution replaces the shown one', async () => {
      apiMocks.myContribution.mockResolvedValue({
        data: { ...PARTIAL_DETAIL, status: 'merged', merged_into: { id: 55, public_crop_label: 'Tomate (Roma)' } },
      });
      const { user, dialog, field } = await writeReply();

      await user.click(within(dialog).getByRole('button', { name: 'Zielvorschlag öffnen' }));

      await question();
      expect(apiMocks.myContribution).not.toHaveBeenCalledWith(55);
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
    });

    it('does not ask once the reply was sent', async () => {
      apiMocks.sendContributionReply.mockResolvedValue({ data: messageThread() });
      const { user, dialog, field } = await writeReply();

      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));
      await waitFor(() => expect(field).not.toBeInTheDocument());
      await user.click(closeButtons(dialog)[1]);

      await dialogGone();
    });

    it('keeps the text visible when sending fails because the contribution changed', async () => {
      apiMocks.sendContributionReply.mockRejectedValue(Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 409, data: { code: 'contribution_reply_not_available' } },
      }));
      const { user, dialog, field } = await writeReply();

      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));

      await waitFor(() => expect(apiMocks.myContributionMessages).toHaveBeenCalledTimes(2));
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
    });

    it('keeps the text visible when reloading the conversation fails', async () => {
      apiMocks.sendContributionReply.mockRejectedValue(Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 409, data: { code: 'contribution_reply_not_available' } },
      }));
      const { user, dialog, field } = await writeReply();
      apiMocks.myContributionMessages.mockRejectedValue(new Error('offline'));

      await user.click(within(dialog).getByRole('button', { name: 'Antwort senden' }));

      expect(await within(dialog).findByText('Die Nachrichten konnten nicht geladen werden.')).toBeInTheDocument();
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Mein Entwurf');
    });
  });

  it('shows a closed contribution filter chip and detail notice when an entry was withdrawn (#2598)', async () => {
    const closedContribution: CropLibraryContribution = {
      ...PENDING_CONTRIBUTION,
      id: 199,
      status: 'closed',
      can_withdraw: false,
      public_crop: { ...PENDING_CONTRIBUTION.public_crop, status: 'withdrawn' },
    };
    const closedDetail: CropLibraryContributionDetail = {
      ...PARTIAL_DETAIL,
      ...closedContribution,
      reviewer: null,
      reviewed_at: null,
      review_note: '',
      group_decisions: [],
    };
    apiMocks.myContributions.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        status_counts: { ...LIST_RESPONSE.status_counts, all: 1, pending: 0, partially_approved: 0, closed: 1 },
        results: [closedContribution],
      },
    });
    apiMocks.myContribution.mockResolvedValue({ data: closedDetail });
    apiMocks.myContributionMessages.mockResolvedValue({
      data: messageThread({
        contribution: 199,
        status: 'closed',
        entries: [],
        can_reply: false,
        reply_unavailable_reason: 'closed',
      }),
    });

    const user = userEvent.setup();
    renderView();

    await waitFor(() => expect(screen.getByTestId('contribution-row-199')).toBeInTheDocument());
    expect(screen.getByTestId('contributions-filter-closed')).toHaveTextContent('Geschlossen (1)');
    expect(within(screen.getByTestId('contribution-row-199')).getByText('Geschlossen')).toBeInTheDocument();

    await user.click(screen.getByTestId('contribution-open-199'));
    const dialog = await screen.findByTestId('contribution-detail-dialog');
    expect(within(dialog).getByTestId('contribution-detail-status')).toHaveTextContent('Geschlossen');
    expect(within(dialog).getByTestId('contribution-closed-notice')).toHaveTextContent(
      'Dieser Vorschlag wurde geschlossen, weil der Eintrag aus der Kulturbibliothek zurückgezogen wurde.',
    );
    expect(within(dialog).queryByTestId('contribution-detail-withdraw')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('contribution-open-library-entry')).not.toBeInTheDocument();
  });
});
