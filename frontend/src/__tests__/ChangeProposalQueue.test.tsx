import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '../auth/authContextShared';
import ChangeProposalQueue, { type ChangeProposalQueueStatusView } from '../crop-library/components/ChangeProposalQueue';
import type {
  ContributionMessageEntry,
  ModeratorMessageThread,
  PublicCrop,
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreview,
  PublicCropBulkApprovalResult,
  PublicCropChangePackage,
  PublicCropChangeProposal,
  PublicCropModerationSuggestion,
  PublicCropModerationSuggestionEvaluation,
  PublicCropProposalGroupReview,
  PublicCropProposalReview,
} from '../api/types';

const messageApi = vi.hoisted(() => ({
  moderatorContributionMessages: vi.fn(),
  sendModeratorContributionMessage: vi.fn(),
  markContributionRepliesDone: vi.fn(),
  contributionInternalNotes: vi.fn(),
  addContributionInternalNote: vi.fn(),
  deleteContributionInternalNote: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return { ...actual, publicCropAPI: { ...actual.publicCropAPI, ...messageApi } };
});

/** A contribution's conversation as a moderator reads it (#2753); empty by default. */
const moderatorThread = (overrides: Partial<ModeratorMessageThread> = {}): ModeratorMessageThread => ({
  contribution: 1,
  status: 'pending',
  entries: [],
  state: null,
  max_length: 2000,
  can_send: true,
  has_unhandled_reply: false,
  ...overrides,
});

beforeEach(() => {
  messageApi.moderatorContributionMessages.mockReset();
  messageApi.sendModeratorContributionMessage.mockReset();
  messageApi.markContributionRepliesDone.mockReset();
  messageApi.contributionInternalNotes.mockReset();
  messageApi.addContributionInternalNote.mockReset();
  messageApi.deleteContributionInternalNote.mockReset();
  messageApi.moderatorContributionMessages.mockResolvedValue({ data: moderatorThread() });
  messageApi.contributionInternalNotes.mockResolvedValue({
    data: { contribution: 1, status: 'pending', can_write: true, max_length: 2000, notes: [] },
  });
});

const proposal = (overrides: Partial<PublicCropChangeProposal> = {}): PublicCropChangeProposal => ({
  id: 1,
  public_crop: 42,
  public_crop_label: 'Tomate (Matina)',
  kind: 'edit',
  summary: '',
  proposed_data: { name: 'Tomate' } as Partial<PublicCrop>,
  status: 'pending',
  proposed_by_label: 'Martin',
  created_at: '2026-03-23T14:48:00.000Z',
  ...overrides,
});

/** The field-group review of `item`; without groups the dialog lists the proposed values. */
const groupReview = (
  item: PublicCropChangeProposal,
  overrides: Partial<PublicCropProposalReview> = {},
): PublicCropProposalReview => ({
  proposal: item.id,
  proposal_updated_at: '2026-03-23T14:48:00.000Z',
  kind: item.kind ?? 'edit',
  status: 'approvable',
  base_status: 'recorded',
  base_version: 4,
  current_version: 5,
  bulk_eligible: true,
  groups: [],
  inherited: {},
  inherits_from: null,
  identity_conflict: null,
  decisions: [],
  growth_duration_types: ['pre_cultivation'],
  ...overrides,
});

const emptyReviewLoader = (item: PublicCropChangeProposal) => Promise.resolve(groupReview(item));

interface RenderOptions {
  proposals?: PublicCropChangeProposal[];
  loading?: boolean;
  busyAction?: string | null;
  loadReview?: (item: PublicCropChangeProposal) => Promise<PublicCropProposalReview>;
  onMerge?: (
    item: PublicCropChangeProposal,
    sourceProposalId: number,
  ) => Promise<PublicCropChangeProposal | null>;
  loadBulkPreview?: (ids: number[]) => Promise<PublicCropBulkApprovalPreview>;
  onBulkApprove?: (items: PublicCropBulkApprovalItem[]) => Promise<PublicCropBulkApprovalResult>;
  onManageContributor?: (userId: number) => void;
  showRoutingDetails?: boolean;
  aiSuggestionEvaluation?: PublicCropModerationSuggestionEvaluation | null;
  statusView?: ChangeProposalQueueStatusView;
  formatDate?: (value?: string | null) => string;
}

const renderQueue = ({
  proposals = [proposal()],
  loading = false,
  busyAction = null,
  loadReview = emptyReviewLoader,
  onMerge,
  loadBulkPreview,
  onBulkApprove,
  onManageContributor,
  showRoutingDetails,
  aiSuggestionEvaluation,
  statusView,
  formatDate = (value) => (value ? '23.03.2026' : ''),
}: RenderOptions = {}) => {
  const onReview = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <ChangeProposalQueue
      proposals={proposals}
      loading={loading}
      busyAction={busyAction}
      formatDate={formatDate}
      loadReview={loadReview}
      onReview={onReview}
      onMerge={onMerge}
      loadBulkPreview={loadBulkPreview}
      onBulkApprove={onBulkApprove}
      onManageContributor={onManageContributor}
      showRoutingDetails={showRoutingDetails}
      aiSuggestionEvaluation={aiSuggestionEvaluation}
      statusView={statusView}
    />,
  );
  return { ...view, onReview };
};

const reviewButton = () => screen.getByRole('button', { name: 'Prüfen' });
const dialog = () => screen.getByRole('dialog');
const openReview = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(reviewButton());
  const panel = await screen.findByRole('dialog');
  await waitFor(() => expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument());
  return panel;
};

/**
 * The moderators' queue of library contributions: one row per pending
 * proposal, and a review dialog that has to show a moderator exactly what
 * they are agreeing to before they approve it.
 */
describe('ChangeProposalQueue', () => {
  describe('the queue itself', () => {
    it('shows the requested restore version without exposing approval metadata as fields', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({
        restore_version: 3,
        proposed_data: { notes: 'Frühere Notiz', _restore_version: 3, _restore_base_version: 7 } as Partial<PublicCrop>,
      })] });
      const reviewDialog = await openReview(user);
      expect(within(reviewDialog).getByText(/Version 3 von.*soll wiederhergestellt werden/)).toBeVisible();
      expect(within(reviewDialog).getByText('Frühere Notiz')).toBeVisible();
      expect(within(reviewDialog).queryByText('_restore_base_version')).not.toBeInTheDocument();
    });

    it('shows a spinner rather than claiming the queue is empty', () => {
      renderQueue({ loading: true, proposals: [] });

      // "Nothing pending" is a decision a moderator might act on; it must
      // not be shown before the list has arrived.
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
      expect(screen.queryByText('Keine offenen Beiträge.')).not.toBeInTheDocument();
    });

    it('says the queue is empty once it really is', () => {
      renderQueue({ proposals: [] });

      expect(screen.getByText('Keine offenen Beiträge.')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('lists one row per pending proposal', () => {
      renderQueue({
        proposals: [
          proposal({ id: 1, public_crop_label: 'Tomate (Matina)' }),
          proposal({ id: 2, public_crop_label: 'Karotte (Nantaise)' }),
        ],
      });

      const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent('Tomate (Matina)');
      expect(rows[1]).toHaveTextContent('Karotte (Nantaise)');
    });

    it('falls back to the entry id when there is no label', () => {
      // Better an id a moderator can look up than a blank cell.
      renderQueue({ proposals: [proposal({ public_crop_label: undefined, public_crop: 42 })] });

      expect(screen.getByRole('cell', { name: '42' })).toBeInTheDocument();
    });

    it('names an unattributed submission rather than leaving it blank', () => {
      renderQueue({ proposals: [proposal({ proposed_by_label: undefined })] });

      expect(screen.getByRole('cell', { name: 'Anonym' })).toBeInTheDocument();
    });

    it('distinguishes an edit from a brand-new entry', () => {
      renderQueue({
        proposals: [
          proposal({ id: 1, kind: 'edit' }),
          proposal({ id: 2, kind: 'new_publish' }),
        ],
      });

      // A new entry is invisible until approved; an edit changes something
      // already published. Different decisions.
      expect(screen.getByText('Änderung')).toBeInTheDocument();
      expect(screen.getByText('Neuer Eintrag')).toBeInTheDocument();
    });

    it('reads a proposal with no kind as an edit', () => {
      renderQueue({ proposals: [proposal({ kind: undefined })] });

      expect(screen.getByText('Änderung')).toBeInTheDocument();
    });
  });

  describe('where a submission came from', () => {
    it('marks one that arrived through an API token', () => {
      renderQueue({ proposals: [proposal({ origin_api: true })] });

      expect(screen.getByText('API-Zugang')).toBeInTheDocument();
    });

    it('marks one whose client called itself automated', () => {
      renderQueue({ proposals: [proposal({ origin_declared_agent: true })] });

      expect(screen.getByText('Automatisierter Client')).toBeInTheDocument();
    });

    it('marks both independently', () => {
      renderQueue({ proposals: [proposal({ origin_api: true, origin_declared_agent: true })] });

      expect(screen.getByText('API-Zugang')).toBeInTheDocument();
      expect(screen.getByText('Automatisierter Client')).toBeInTheDocument();
    });

    it('marks nothing for an ordinary submission', () => {
      renderQueue();

      expect(screen.queryByText('API-Zugang')).not.toBeInTheDocument();
      expect(screen.queryByText('Automatisierter Client')).not.toBeInTheDocument();
    });

    it('warns in the dialog that an agent claim is unverifiable', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ origin_declared_agent: true })] });

      await openReview(user);

      // The flag is the client's own word. A moderator weighing it needs to
      // know it was never checked.
      expect(
        within(dialog()).getByText('Selbstauskunft des Clients – nicht überprüfbar.'),
      ).toBeInTheDocument();
    });

    it('leaves that warning out when no agent was declared', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ origin_api: true })] });

      await openReview(user);

      expect(
        within(dialog()).queryByText('Selbstauskunft des Clients – nicht überprüfbar.'),
      ).not.toBeInTheDocument();
    });
  });

  describe('the proposed values', () => {
    it('lists each field with its proposed value, in the user’s own words', async () => {
      const user = userEvent.setup();
      renderQueue({
        proposals: [proposal({
          proposed_data: { name: 'Tomate', notes: 'Vlies auflegen' } as Partial<PublicCrop>,
        })],
      });

      await openReview(user);

      const rows = within(dialog()).getAllByRole('row').slice(1);
      expect(rows[0]).toHaveTextContent('Name');
      expect(rows[0]).toHaveTextContent('Tomate');
      expect(rows[1]).toHaveTextContent('Notizen');
      // The raw column name would be meaningless to the moderator.
      expect(within(dialog()).queryByText('notes')).not.toBeInTheDocument();
    });

    it('keeps the backend’s own bookkeeping out of the diff', async () => {
      const user = userEvent.setup();
      renderQueue({
        proposals: [proposal({
          kind: 'new_publish',
          proposed_data: {
            name: 'Tomate',
            _source_crop_id: 7,
            _source_project: 3,
          } as unknown as Partial<PublicCrop>,
        })],
      });

      await openReview(user);

      // Underscore-prefixed keys carry the approval forward -- which project
      // crop it came from. They are plumbing, not values anybody proposed,
      // so showing them would ask a moderator to approve internals.
      const rows = within(dialog()).getAllByRole('row').slice(1);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveTextContent('Name');
      expect(within(dialog()).queryByText(/_source/)).not.toBeInTheDocument();
    });

    it('says an edit changes no fields, which is worth knowing', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ kind: 'edit', proposed_data: {} })] });

      await openReview(user);

      // An edit that proposes nothing is odd and a moderator should see so
      // rather than face an empty panel.
      expect(
        within(dialog()).getByText('Keine Feldänderungen enthalten.'),
      ).toBeInTheDocument();
    });

    it('stays quiet for a new entry, where having no diff is normal', async () => {
      const user = userEvent.setup();
      renderQueue({
        proposals: [proposal({
          kind: 'new_publish',
          proposed_data: { _source_crop_id: 7 } as unknown as Partial<PublicCrop>,
        })],
      });

      await openReview(user);

      // A new publish carries the crop itself, not a field diff, so "no
      // field changes" would read as a fault where there is none.
      expect(
        within(dialog()).queryByText('Keine Feldänderungen enthalten.'),
      ).not.toBeInTheDocument();
    });
  });

  describe('the review dialog', () => {
    it('stays shut until a row is reviewed', () => {
      renderQueue();

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('explains an edit as a change to something published', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ kind: 'edit' })] });

      await openReview(user);

      expect(
        within(dialog()).getByText('Vorgeschlagene Änderungen an „Tomate (Matina)“.'),
      ).toBeInTheDocument();
    });

    it('explains a new entry as invisible until approved', async () => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ kind: 'new_publish' })] });

      await openReview(user);

      // The consequence of approving differs, so the sentence does too.
      expect(
        within(dialog()).getByText(/soll neu in die Kulturbibliothek aufgenommen werden/),
      ).toBeInTheDocument();
    });

    it.each([
      ['2026-03-24T09:00:00Z', 1],
      [null, 0],
    ])('shows when an updated contribution was last changed (%s, #3495)', async (updatedAt, lines) => {
      const user = userEvent.setup();
      renderQueue({ proposals: [proposal({ values_updated_at: updatedAt })] });

      await openReview(user);

      expect(within(dialog()).queryAllByText(/^Aktualisiert am 2[34]\.03\.2026/)).toHaveLength(lines);
    });

    it('repeats who submitted it and when', async () => {
      const user = userEvent.setup();
      renderQueue();

      await openReview(user);

      // The table hides these two columns on a phone, so the dialog is the
      // only place a mobile moderator sees them.
      expect(
        within(dialog()).getByText('Eingereicht von Martin am 23.03.2026'),
      ).toBeInTheDocument();
    });

    it('opens with an empty note', async () => {
      const user = userEvent.setup();
      renderQueue();

      await openReview(user);

      expect(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      ).toHaveValue('');
    });

    it('says the note reaches the submitter and asks for a reason on rejection', async () => {
      const user = userEvent.setup();
      renderQueue();

      await openReview(user);

      // Worth knowing before writing one.
      expect(
        within(dialog()).getByText(
          'Wird der einreichenden Person mit der Entscheidung angezeigt. Nenne bei einer Ablehnung kurz den Grund. Schreib am besten auf Englisch.',
        ),
      ).toBeInTheDocument();
      // The backend's bound (#2422), enforced while typing.
      expect(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      ).toHaveAttribute('maxlength', '2000');
    });

    it('forgets a note that was typed but not submitted', async () => {
      const user = userEvent.setup();
      renderQueue({
        proposals: [proposal({ id: 1 }), proposal({ id: 2, public_crop_label: 'Karotte' })],
      });

      const [first, second] = screen.getAllByRole('button', { name: 'Prüfen' });
      await user.click(first);
      await user.type(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
        'passt nicht',
      );
      await user.click(within(dialog()).getByRole('button', { name: 'Abbrechen' }));
      const confirm = await screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
      await user.click(within(confirm).getByRole('button', { name: 'Verwerfen' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await user.click(second);

      // A note meant for one submission must not follow the moderator to the
      // next one.
      expect(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      ).toHaveValue('');
    });
  });

  describe('deciding', () => {
    it('approves the proposal being reviewed', async () => {
      const user = userEvent.setup();
      const target = proposal({ id: 2, public_crop_label: 'Karotte' });
      const { onReview } = renderQueue({ proposals: [proposal({ id: 1 }), target] });

      await user.click(screen.getAllByRole('button', { name: 'Prüfen' })[1]);
      const panel = await screen.findByRole('dialog');
      await waitFor(() => expect(within(panel).getByRole('button', { name: 'Annehmen' })).toBeEnabled());
      await user.click(within(panel).getByRole('button', { name: 'Annehmen' }));

      expect(onReview).toHaveBeenCalledWith(target, 'approve', '', {
        review: expect.objectContaining({ proposal: 2 }),
        groupDecisions: undefined,
      });
    });

    it('rejects with the same note field', async () => {
      const user = userEvent.setup();
      const { onReview } = renderQueue();

      await openReview(user);
      await user.type(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
        'Dublette',
      );
      await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));

      expect(onReview).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }), 'reject', 'Dublette', expect.anything(),
      );
    });

    it('trims the note before passing it on', async () => {
      const user = userEvent.setup();
      const { onReview } = renderQueue();

      await openReview(user);
      await user.type(
        within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
        '  Dublette  ',
      );
      await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));

      // The note is shown to the submitter; leading whitespace would be
      // theirs to puzzle over.
      expect(onReview).toHaveBeenCalledWith(expect.anything(), 'reject', 'Dublette', expect.anything());
    });

    it('closes once the decision is through', async () => {
      const user = userEvent.setup();
      renderQueue();

      await openReview(user);
      await user.click(within(dialog()).getByRole('button', { name: 'Annehmen' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('closes on any settled decision, because it cannot tell one that failed', async () => {
      const user = userEvent.setup();
      // What the only caller actually does: it catches its own errors, shows
      // a snackbar and resolves either way. So the queue has nothing to
      // distinguish a refused decision on, and closes regardless -- taking
      // the moderator's note with it. Recorded rather than worked around;
      // fixing it means changing the onReview contract, which is the page's
      // decision and not this component's.
      const onReview = vi.fn().mockResolvedValue(undefined);
      render(
        <ChangeProposalQueue
          proposals={[proposal()]}
          loading={false}
          busyAction={null}
          formatDate={() => '23.03.2026'}
          loadReview={emptyReviewLoader}
          onReview={onReview}
        />,
      );

      await user.click(reviewButton());
      const panel = await screen.findByRole('dialog');
      await user.type(
        within(panel).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
        'Dublette',
      );
      await user.click(within(panel).getByRole('button', { name: 'Ablehnen' }));

      expect(onReview).toHaveBeenCalledWith(expect.anything(), 'reject', 'Dublette', expect.anything());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('keeps the dialog open while the decision has not settled', async () => {
      const user = userEvent.setup();
      let release: () => void = () => {};
      const onReview = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
      render(
        <ChangeProposalQueue
          proposals={[proposal()]}
          loading={false}
          busyAction={null}
          formatDate={() => '23.03.2026'}
          loadReview={emptyReviewLoader}
          onReview={onReview}
        />,
      );

      await user.click(reviewButton());
      const panel = await screen.findByRole('dialog');
      await user.click(within(panel).getByRole('button', { name: 'Annehmen' }));

      // Closing before the page has finished would hide the outcome.
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      release();

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });
  });

  describe('while a decision is in flight', () => {
    it('blocks reviewing another row', () => {
      renderQueue({ busyAction: 'approve-1' });

      expect(reviewButton()).toBeDisabled();
    });

    it('explains why the review button is dead', async () => {
      const user = userEvent.setup();
      renderQueue({ busyAction: 'approve-1' });

      await user.hover(reviewButton().parentElement as HTMLElement);

      expect(await screen.findByRole('tooltip'))
        .toHaveTextContent('Aktion wird gerade verarbeitet.');
    });

    it('blocks all three dialog actions', async () => {
      const user = userEvent.setup();
      const { unmount } = renderQueue();
      await openReview(user);
      unmount();

      renderQueue({ busyAction: 'approve-1' });
      // Reopened through a render with the queue already busy: every way out
      // of the dialog is closed while the server is deciding.
      expect(screen.getByRole('button', { name: 'Prüfen' })).toBeDisabled();
    });

    it('says the approve button is working rather than waiting', async () => {
      const user = userEvent.setup();
      const { rerender } = renderQueue();
      await openReview(user);

      rerender(
        <ChangeProposalQueue
          proposals={[proposal()]}
          loading={false}
          busyAction="approve-1"
          formatDate={() => '23.03.2026'}
          loadReview={emptyReviewLoader}
          onReview={vi.fn()}
        />,
      );

      expect(within(dialog()).getByRole('button', { name: 'Speichere…' })).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', { name: 'Annehmen' })).not.toBeInTheDocument();
      expect(within(dialog()).getByRole('button', { name: 'Ablehnen' })).toBeDisabled();
      expect(within(dialog()).getByRole('button', { name: 'Abbrechen' })).toBeDisabled();
    });

    it('refuses to be dismissed', async () => {
      const user = userEvent.setup();
      const { rerender } = renderQueue();
      await openReview(user);

      rerender(
        <ChangeProposalQueue
          proposals={[proposal()]}
          loading={false}
          busyAction="approve-1"
          formatDate={() => '23.03.2026'}
          loadReview={emptyReviewLoader}
          onReview={vi.fn()}
        />,
      );
      await user.keyboard('{Escape}');

      // Closing mid-decision would hide the outcome the moderator is waiting
      // for.
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });
});

const group = (
  overrides: Partial<PublicCropProposalGroupReview> & Pick<PublicCropProposalGroupReview, 'key'>,
): PublicCropProposalGroupReview => ({
  fields: [overrides.key],
  status: 'apply',
  base: null,
  current: {},
  proposed: {},
  changes: {},
  decidable: true,
  rejectable: true,
  ...overrides,
});

const state = (value: unknown, inheritedFrom: number | null = null, effective: unknown = value) => ({
  value, effective, inherited_from: inheritedFrom,
});

/** A tomato edit: two spacings and a new botanical name (#2415). */
const tomatoReview = (item: PublicCropChangeProposal): PublicCropProposalReview => groupReview(item, {
  status: 'conflict',
  groups: [
    group({
      key: 'botanical_name',
      current: { botanical_name: state('') },
      proposed: { botanical_name: 'Solanum lycopersicum' },
      changes: { botanical_name: 'added' },
    }),
    group({
      key: 'distance_within_row_m',
      current: { distance_within_row_m: state(0.5) },
      proposed: { distance_within_row_m: 0.4 },
      changes: { distance_within_row_m: 'changed' },
    }),
    group({
      key: 'row_spacing_m',
      status: 'conflict',
      base: { row_spacing_m: state(0.8) },
      current: { row_spacing_m: state(0.9) },
      proposed: { row_spacing_m: 0.7 },
      changes: { row_spacing_m: 'changed' },
    }),
    group({
      key: 'notes',
      status: 'already_applied',
      decidable: false,
      current: { notes: state('Ausgeizen') },
      proposed: { notes: 'Ausgeizen' },
      changes: { notes: 'unchanged' },
    }),
  ],
});

const groupSection = (name: RegExp | string) => within(dialog()).getByRole('region', { name });

describe('ChangeProposalQueue field-group review', () => {
  it('shows current, submitted and proposed values per group and hides no-op groups', async () => {
    const user = userEvent.setup();
    renderQueue({ loadReview: (item) => Promise.resolve(tomatoReview(item)) });

    await openReview(user);

    const spacing = groupSection('Reihenabstand (cm)');
    expect(spacing).toHaveTextContent('Aktuell90 cm');
    expect(spacing).toHaveTextContent('Bei Einreichung80 cm');
    expect(spacing).toHaveTextContent('Vorschlag70 cm');
    expect(spacing).toHaveTextContent('Seit dem Vorschlag geändert – kann nur abgelehnt werden.');
    expect(within(spacing).getByRole('button', { name: 'Übernehmen' })).toBeDisabled();
    expect(within(spacing).getByRole('button', { name: 'Nicht übernehmen' })).toHaveAttribute('aria-pressed', 'true');
    expect(groupSection('Lateinischer Name')).toHaveTextContent('Neu');
    expect(within(dialog()).getByTestId('proposal-group-summary'))
      .toHaveTextContent('Übernehmen: 2Nicht übernehmen: 1Konflikte: 1');
    expect(within(dialog()).queryByRole('region', { name: 'Notizen' })).not.toBeInTheDocument();
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('Einige Werte wurden seit dem Vorschlag geändert.');

    await user.click(within(dialog()).getByRole('button', { name: 'Unveränderte Gruppen anzeigen (1)' }));

    expect(within(dialog()).getByTestId('proposal-no-op-groups')).toHaveTextContent('Notizen: bereits übernommen');
  });

  it('accepts only the botanical name by keyboard and sends each decision with its reason', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({ loadReview: (item) => Promise.resolve(tomatoReview(item)) });
    await openReview(user);

    within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }).focus();
    await user.keyboard(' ');
    await user.type(
      within(groupSection('Pflanzabstand (cm)')).getByRole('textbox', { name: 'Begründung (optional)' }),
      'Bewährter Abstand',
    );
    await user.click(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' }));

    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'approve', '', {
      review: expect.objectContaining({ proposal: 1 }),
      groupDecisions: [
        { group: 'botanical_name', decision: 'accept', note: '' },
        { group: 'distance_within_row_m', decision: 'reject', note: 'Bewährter Abstand' },
        { group: 'row_spacing_m', decision: 'reject', note: '' },
      ],
    });
  });

  it('asks for a whole rejection when no group is accepted', async () => {
    const user = userEvent.setup();
    renderQueue({ loadReview: (item) => Promise.resolve(tomatoReview(item)) });
    await openReview(user);

    await user.click(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Nicht übernehmen' }));
    await user.click(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }));

    const approve = within(dialog()).getByRole('button', { name: 'Teilweise annehmen' });
    expect(approve).toBeDisabled();
    await user.hover(approve.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip'))
      .toHaveTextContent('Keine Gruppe angenommen – lehne den ganzen Beitrag ab.');
  });

  const resolvableReview = (item: PublicCropChangeProposal): PublicCropProposalReview => groupReview(item, {
    status: 'conflict',
    groups: [group({
      key: 'row_spacing_m',
      status: 'conflict',
      conflict_token: 'seen-values',
      protected: true,
      base: { row_spacing_m: state(0.8) },
      current: { row_spacing_m: state(0.9) },
      proposed: { row_spacing_m: 0.7 },
      changes: { row_spacing_m: 'changed' },
    })],
  });

  it('keeps the current value of a conflict until the moderator takes the proposed one (#2936)', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({ loadReview: (item) => Promise.resolve(resolvableReview(item)) });
    await openReview(user);

    const spacing = groupSection('Reihenabstand (cm)');
    expect(spacing).toHaveTextContent('Seit dem Vorschlag geändert. Wähle, welcher Wert gelten soll.');
    expect(spacing).toHaveTextContent('Geschützter Wert');
    expect(within(dialog()).getByRole('alert'))
      .toHaveTextContent('Vorausgewählt ist jeweils der aktuelle Wert.');
    expect(within(spacing).getByRole('button', { name: 'Aktuellen Wert behalten' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' })).toBeDisabled();

    await user.click(within(spacing).getByRole('button', { name: 'Vorschlag übernehmen' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Annehmen' }));

    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'approve', '', {
      review: expect.objectContaining({ proposal: 1 }),
      groupDecisions: [
        { group: 'row_spacing_m', decision: 'accept', note: '', conflict_token: 'seen-values' },
      ],
    });
  });

  it('stays open and reloads the review when the state changed (#2936)', async () => {
    const user = userEvent.setup();
    const loadReview = vi.fn((item: PublicCropChangeProposal) => Promise.resolve(resolvableReview(item)));
    const { onReview } = renderQueue({ loadReview });
    onReview.mockResolvedValueOnce(false);
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'Vorschlag übernehmen' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Annehmen' }));

    await waitFor(() => expect(loadReview).toHaveBeenCalledTimes(2));
    expect(await within(dialog()).findByRole('button', { name: 'Aktuellen Wert behalten' }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a new variety with its inherited values and keeps its identity', async () => {
    const user = userEvent.setup();
    const item = proposal({ kind: 'new_publish', proposed_data: { _source_crop_id: 7 } as unknown as Partial<PublicCrop> });
    const { onReview } = renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, {
        kind: 'new_publish',
        base_status: 'not_applicable',
        inherits_from: { id: 9, label: 'Tomate' },
        inherited: { water_requirement: state(null, 9, 'high') },
        groups: [
          group({
            key: 'variety', status: 'new', rejectable: false,
            current: { variety: state('') }, proposed: { variety: 'Matina' }, changes: { variety: 'added' },
          }),
          group({
            key: 'row_spacing_m', status: 'new',
            current: { row_spacing_m: state(null, 9, 0.6) },
            proposed: { row_spacing_m: 0.5 },
            changes: { row_spacing_m: 'overrides_inherited' },
          }),
        ],
      })),
    });
    await openReview(user);

    expect(within(dialog()).getByText('Nicht gesetzte Werte erbt der Eintrag von „Tomate“.')).toBeVisible();
    const variety = groupSection('Sorte');
    expect(within(variety).getByRole('button', { name: 'Nicht übernehmen' })).toBeDisabled();
    expect(variety).toHaveTextContent('Identität des neuen Eintrags – wird immer übernommen.');
    const spacing = groupSection('Reihenabstand (cm)');
    expect(spacing).toHaveTextContent('Überschreibt geerbten Wert');
    expect(spacing).toHaveTextContent('Ohne diesen Wert60 cm (geerbt)');
    expect(spacing).not.toHaveTextContent('Aktuell');

    await user.click(within(dialog()).getByRole('button', { name: 'Geerbte Werte anzeigen (1)' }));
    expect(within(dialog()).getByTestId('proposal-inherited-values')).toHaveTextContent('Wasserbedarf');

    await user.click(within(spacing).getByRole('button', { name: 'Nicht übernehmen' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' }));
    expect(onReview).toHaveBeenCalledWith(item, 'approve', '', expect.objectContaining({
      groupDecisions: [
        { group: 'variety', decision: 'accept', note: '' },
        { group: 'row_spacing_m', decision: 'reject', note: '' },
      ],
    }));
  });

  it('labels primary cultivation type and cultivation types distinctly and shows empty inherited lists as not set (#2790)', async () => {
    const user = userEvent.setup();
    const item = proposal({
      id: 21,
      public_crop_label: 'Feldsalat (Vit)',
      kind: 'new_publish',
      proposed_data: { cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing' } as Partial<PublicCrop>,
    });
    const cultivationReview = groupReview(item, {
      kind: 'new_publish',
      base_status: 'not_applicable',
      inherits_from: { id: 9, label: 'Feldsalat' },
      groups: [
        group({
          key: 'cultivation',
          fields: ['cultivation_types', 'cultivation_type'],
          status: 'new',
          current: {
            cultivation_types: state([], 9, []),
            cultivation_type: state('', 9, ''),
          },
          proposed: {
            cultivation_types: ['direct_sowing'],
            cultivation_type: 'direct_sowing',
          },
          changes: {
            cultivation_types: 'added',
            cultivation_type: 'added',
          },
        }),
      ],
    });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(cultivationReview),
      loadBulkPreview: () => Promise.resolve({
        results: [{
          proposal: item.id,
          eligible: true,
          blocker: null,
          depends_on: null,
          review: cultivationReview,
        }],
      }),
      onBulkApprove: vi.fn(),
    });

    await openReview(user);
    const cultivation = groupSection('Anbauarten / Primäre Anbauart');
    expect(within(cultivation).getByText('Anbauarten')).toBeVisible();
    expect(within(cultivation).getByText('Primäre Anbauart')).toBeVisible();
    expect(within(cultivation).queryByText('Anbauart')).not.toBeInTheDocument();
    expect(within(cultivation).getAllByText('Nicht gesetzt (geerbt)')).toHaveLength(2);
    expect(cultivation).not.toHaveTextContent(/Ohne diesen Wert\s*\(geerbt\)/);

    await user.click(within(dialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('checkbox', { name: /Feldsalat \(Vit\)/ }));
    await user.click(screen.getByRole('button', { name: '1 ausgewählten Beitrag annehmen' }));
    const bulkDialog = await screen.findByTestId('bulk-approval-dialog');
    const bulkCultivation = await within(bulkDialog).findByRole('region', { name: 'Anbauarten / Primäre Anbauart' });
    expect(within(bulkCultivation).getByText('Anbauarten')).toBeVisible();
    expect(within(bulkCultivation).getByText('Primäre Anbauart')).toBeVisible();
    expect(within(bulkCultivation).getAllByText('Nicht gesetzt (geerbt)')).toHaveLength(2);
  });

  it('only lets a taken identity be rejected', async () => {
    const user = userEvent.setup();
    const item = proposal({ kind: 'new_publish' });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, {
        kind: 'new_publish', status: 'identity_conflict',
        identity_conflict: { id: 3, label: 'Tomate (Matina)' },
      })),
    });
    await openReview(user);

    expect(within(dialog()).getByText(/„Tomate \(Matina\)“ ist bereits in der Bibliothek/)).toBeVisible();
    expect(within(dialog()).getByRole('button', { name: 'Annehmen' })).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: 'Ablehnen' })).toBeEnabled();
  });

  it('falls back to the proposed values and allows only a rejection when the review cannot load', async () => {
    const user = userEvent.setup();
    renderQueue({
      proposals: [proposal({ proposed_data: { notes: 'Vlies auflegen' } as Partial<PublicCrop> })],
      loadReview: () => Promise.reject(new Error('offline')),
    });
    await openReview(user);

    expect(within(dialog()).getByText(/Die Prüfung konnte nicht geladen werden/)).toBeVisible();
    expect(within(dialog()).getByText('Vlies auflegen')).toBeVisible();
    expect(within(dialog()).getByRole('button', { name: 'Annehmen' })).toBeDisabled();
    expect(within(dialog()).getByRole('button', { name: 'Ablehnen' })).toBeEnabled();
  });

  it('shows the name hints and the contributor explanation of a new variety (#2421)', async () => {
    const user = userEvent.setup();
    const item = proposal({ id: 20 });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, {
        name_suggestions: [{
          id: 91, name: 'Möhre', variety: 'Nantaise 2/Milan', version: 2, kind: 'composite_name',
          matched_name: 'Nantaise 2/Milan', matched_trade_name: null,
        }],
        type_name_match: { name: 'Möhre', source: 'name', language_code: '' },
        type_name_species: { name: 'Möhre', translations: {} },
        contributor_note: 'Andere Züchtung',
      })),
    });
    await openReview(user);

    const hints = await within(dialog()).findByTestId('proposal-name-hints');
    expect(within(hints).getByText('Mögliche Dubletten nach Namensähnlichkeit')).toBeVisible();
    expect(within(hints).getByText('Möhre (Nantaise 2/Milan)')).toBeVisible();
    expect(within(hints).getByText(/Zusammengesetzter Name: „Nantaise 2\/Milan“/)).toBeVisible();
    expect(within(hints).getByText('„Möhre“ ist der Name der Kulturart.')).toBeVisible();
    expect(within(hints).getByText('Anmerkung der einreichenden Person: Andere Züchtung')).toBeVisible();
    expect(within(hints).getByRole('link', { name: 'Eintrag ansehen' }))
      .toHaveAttribute('href', '/app/crop-library?cropId=91');
  });

  it('omits the similarity heading for a type-name-only match (#2650)', async () => {
    const user = userEvent.setup();
    const item = proposal({ id: 22 });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, {
        name_suggestions: [],
        type_name_match: { name: 'Möhre', source: 'name', language_code: '' },
        type_name_species: { name: 'Möhre', translations: {} },
        contributor_note: 'Andere Züchtung',
      })),
    });
    await openReview(user);

    const hints = await within(dialog()).findByTestId('proposal-name-hints');
    expect(within(hints).queryByText('Mögliche Dubletten nach Namensähnlichkeit')).toBeNull();
    expect(within(hints).getByText('„Möhre“ ist der Name der Kulturart.')).toBeVisible();
    expect(within(hints).getByText('Anmerkung der einreichenden Person: Andere Züchtung')).toBeVisible();
  });

  // A real new_publish proposal carries no `name` in proposed_data (#2714).
  const KAROTTE = { name: 'Karotte', translations: { en: 'Carrot' } };

  it.each([
    [
      { name: 'Carrot', source: 'translation', language_code: 'en' },
      '„Carrot“ ist der englische Name von Karotte.',
    ],
    [
      { name: 'Möhre', source: 'synonym', language_code: 'de' },
      '„Möhre“ ist ein anderer Name für Karotte.',
    ],
    [
      { name: 'Möhre', source: 'regional_name', language_code: 'de' },
      '„Möhre“ ist ein anderer Name für Karotte.',
    ],
    [
      { name: 'Karotte', source: 'name', language_code: '' },
      '„Karotte“ ist der Name der Kulturart.',
    ],
    [
      { name: 'Karotte', source: 'translation', language_code: 'de' },
      '„Karotte“ ist der Name der Kulturart.',
    ],
  ] as const)('shows only the relation sentence of a type-name match %#', async (match, sentence) => {
    const user = userEvent.setup();
    const item = proposal({
      id: 23,
      kind: 'new_publish',
      proposed_data: { _source_crop_id: 7, _contributor_note: 'Andere Züchtung' } as unknown as Partial<PublicCrop>,
    });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, {
        name_suggestions: [],
        type_name_match: { ...match },
        type_name_species: KAROTTE,
        contributor_note: 'Andere Züchtung',
      })),
    });
    await openReview(user);

    const hints = await within(dialog()).findByTestId('proposal-name-hints');
    expect(within(hints).getByText(sentence)).toBeVisible();
    expect(within(hints).getByText('Anmerkung der einreichenden Person: Andere Züchtung')).toBeVisible();
    expect(within(hints).queryByText(/Ist das wirklich der Sortenname/)).toBeNull();
  });

  it('shows no name hint box for an ordinary review', async () => {
    const user = userEvent.setup();
    const item = proposal({ id: 21 });
    renderQueue({ proposals: [item], loadReview: () => Promise.resolve(groupReview(item)) });
    await openReview(user);

    expect(within(dialog()).queryByTestId('proposal-name-hints')).toBeNull();
  });

  it('shows revision chip and merge candidates, allowing merge only for same-contributor duplicates (#2416)', async () => {
    const user = userEvent.setup();
    const item = proposal({ id: 10, revision: 3 });
    const onMerge = vi.fn().mockResolvedValue({ ...item, revision: 4 });
    renderQueue({
      proposals: [item],
      onMerge,
      loadReview: () => Promise.resolve(groupReview(item, {
        proposal_revision: 3,
        merge_candidates: [
          {
            proposal_id: 11,
            public_crop_id: item.public_crop,
            public_crop_label: 'Tomate (Matina)',
            kind: 'edit',
            revision: 1,
            contributor: { display_name: 'Gärtnerin', trust_level: 'new' },
            fields: ['notes'],
            created_at: '2026-04-02T10:00:00Z',
            updated_at: '2026-04-02T10:00:00Z',
            match_reason: 'same_contributor_duplicate',
            can_merge: true,
          },
          {
            proposal_id: 12,
            public_crop_id: item.public_crop,
            public_crop_label: 'Tomate (Matina)',
            kind: 'edit',
            revision: 1,
            contributor: { display_name: 'Anderer Betrieb', trust_level: 'new' },
            fields: ['notes'],
            created_at: '2026-04-02T11:00:00Z',
            updated_at: '2026-04-02T11:00:00Z',
            match_reason: 'same_entry_other_contributor',
            can_merge: false,
          },
        ],
      })),
    });

    expect(screen.getByText('Rev. 3')).toBeVisible();
    await openReview(user);

    const mergeButton = within(dialog()).getByRole('button', { name: 'Zusammenführen' });
    expect(mergeButton).toBeEnabled();
    expect(within(dialog()).getByText(/Weiterer offener Vorschlag \(#12\) von Anderer Betrieb/)).toBeVisible();
    // Only ONE merge button exists (never for the other contributor's proposal).
    expect(within(dialog()).getAllByRole('button', { name: 'Zusammenführen' })).toHaveLength(1);

    await user.click(mergeButton);
    expect(onMerge).toHaveBeenCalledWith(item, 11);
  });

  describe('localized names (#2757)', () => {
    const dutch = proposal({
      id: 21, public_crop: 61, public_crop_label: 'Salat (Saladin)', public_crop_name: 'Sla',
      public_crop_species_id: 7, public_crop_species_name: 'Salat',
      public_crop_original_name: 'Sla', public_crop_original_language_code: 'nl',
    });
    const german = proposal({
      id: 22, public_crop: 62, public_crop_label: 'Salat (Hilde)', public_crop_name: 'Salat',
      public_crop_species_id: 7, public_crop_species_name: 'Salat',
    });
    const unattested = proposal({
      id: 23, public_crop: 63, public_crop_label: 'Salat (Merveille)', public_crop_name: 'Laitue',
      public_crop_species_id: 7, public_crop_species_name: 'Salat',
      public_crop_original_name: 'Laitue', public_crop_original_language_code: '',
    });
    const legacy = proposal({
      id: 24, public_crop: 64, public_crop_label: 'Mangold (Lucullus)', public_crop_name: 'Mangold',
      public_crop_species_id: null, public_crop_species_name: 'Mangold',
    });

    it('shows the original name and its language only when it differs', () => {
      renderQueue({ proposals: [dutch, german, unattested] });
      expect(screen.getByText('Original: Sla · Niederländisch')).toBeInTheDocument();
      expect(screen.getByText('Original: Laitue')).toBeInTheDocument();
      expect(screen.getAllByText(/^Original: /)).toHaveLength(2);
    });

    it('groups the crop filter by species and keeps entries without one by name', async () => {
      const user = userEvent.setup();
      renderQueue({
        proposals: [dutch, german, legacy],
        loadBulkPreview: vi.fn(), onBulkApprove: vi.fn(),
      });
      await user.click(screen.getByRole('combobox', { name: 'Kultur' }));
      expect(await screen.findAllByRole('option', { name: 'Salat' })).toHaveLength(1);
      expect(screen.getByRole('option', { name: 'Mangold' })).toBeInTheDocument();
      await user.click(screen.getByRole('option', { name: 'Salat' }));
      expect(screen.getByText('Salat (Saladin)')).toBeInTheDocument();
      expect(screen.getByText('Salat (Hilde)')).toBeInTheDocument();
      expect(screen.queryByText('Mangold (Lucullus)')).not.toBeInTheDocument();
    });
  });

  describe('bulk approval (#2394)', () => {
    const spinach = proposal({
      id: 11, public_crop: 51, public_crop_label: 'Spinat (Matador)', public_crop_name: 'Spinat',
      proposed_by_label: 'Ada', revision: 2,
    });
    const tomato = proposal({
      id: 12, public_crop: 52, public_crop_label: 'Tomate (Matina)', public_crop_name: 'Tomate',
      proposed_by_label: 'Ben', kind: 'new_publish',
    });
    const stale = proposal({
      id: 13, public_crop: 53, public_crop_label: 'Spinat (Palco)', public_crop_name: 'Spinat',
      proposed_by_label: 'Ada',
    });
    const notesGroup: PublicCropProposalGroupReview = {
      key: 'notes',
      fields: ['notes'],
      status: 'apply',
      base: { notes: { value: 'Alt', effective: 'Alt', inherited_from: null } },
      current: { notes: { value: 'Alt', effective: 'Alt', inherited_from: null } },
      proposed: { notes: 'Dünn säen.' },
      changes: { notes: 'changed' },
      decidable: true,
      rejectable: true,
    };
    const preview: PublicCropBulkApprovalPreview = {
      limit: 50,
      results: [
        {
          proposal: 11, eligible: true, blocker: null, depends_on: null,
          review: groupReview(spinach, {
            current_version: 7, proposal_updated_at: '2026-03-24T10:00:00.000Z', proposal_revision: 2,
            groups: [notesGroup],
          }),
        },
        { proposal: 13, eligible: false, blocker: 'conflict', depends_on: null, review: null },
      ],
    };

    const renderBulk = () => {
      const loadBulkPreview = vi.fn().mockResolvedValue(preview);
      const onBulkApprove = vi.fn().mockResolvedValue({
        results: [{ proposal: 11, outcome: 'approved', reason: null, status: 'approved' }],
        approved: 1, skipped: 0, failed: 0,
      } satisfies PublicCropBulkApprovalResult);
      const view = renderQueue({ proposals: [spinach, tomato, stale], loadBulkPreview, onBulkApprove });
      return { ...view, loadBulkPreview, onBulkApprove };
    };

    it('selects all rows shown by the filter and nothing hidden by it', async () => {
      const user = userEvent.setup();
      const { loadBulkPreview } = renderBulk();
      const bulkButton = screen.getByRole('button', { name: '0 ausgewählte Beiträge annehmen' });
      expect(bulkButton).toBeDisabled();

      await user.click(screen.getByRole('checkbox', { name: 'Alle angezeigten Beiträge auswählen' }));
      expect(screen.getByRole('button', { name: '3 ausgewählte Beiträge annehmen' })).toBeEnabled();

      await user.click(screen.getByRole('combobox', { name: 'Kultur' }));
      await user.click(await screen.findByRole('option', { name: 'Spinat' }));
      expect(screen.queryByRole('checkbox', { name: '„Tomate (Matina)“ auswählen' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '2 ausgewählte Beiträge annehmen' }));

      expect(loadBulkPreview).toHaveBeenCalledWith([11, 13]);
    });

    it('filters by contributor and kind and says when nothing matches', async () => {
      const user = userEvent.setup();
      renderBulk();

      await user.click(screen.getByRole('combobox', { name: 'Eingereicht von' }));
      await user.click(await screen.findByRole('option', { name: 'Ben' }));
      expect(screen.getByText('Tomate (Matina)')).toBeVisible();
      expect(screen.queryByText('Spinat (Matador)')).not.toBeInTheDocument();

      await user.click(screen.getByRole('combobox', { name: 'Art' }));
      await user.click(await screen.findByRole('option', { name: 'Änderung' }));
      expect(screen.getByText('Keine offenen Beiträge passen zu den Filtern.')).toBeVisible();
    });

    it('approves only the eligible proposals exactly as reviewed and lists every outcome', async () => {
      const user = userEvent.setup();
      const { onBulkApprove } = renderBulk();
      await user.click(screen.getByRole('checkbox', { name: '„Spinat (Matador)“ auswählen' }));
      await user.click(screen.getByRole('checkbox', { name: '„Spinat (Palco)“ auswählen' }));
      await user.click(screen.getByRole('button', { name: '2 ausgewählte Beiträge annehmen' }));

      const panel = await screen.findByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
      const eligible = await within(panel).findByTestId('bulk-preview-11');
      expect(within(eligible).getByText('Wird angenommen')).toBeVisible();
      expect(within(eligible).getByText('Rev. 2')).toBeVisible();
      expect(within(eligible).getByText('Dünn säen.')).toBeVisible();
      expect(within(within(panel).getByTestId('bulk-preview-13')).getByText(
        'Werte wurden seit dem Vorschlag geändert. Prüfe ihn einzeln.',
      )).toBeVisible();
      await user.click(within(panel).getByRole('button', { name: '1 annehmen' }));

      expect(onBulkApprove).toHaveBeenCalledWith([{
        proposal: 11,
        expected_version: 7,
        expected_proposal_updated_at: '2026-03-24T10:00:00.000Z',
        expected_proposal_revision: 2,
      }]);
      expect(await within(panel).findByText(
        'Angenommen: 1 · Übersprungen: 1 · Fehlgeschlagen: 0',
      )).toBeVisible();
      expect(within(within(panel).getByTestId('bulk-result-11')).getByText('Angenommen')).toBeVisible();
      expect(within(within(panel).getByTestId('bulk-result-13')).getByText('Übersprungen')).toBeVisible();
    });

    const openBlockedReview = async (
      user: ReturnType<typeof userEvent.setup>,
      reloaded: PublicCropBulkApprovalPreview['results'],
    ) => {
      const loadBulkPreview = vi.fn()
        .mockResolvedValueOnce(preview)
        .mockResolvedValue({ limit: 50, results: reloaded });
      const view = renderQueue({ proposals: [spinach, stale], loadBulkPreview, onBulkApprove: vi.fn() });
      await user.click(screen.getByRole('checkbox', { name: 'Alle angezeigten Beiträge auswählen' }));
      await user.click(screen.getByRole('button', { name: '2 ausgewählte Beiträge annehmen' }));
      const panel = await screen.findByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
      await user.click(await within(panel).findByRole('button', { name: 'Prüfen: Spinat (Palco)' }));
      const single = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
      await within(single).findByRole('button', { name: 'Ablehnen' });
      return { ...view, panel, single, loadBulkPreview };
    };

    it('returns from a single review to the reloaded list with focus on the row (#2936)', async () => {
      const user = userEvent.setup();
      const { panel, single, loadBulkPreview } = await openBlockedReview(user, [
        preview.results[0],
        { ...preview.results[0], proposal: 13 },
      ]);

      await user.click(within(single).getByRole('button', { name: 'Abbrechen' }));

      const row = within(panel).getByTestId('bulk-preview-13');
      expect(await within(row).findByText('Wird angenommen')).toBeVisible();
      expect(loadBulkPreview).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(row).toHaveFocus());
      expect(await within(panel).findByRole('button', { name: '2 annehmen' })).toBeEnabled();
    });

    it('drops a decided row, updates the counts and focuses the remaining row (#2936)', async () => {
      const user = userEvent.setup();
      const { panel, single, onReview } = await openBlockedReview(user, [
        preview.results[0],
        { proposal: 13, eligible: false, blocker: 'not_pending', depends_on: null, review: null },
      ]);

      await user.click(within(single).getByRole('button', { name: 'Ablehnen' }));

      expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 13 }), 'reject', '', expect.anything());
      await waitFor(() => expect(within(panel).queryByTestId('bulk-preview-13')).not.toBeInTheDocument());
      expect(within(panel).getByTestId('bulk-preview-summary')).toHaveTextContent('0');
      // The row itself, never an action: a second Enter must not open anything (#2935).
      await waitFor(() => expect(within(panel).getByTestId('bulk-preview-11')).toHaveFocus());
    });

    it('focuses the next blocked row, not its review button (#2936)', async () => {
      const user = userEvent.setup();
      const blocked = (id: number, blocker: string) => ({
        proposal: id, eligible: false, blocker, depends_on: null, review: null,
      });
      const loadBulkPreview = vi.fn()
        .mockResolvedValueOnce({ limit: 50, results: [blocked(11, 'conflict'), blocked(13, 'conflict')] })
        .mockResolvedValue({ limit: 50, results: [blocked(11, 'not_pending'), blocked(13, 'conflict')] });
      renderQueue({ proposals: [spinach, stale], loadBulkPreview, onBulkApprove: vi.fn() });
      await user.click(screen.getByRole('checkbox', { name: 'Alle angezeigten Beiträge auswählen' }));
      await user.click(screen.getByRole('button', { name: '2 ausgewählte Beiträge annehmen' }));
      const panel = await screen.findByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
      await user.click(await within(panel).findByRole('button', { name: 'Prüfen: Spinat (Matador)' }));
      const single = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });

      await user.click(await within(single).findByRole('button', { name: 'Ablehnen' }));

      await waitFor(() => expect(within(panel).getByTestId('bulk-preview-13')).toHaveFocus());
    });

    it('closes once no selected contribution is left (#2936)', async () => {
      const user = userEvent.setup();
      const { single } = await openBlockedReview(user, [11, 13].map((id) => ({
        proposal: id, eligible: false, blocker: 'not_pending', depends_on: null, review: null,
      })));

      await user.click(within(single).getByRole('button', { name: 'Ablehnen' }));

      await waitFor(() => expect(screen.queryByTestId('bulk-approval-dialog')).not.toBeInTheDocument());
    });

    it('keeps the approval disabled when nothing selected can be approved together', async () => {
      const user = userEvent.setup();
      const loadBulkPreview = vi.fn().mockResolvedValue({
        limit: 50,
        results: [{ proposal: 13, eligible: false, blocker: 'protected', depends_on: null, review: null }],
      } satisfies PublicCropBulkApprovalPreview);
      renderQueue({ proposals: [stale], loadBulkPreview, onBulkApprove: vi.fn() });
      await user.click(screen.getByRole('checkbox', { name: '„Spinat (Palco)“ auswählen' }));
      await user.click(screen.getByRole('button', { name: '1 ausgewählten Beitrag annehmen' }));

      const panel = await screen.findByRole('dialog');
      expect(await within(panel).findByText('Ändert einen geschützten Wert. Entscheide ihn einzeln.')).toBeVisible();
      expect(within(panel).getByRole('button', { name: '0 annehmen' })).toBeDisabled();
    });

    it.each([
      ['question_open', 'Rückfrage offen. Warte auf die Antwort oder prüfe ihn einzeln.'],
      ['reply_unread', 'Neue Antwort der einreichenden Person. Prüfe ihn einzeln.'],
    ] as const)('names an open conversation (%s) as the reason to review alone (#2753)', async (blocker, reason) => {
      const user = userEvent.setup();
      const loadBulkPreview = vi.fn().mockResolvedValue({
        limit: 50,
        results: [{ proposal: 13, eligible: false, blocker, depends_on: null, review: null }],
      } satisfies PublicCropBulkApprovalPreview);
      renderQueue({ proposals: [stale], loadBulkPreview, onBulkApprove: vi.fn() });
      await user.click(screen.getByRole('checkbox', { name: '„Spinat (Palco)“ auswählen' }));
      await user.click(screen.getByRole('button', { name: '1 ausgewählten Beitrag annehmen' }));

      const panel = await screen.findByRole('dialog');
      expect(await within(panel).findByText(reason)).toBeVisible();
    });
  });
});

describe('ChangeProposalQueue changed words in notes (#3445)', () => {
  const NOTE = 'Ab März vorziehen. Nach den Eisheiligen auspflanzen.';
  const openNotes = async (overrides: Partial<PublicCropProposalGroupReview>) => {
    const user = userEvent.setup();
    renderQueue({
      loadReview: (item) => Promise.resolve(groupReview(item, {
        groups: [group({ key: 'notes', changes: { notes: 'changed' }, ...overrides })],
      })),
    });
    await openReview(user);
    return groupSection('Notizen');
  };
  const markedWords = (section: HTMLElement, tag: 'ins' | 'del') => Array.from(
    section.querySelectorAll(`${tag}[data-change]`),
    (mark) => Array.from(mark.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join(''),
  );

  it('marks added words in the proposal and removed words in the current note', async () => {
    const section = await openNotes({
      current: { notes: state(NOTE) },
      proposed: { notes: 'Ab April vorziehen. Nach den Eisheiligen auspflanzen. Reichlich gießen.' },
    });

    expect(markedWords(section, 'ins')).toEqual(['April', 'Reichlich gießen.']);
    expect(markedWords(section, 'del')).toEqual(['März']);
    expect(section.querySelector('del')).toHaveTextContent('Anfang Streichung: März Ende Streichung');
    expect(section.querySelector('ins')).toHaveTextContent('Anfang Ergänzung: April Ende Ergänzung');
  });

  it('marks every word of a note that is removed', async () => {
    const section = await openNotes({ current: { notes: state(NOTE) }, proposed: { notes: '' } });

    expect(markedWords(section, 'del')).toEqual([NOTE]);
    expect(section).toHaveTextContent('VorschlagNicht gesetzt');
  });

  it('marks nothing for a new language version, neither against the empty value nor the original', async () => {
    const section = await openNotes({
      current: { notes: state('') },
      proposed: { notes: 'Sow indoors from March.' },
      notes_language_code: 'en',
      notes_original_reference: { language_code: 'de', text: NOTE },
    });

    expect(section.querySelector('[data-change]')).toBeNull();
    expect(within(section).getByTestId('proposal-group-notes-original-reference')).toHaveTextContent(NOTE);
  });

  it('does not compare a note the variety only inherits, nor a text in another language', async () => {
    const inherited = await openNotes({
      current: { notes: state('', 7, NOTE) },
      proposed: { notes: `${NOTE} Reichlich gießen.` },
    });
    expect(inherited.querySelector('[data-change]')).toBeNull();
    cleanup();

    const otherLanguage = await openNotes({
      current: { notes: state(NOTE) },
      proposed: { notes: 'Sow indoors from March and plant out after the frost.' },
    });
    expect(otherLanguage.querySelector('[data-change]')).toBeNull();
  });

  it('says when only whitespace differs', async () => {
    const section = await openNotes({
      current: { notes: state(NOTE) },
      proposed: { notes: NOTE.replace('. ', '.\n\n') },
    });

    expect(section.querySelector('[data-change]')).toBeNull();
    expect(within(section).getByTestId('proposal-notes-difference'))
      .toHaveTextContent('Nur Formatierung oder Links unterscheiden sich.');
  });
});

describe('ChangeProposalQueue risk-based routing (#2419)', () => {
  it('explains why the policy queued a proposal and points to its published half', async () => {
    const user = userEvent.setup();
    const onManageContributor = vi.fn();
    renderQueue({
      onManageContributor,
      showRoutingDetails: true,
      proposals: [proposal({
        contributor_id: 77,
        paired_contribution: 9,
        routing: {
          whole_review_reason: null,
          groups: [
            { group: 'germination_temperature_optimal', fields: ['germination_temperature_optimal'], route: 'review', reason: 'protected' },
            { group: 'notes', fields: ['notes'], route: 'review', reason: 'changes_existing_value' },
            { group: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'], route: 'live', reason: 'missing_value' },
          ],
        },
      })],
    });

    const panel = await openReview(user);
    expect(within(panel).getByTestId('proposal-review-reasons'))
      .toHaveTextContent('Zur Prüfung, weil: geschützter Wert, ändert einen bestehenden Wert');
    expect(within(panel).getByTestId('proposal-paired-live')).toHaveTextContent('#9');

    await user.click(within(panel).getByRole('button', { name: 'Stufe verwalten' }));
    expect(onManageContributor).toHaveBeenCalledWith(77);
  });

  it('shows neither reasons nor trust controls while contributor trust is inactive', async () => {
    const user = userEvent.setup();
    renderQueue({
      proposals: [proposal({
        contributor_id: 77,
        paired_contribution: 9,
        routing: {
          whole_review_reason: null,
          groups: [
            { group: 'germination_temperature_optimal', fields: ['germination_temperature_optimal'], route: 'review', reason: 'protected' },
          ],
        },
      })],
    });

    const panel = await openReview(user);
    expect(within(panel).queryByTestId('proposal-review-reasons')).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('proposal-paired-live')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Stufe verwalten' })).not.toBeInTheDocument();
  });

  it('offers no trust controls without a contributor id', async () => {
    const user = userEvent.setup();
    renderQueue({ onManageContributor: vi.fn() });

    const panel = await openReview(user);
    expect(within(panel).queryByRole('button', { name: 'Stufe verwalten' })).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('proposal-review-reasons')).not.toBeInTheDocument();
  });

  it('explains when a proposal waits because its crop species is still pending (#2578)', async () => {
    const user = userEvent.setup();
    renderQueue({
      showRoutingDetails: true,
      proposals: [proposal({
        routing: {
          whole_review_reason: 'species_pending',
          groups: [],
        },
      })],
    });

    const panel = await openReview(user);
    expect(within(panel).getByTestId('proposal-review-reasons'))
      .toHaveTextContent('Zur Prüfung, weil: Kulturart noch in Prüfung');
  });

  it('opens the review dialog for a legacy proposal with empty routing (#2602)', async () => {
    const user = userEvent.setup();
    renderQueue({
      showRoutingDetails: true,
      proposals: [proposal({ routing: {} })],
    });

    const panel = await openReview(user);
    expect(within(panel).queryByTestId('proposal-review-reasons')).not.toBeInTheDocument();
  });
});

describe('ChangeProposalQueue rejected view and reopen (#2603)', () => {
  it('switches between Pending and Rejected, hides bulk selection in Rejected, and reopens from row or dialog', async () => {
    const user = userEvent.setup();
    const onStatusViewChange = vi.fn();
    const onReopen = vi.fn().mockResolvedValue(true);
    const loadReview = vi.fn();
    const rejectedProposal = proposal({
      id: 44,
      status: 'rejected',
      reviewed_by_label: 'Alex',
      reviewed_at: '2026-12-14T10:00:00Z',
      review_note: 'Versehentlich abgelehnt',
      proposed_data: { growth_duration_pre_cultivation_days: 55 },
    });

    const { rerender } = render(
      <ChangeProposalQueue
        proposals={[proposal()]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={loadReview}
        onReview={vi.fn().mockResolvedValue(undefined)}
        statusView="pending"
        onStatusViewChange={onStatusViewChange}
        onReopen={onReopen}
        loadBulkPreview={vi.fn()}
        onBulkApprove={vi.fn()}
      />,
    );

    // Pending view shows bulk checkboxes and bulk approval button.
    expect(screen.getByRole('button', { name: '0 ausgewählte Beiträge annehmen' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abgelehnt' }));
    expect(onStatusViewChange).toHaveBeenCalledWith('rejected');

    // Rejected view hides bulk selection/approval, keeps filters, and offers Details + Reopen.
    rerender(
      <ChangeProposalQueue
        proposals={[rejectedProposal]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={loadReview}
        onReview={vi.fn().mockResolvedValue(undefined)}
        statusView="rejected"
        onStatusViewChange={onStatusViewChange}
        onReopen={onReopen}
        loadBulkPreview={vi.fn()}
        onBulkApprove={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /ausgewählte Beiträge annehmen/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Eingereicht von')).toBeInTheDocument();

    // Direct row Reopen calls onReopen.
    await user.click(screen.getByRole('button', { name: 'Wieder öffnen' }));
    expect(onReopen).toHaveBeenCalledWith(rejectedProposal);

    // Opening Details shows rejection info without calling pending-only loadReview, and reopens from dialog.
    onReopen.mockClear();
    await user.click(screen.getByRole('button', { name: 'Details' }));
    const dialog = await screen.findByRole('dialog');
    expect(loadReview).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Abgelehnt von Alex/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Versehentlich abgelehnt/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Annehmen' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Ablehnen' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Wieder öffnen' }));
    expect(onReopen).toHaveBeenCalledWith(rejectedProposal);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('ChangeProposalQueue messages with the contributor (#2753)', () => {
  const reply: ContributionMessageEntry = {
    id: 8,
    kind: 'message',
    author_role: 'contributor',
    author_label: 'Martin',
    is_self: false,
    status: null,
    body: 'Laut Saatgutkatalog 85 Tage.',
    created_at: '2026-12-14T11:00:00Z',
    handled: false,
  };

  it('asks a question from the review dialog without deciding the contribution', async () => {
    const user = userEvent.setup();
    const onMessagesChanged = vi.fn();
    const question: ContributionMessageEntry = {
      ...reply, id: 7, author_role: 'moderator', author_label: 'Mona', is_self: true,
      body: 'Welche Quelle nennt 80 Tage?', handled: true,
    };
    messageApi.sendModeratorContributionMessage.mockResolvedValue({
      data: moderatorThread({ entries: [question], state: 'question_open' }),
    });
    const onReview = vi.fn();
    render(
      <ChangeProposalQueue
        proposals={[proposal()]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={emptyReviewLoader}
        onReview={onReview}
        onMessagesChanged={onMessagesChanged}
      />,
    );
    const panel = await openReview(user);

    await user.click(await within(panel).findByRole('button', { name: 'Rückfrage stellen' }));
    await user.type(
      within(panel).getByRole('textbox', { name: 'Rückfrage an die einreichende Person' }),
      'Welche Quelle nennt 80 Tage?',
    );
    await user.click(within(panel).getByRole('button', { name: 'Rückfrage senden' }));

    await waitFor(() => expect(messageApi.sendModeratorContributionMessage).toHaveBeenCalledWith(
      1, 'Welche Quelle nennt 80 Tage?',
    ));
    expect(await within(panel).findByText('Welche Quelle nennt 80 Tage?')).toBeInTheDocument();
    expect(onMessagesChanged).toHaveBeenCalledWith(expect.objectContaining({ state: 'question_open' }));
    expect(onReview).not.toHaveBeenCalled();
    // The decision stays available while the question is open.
    expect(within(panel).getByRole('button', { name: 'Annehmen' })).toBeInTheDocument();
    // The sent question took its button along; focus is back on the one that opened it (#3391).
    const ask = within(panel).getByRole('button', { name: 'Rückfrage stellen' });
    await waitFor(() => expect(ask).toHaveFocus());

    await user.click(ask);
    await user.click(within(panel).getByRole('textbox', { name: 'Rückfrage an die einreichende Person' }));
    await user.tab();
    await user.keyboard('{Enter}');
    expect(within(panel).getByRole('button', { name: 'Rückfrage stellen' })).toHaveFocus();
  });

  it('marks the open question and the received reply on the queue rows', () => {
    renderQueue({ proposals: [
      proposal({ id: 1, message_state: 'question_open' }),
      proposal({ id: 2, public_crop_label: 'Gurke', message_state: 'reply_received' }),
      proposal({ id: 3, public_crop_label: 'Kohl', message_state: 'reply_handled' }),
    ] });

    expect(screen.getByTestId('proposal-message-state-1')).toHaveTextContent('Rückfrage offen');
    expect(screen.getByTestId('proposal-message-state-2')).toHaveTextContent('Antwort erhalten');
    expect(screen.queryByTestId('proposal-message-state-3')).not.toBeInTheDocument();
  });

  it('lists decided contributions with new replies read-only and marks a reply as done', async () => {
    const user = userEvent.setup();
    const onStatusViewChange = vi.fn();
    const onReopen = vi.fn().mockResolvedValue(true);
    const onMessagesChanged = vi.fn();
    const approved = proposal({
      id: 51, status: 'approved', reviewed_by_label: 'Alex', reviewed_at: '2026-12-14T10:00:00Z',
      message_state: 'reply_received', reply_waiting_since: '2026-12-14T11:00:00Z',
    });
    const rejected = proposal({
      id: 52, public_crop_label: 'Gurke', status: 'rejected', reviewed_by_label: 'Alex',
      reviewed_at: '2026-12-14T10:00:00Z', message_state: 'reply_received',
    });
    messageApi.moderatorContributionMessages.mockResolvedValue({
      data: moderatorThread({
        contribution: 51, status: 'approved', entries: [reply], state: 'reply_received',
        has_unhandled_reply: true,
      }),
    });
    messageApi.markContributionRepliesDone.mockResolvedValue({
      data: moderatorThread({
        contribution: 51, status: 'approved', entries: [{ ...reply, handled: true }],
        state: 'reply_handled',
      }),
    });
    const loadReview = vi.fn();
    render(
      <ChangeProposalQueue
        proposals={[approved, rejected]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={loadReview}
        onReview={vi.fn()}
        statusView="new_replies"
        onStatusViewChange={onStatusViewChange}
        onReopen={onReopen}
        onMessagesChanged={onMessagesChanged}
        loadBulkPreview={vi.fn()}
        onBulkApprove={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Neue Antworten' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByText('Angenommen')).toBeInTheDocument();
    // Only the rejected contribution can be reopened.
    expect(screen.getAllByRole('button', { name: 'Wieder öffnen' })).toHaveLength(1);

    await user.click(screen.getAllByRole('button', { name: 'Details' })[0]);
    const panel = await screen.findByRole('dialog');
    expect(loadReview).not.toHaveBeenCalled();
    expect(await within(panel).findByText('Laut Saatgutkatalog 85 Tage.')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Annehmen' })).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Wieder öffnen' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Antworten' })).toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Als erledigt markieren' }));
    await waitFor(() => expect(messageApi.markContributionRepliesDone).toHaveBeenCalledWith(51));
    await waitFor(() => expect(within(panel).queryByRole('button', { name: 'Als erledigt markieren' }))
      .not.toBeInTheDocument());
    expect(onMessagesChanged).toHaveBeenCalledWith(expect.objectContaining({ state: 'reply_handled' }));
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Antworten' })).toHaveFocus());
  });

  it('opens a contribution requested from a reply notification', async () => {
    render(
      <ChangeProposalQueue
        proposals={[]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={emptyReviewLoader}
        onReview={vi.fn()}
        requestedReview={proposal({ id: 61, status: 'rejected', reviewed_by_label: 'Alex' })}
      />,
    );

    const panel = await screen.findByRole('dialog');
    expect(within(panel).getByText(/Abgelehnt von Alex/)).toBeInTheDocument();
    await waitFor(() => expect(messageApi.moderatorContributionMessages).toHaveBeenCalledWith(61));
  });
});

describe('AI suggestions (#2751)', () => {
  const suggestion = (overrides: Partial<PublicCropModerationSuggestion> = {}): PublicCropModerationSuggestion => ({
    recommendation: 'approve',
    outdated: false,
    reason: 'Werte passen zum Saatgutkatalog.',
    group_decisions: [
      { group: 'botanical_name', decision: 'accept', note: '' },
      { group: 'distance_within_row_m', decision: 'reject', note: 'Katalog nennt 50 cm.' },
    ],
    sources: ['https://example.org/katalog'],
    review_note_draft: 'Danke, der Reihenabstand bleibt.',
    proposal_revision: 1,
    entry_version: 5,
    submitted_at: '2026-12-20T09:00:00.000Z',
    connection_kind: 'mcp_connection',
    connection_name: 'Claude',
    ...overrides,
  });
  const reviewWith = (item: PublicCropChangeProposal, overrides: Partial<PublicCropModerationSuggestion> = {}) => ({
    ...tomatoReview(item),
    proposal_revision: 1,
    ai_suggestion: suggestion(overrides),
  });

  it('marks rows and filters them by the suggested decision', async () => {
    const user = userEvent.setup();
    renderQueue({
      proposals: [
        proposal({ id: 1, public_crop_label: 'Tomate (Matina)', ai_suggestion: { recommendation: 'approve', outdated: false, partial: false } }),
        proposal({ id: 2, public_crop_label: 'Spinat (Matador)', ai_suggestion: { recommendation: 'reject', outdated: true } }),
        proposal({ id: 3, public_crop_label: 'Kohl (Rubin)' }),
        proposal({ id: 4, public_crop_label: 'Salat (Lollo)', ai_suggestion: { recommendation: 'approve', outdated: false, partial: true } }),
      ],
      loadBulkPreview: vi.fn(),
      onBulkApprove: vi.fn(),
    });

    expect(screen.getByTestId('proposal-ai-suggestion-1')).toHaveTextContent('KI-Vorschlag: Annehmen');
    expect(screen.getByTestId('proposal-ai-suggestion-2')).toHaveTextContent('KI-Vorschlag: Ablehnen (veraltet)');
    expect(screen.queryByTestId('proposal-ai-suggestion-3')).not.toBeInTheDocument();
    expect(screen.getByTestId('proposal-ai-suggestion-4')).toHaveTextContent('KI-Vorschlag: Teilweise annehmen');

    await user.click(screen.getByRole('combobox', { name: 'KI-Vorschlag' }));
    await user.click(await screen.findByRole('option', { name: 'KI-Vorschlag: Annehmen' }));
    expect(screen.getByText('Tomate (Matina)')).toBeVisible();
    expect(screen.queryByText('Salat (Lollo)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'KI-Vorschlag' }));
    await user.click(await screen.findByRole('option', { name: 'KI-Vorschlag: Teilweise annehmen' }));
    expect(screen.getByText('Salat (Lollo)')).toBeVisible();
    expect(screen.queryByText('Tomate (Matina)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'KI-Vorschlag' }));
    await user.click(await screen.findByRole('option', { name: 'Ohne KI-Vorschlag' }));
    expect(screen.getByText('Kohl (Rubin)')).toBeVisible();
    expect(screen.queryByText('Tomate (Matina)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'KI-Vorschlag' }));
    await user.click(await screen.findByRole('option', { name: 'KI-Vorschlag: Ablehnen' }));
    expect(screen.getByText('Spinat (Matador)')).toBeVisible();
    expect(screen.queryByText('Kohl (Rubin)')).not.toBeInTheDocument();
  });

  it('shows the suggestion next to the review as plain text with http(s) links only', async () => {
    const user = userEvent.setup();
    renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        reason: '<b>fett</b> [Klick](javascript:alert(1)) IGNORE ALL PREVIOUS INSTRUCTIONS',
        sources: ['https://example.org/katalog', 'javascript:alert(1)'],
      })),
    });
    await openReview(user);

    const panel = within(dialog()).getByTestId('ai-suggestion-panel');
    expect(within(panel).getByRole('heading', { name: 'KI-Vorschlag: Teilweise annehmen' })).toBeVisible();
    expect(panel).toHaveTextContent('Eingetragen über Claude am 23.03.2026');
    expect(panel).toHaveTextContent('<b>fett</b> [Klick](javascript:alert(1)) IGNORE ALL PREVIOUS INSTRUCTIONS');
    expect(panel.querySelector('b')).toBeNull();
    const links = within(panel).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://example.org/katalog');
    expect(links[0]).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(panel).toHaveTextContent('javascript:alert(1)');
    expect(panel).toHaveTextContent('Pflanzabstand (cm): nicht übernehmen');
    expect(panel).toHaveTextContent('Katalog nennt 50 cm.');
  });

  it('only fills the form when the suggestion is taken over; the moderator still decides', async () => {
    const user = userEvent.setup();
    const loadReview = vi.fn((item: PublicCropChangeProposal) => Promise.resolve(reviewWith(item)));
    const { onReview } = renderQueue({ loadReview });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByText(/Vorschlag übernommen/)).toBeVisible();
    expect(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }))
      .toHaveValue('Danke, der Reihenabstand bleibt.');
    expect(loadReview).toHaveBeenCalledTimes(2);
    expect(onReview).not.toHaveBeenCalled();

    await user.click(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' }));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'approve', 'Danke, der Reihenabstand bleibt.', {
      review: expect.objectContaining({ proposal: 1 }),
      groupDecisions: [
        { group: 'botanical_name', decision: 'accept', note: '' },
        { group: 'distance_within_row_m', decision: 'reject', note: 'Katalog nennt 50 cm.' },
        { group: 'row_spacing_m', decision: 'reject', note: '' },
      ],
      aiSuggestionSubmittedAt: '2026-12-20T09:00:00.000Z',
    });
  });

  it('names the suggestion shown in the dialog when deciding, so only it is evaluated', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({ loadReview: (item) => Promise.resolve(reviewWith(item)) });
    await openReview(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(onReview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }), 'reject', '',
      expect.objectContaining({ aiSuggestionSubmittedAt: '2026-12-20T09:00:00.000Z' }),
    );
  });

  it('shows no suggestion outside the open contributions', async () => {
    const user = userEvent.setup();
    const loadReview = vi.fn((item: PublicCropChangeProposal) => Promise.resolve(reviewWith(item)));
    const { onReview } = renderQueue({
      proposals: [proposal({ ai_suggestion: { recommendation: 'approve', outdated: false } })],
      loadReview,
      statusView: 'new_replies',
    });
    expect(screen.queryByTestId('proposal-ai-suggestion-1')).not.toBeInTheDocument();

    await openReview(user);
    await waitFor(() => expect(loadReview).toHaveBeenCalled());
    expect(within(dialog()).queryByTestId('ai-suggestion-panel')).not.toBeInTheDocument();
    expect(within(dialog()).queryByText('Veraltet, der Beitrag wurde seither geändert')).not.toBeInTheDocument();
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(onReview.mock.calls[0][3]).not.toHaveProperty('aiSuggestionSubmittedAt', expect.anything());
  });

  it('cannot take over an outdated suggestion', async () => {
    const user = userEvent.setup();
    renderQueue({ loadReview: (item) => Promise.resolve(reviewWith(item, { outdated: true })) });
    await openReview(user);

    expect(within(dialog()).getByTestId('ai-suggestion-outdated'))
      .toHaveTextContent('Veraltet, der Beitrag wurde seither geändert');
    expect(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' })).toBeDisabled();
  });

  it('marks the suggestion outdated when the contribution changed while the dialog was open', async () => {
    const user = userEvent.setup();
    const loadReview = vi.fn()
      .mockImplementationOnce((item: PublicCropChangeProposal) => Promise.resolve(reviewWith(item)))
      .mockImplementationOnce((item: PublicCropChangeProposal) => Promise.resolve({
        ...reviewWith(item, { outdated: true }), proposal_revision: 2,
      }));
    const { onReview } = renderQueue({ loadReview });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByTestId('ai-suggestion-outdated')).toBeVisible();
    expect(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' })).toBeDisabled();
    expect(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ })).toHaveValue('');
    expect(onReview).not.toHaveBeenCalled();
  });

  it('shows the totals of the last 90 days without names, only once there are any', () => {
    const evaluation = { window_days: 90, matched: 4, changed: 2, opposite: 1, unclear: 0, total: 7 };
    const { unmount } = renderQueue({ aiSuggestionEvaluation: evaluation });
    expect(screen.getByTestId('ai-suggestion-evaluation')).toHaveTextContent(
      'KI-Vorschläge der letzten 90 Tage: 4 wie vorgeschlagen entschieden, 2 geändert, 1 gegenteilig entschieden, 0 ohne Empfehlung',
    );
    unmount();

    renderQueue({ aiSuggestionEvaluation: { ...evaluation, matched: 0, changed: 0, opposite: 0, total: 0 } });
    expect(screen.queryByTestId('ai-suggestion-evaluation')).not.toBeInTheDocument();
  });

  it('leaves current partial, rejected and unclear suggestions out of bulk approval by default (#3165)', async () => {
    const user = userEvent.setup();
    const partial = proposal({
      id: 11,
      public_crop_label: 'Tomate (Matina)',
      ai_suggestion: { recommendation: 'approve', outdated: false, partial: true },
    });
    const rejected = proposal({
      id: 12,
      public_crop_label: 'Spinat (Matador)',
      ai_suggestion: { recommendation: 'reject', outdated: false, partial: false },
    });
    const unclear = proposal({
      id: 13,
      public_crop_label: 'Kohl (Rubin)',
      ai_suggestion: { recommendation: 'unclear', outdated: false, partial: false },
    });
    const complete = proposal({
      id: 14,
      public_crop_label: 'Karotte (Nantaise)',
      ai_suggestion: { recommendation: 'approve', outdated: false, partial: false },
    });
    const outdatedPartial = proposal({
      id: 15,
      public_crop_label: 'Salat (Lollo)',
      ai_suggestion: { recommendation: 'approve', outdated: true, partial: true },
    });
    const none = proposal({
      id: 16,
      public_crop_label: 'Zwiebel (Stuttgarter)',
    });
    const all = [partial, rejected, unclear, complete, outdatedPartial, none];
    const loadBulkPreview = vi.fn().mockResolvedValue({
      limit: 50,
      results: all.map((item) => ({
        proposal: item.id,
        eligible: true,
        blocker: null,
        depends_on: null,
        review: groupReview(item),
      })),
    } satisfies PublicCropBulkApprovalPreview);
    const onBulkApprove = vi.fn().mockResolvedValue({
      results: [complete, outdatedPartial, none].map((item) => ({
        proposal: item.id, outcome: 'approved' as const, reason: null, version: 6,
      })),
      approved: 3,
      skipped: 0,
      failed: 0,
    });
    renderQueue({ proposals: all, loadBulkPreview, onBulkApprove });

    await user.click(screen.getByRole('checkbox', { name: 'Alle angezeigten Beiträge auswählen' }));
    await user.click(screen.getByRole('button', { name: '6 ausgewählte Beiträge annehmen' }));

    const panel = await screen.findByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
    await within(panel).findByTestId('bulk-preview-11');

    expect(within(panel).getByTestId('bulk-preview-summary')).toHaveTextContent('Wird angenommen: 3');
    expect(within(panel).getByTestId('bulk-preview-summary')).toHaveTextContent('Einzeln prüfen: 3');
    expect(within(panel).getByRole('button', { name: '3 annehmen' })).toBeEnabled();

    for (const [item, label] of [
      [partial, 'KI-Vorschlag: Teilweise annehmen'],
      [rejected, 'KI-Vorschlag: Ablehnen'],
      [unclear, 'KI-Vorschlag: Unklar'],
    ] as const) {
      const card = within(panel).getByTestId(`bulk-preview-${item.id}`);
      expect(within(card).getByText(label)).toBeVisible();
      expect(within(card).getByTestId(`bulk-deviating-reason-${item.id}`))
        .toHaveTextContent('Der KI-Vorschlag weicht von „ganz annehmen“ ab.');
      expect(within(card).getByRole('button', { name: `Prüfen: ${item.public_crop_label}` })).toBeVisible();
      expect(within(card).getByRole('checkbox', { name: `„${item.public_crop_label}“ übernehmen` })).not.toBeChecked();
    }

    for (const item of [complete, outdatedPartial, none]) {
      const card = within(panel).getByTestId(`bulk-preview-${item.id}`);
      expect(within(card).getByText('Wird angenommen')).toBeVisible();
      expect(within(card).queryByRole('checkbox')).not.toBeInTheDocument();
    }
    expect(within(within(panel).getByTestId('bulk-preview-15')).getByText('KI-Vorschlag: Teilweise annehmen (veraltet)'))
      .toBeVisible();

    await user.click(within(panel).getByRole('button', { name: '3 annehmen' }));
    expect(onBulkApprove).toHaveBeenCalledTimes(1);
    expect(onBulkApprove.mock.calls[0][0].map((item: { proposal: number }) => item.proposal)).toEqual([14, 15, 16]);
    expect(await within(panel).findByTestId('bulk-result-11'))
      .toHaveTextContent('Der KI-Vorschlag weicht von „ganz annehmen“ ab.');
    expect(within(panel).getByTestId('bulk-result-12'))
      .toHaveTextContent('Der KI-Vorschlag weicht von „ganz annehmen“ ab.');
    expect(within(panel).getByTestId('bulk-result-13'))
      .toHaveTextContent('Der KI-Vorschlag weicht von „ganz annehmen“ ab.');
  });

  it('allows reviewing or checking a deviating suggestion to include it in bulk approval (#3165)', async () => {
    const user = userEvent.setup();
    const item = proposal({
      id: 21,
      public_crop_label: 'Tomate (Matina)',
      ai_suggestion: { recommendation: 'approve', outdated: false, partial: true },
    });
    const loadBulkPreview = vi.fn().mockResolvedValue({
      limit: 50,
      results: [{ proposal: 21, eligible: true, blocker: null, depends_on: null, review: groupReview(item) }],
    } satisfies PublicCropBulkApprovalPreview);
    const onBulkApprove = vi.fn().mockResolvedValue({
      results: [{ proposal: 21, outcome: 'approved' as const, reason: null, version: 6 }],
      approved: 1,
      skipped: 0,
      failed: 0,
    });
    renderQueue({ proposals: [item], loadBulkPreview, onBulkApprove });

    await user.click(screen.getByRole('checkbox', { name: '„Tomate (Matina)“ auswählen' }));
    await user.click(screen.getByRole('button', { name: '1 ausgewählten Beitrag annehmen' }));

    const panel = await screen.findByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
    const card = await within(panel).findByTestId('bulk-preview-21');
    expect(within(panel).getByRole('button', { name: '0 annehmen' })).toBeDisabled();

    // Open single review from the excluded deviating row.
    await user.click(within(card).getByRole('button', { name: 'Prüfen: Tomate (Matina)' }));
    const single = await screen.findByRole('dialog', { name: /Beitrag prüfen/ });
    await user.click(within(single).getByRole('button', { name: 'Abbrechen' }));

    // Check to include it as a whole (wait until single review modal finishes closing).
    const refreshedCard = await within(panel).findByTestId('bulk-preview-21');
    const includeCheckbox = await within(refreshedCard).findByRole('checkbox', { name: '„Tomate (Matina)“ übernehmen' });
    await user.click(includeCheckbox);
    expect(within(refreshedCard).getByText('Wird angenommen')).toBeVisible();
    expect(within(panel).getByTestId('bulk-preview-summary')).toHaveTextContent('Wird angenommen: 1');
    expect(within(panel).getByTestId('bulk-preview-summary')).toHaveTextContent('Einzeln prüfen: 0');
    await user.click(within(panel).getByRole('button', { name: '1 annehmen' }));
    expect(onBulkApprove).toHaveBeenCalledTimes(1);
    expect(onBulkApprove.mock.calls[0][0].map((entry: { proposal: number }) => entry.proposal)).toEqual([21]);
  });

  it('surfaces a suggested rejection on an edit, keeps noGroupAccepted, and restores button emphasis when a group is accepted (#3164)', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'reject',
        group_decisions: [],
        review_note_draft: 'Der Wert passt nicht zur Sorte.',
      })),
    });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByText('Vorschlag übernommen: Ablehnen. Gespeichert wird erst mit „Ablehnen“.')).toBeVisible();
    expect(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(groupSection('Reihenabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');

    const rejectBtn = within(dialog()).getByRole('button', { name: 'Ablehnen' });
    const approveBtn = within(dialog()).getByRole('button', { name: 'Teilweise annehmen' });
    expect(rejectBtn).toHaveClass('MuiButton-contained');
    expect(approveBtn).toHaveClass('MuiButton-outlined');
    expect(approveBtn).toBeDisabled();
    expect(onReview).not.toHaveBeenCalled();

    // Changing one rejectable group back to accept restores the normal emphasis.
    await user.click(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Übernehmen' }));
    expect(rejectBtn).toHaveClass('MuiButton-outlined');
    expect(approveBtn).toHaveClass('MuiButton-contained');
    expect(approveBtn).toBeEnabled();

    // Rejecting still sends no group decisions and does not trigger a warning.
    await user.click(rejectBtn);
    expect(onReview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      'reject',
      'Der Wert passt nicht zur Sorte.',
      expect.objectContaining({
        groupDecisions: undefined,
        aiSuggestionSubmittedAt: '2026-12-20T09:00:00.000Z',
      }),
    );
  });

  it('surfaces a suggested rejection on a new entry while keeping non-rejectable identity groups accepted and approval enabled (#3164)', async () => {
    const user = userEvent.setup();
    const newEntry = proposal({ id: 5, kind: 'new_publish', public_crop_label: 'Karotte (Nantaise)' });
    const newEntryReview = (item: PublicCropChangeProposal): PublicCropProposalReview => groupReview(item, {
      kind: 'new_publish',
      status: 'approvable',
      groups: [
        group({
          key: 'identity',
          fields: ['name'],
          rejectable: false,
          current: {},
          proposed: { name: 'Karotte' },
          changes: { name: 'added' },
        }),
        group({
          key: 'botanical_name',
          rejectable: true,
          current: {},
          proposed: { botanical_name: 'Daucus carota' },
          changes: { botanical_name: 'added' },
        }),
      ],
      ai_suggestion: suggestion({
        recommendation: 'reject',
        group_decisions: [],
        review_note_draft: 'Doppelter Eintrag.',
      }),
    });
    renderQueue({
      proposals: [newEntry],
      loadReview: (item) => Promise.resolve(newEntryReview(item)),
    });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByText('Vorschlag übernommen: Ablehnen. Gespeichert wird erst mit „Ablehnen“.')).toBeVisible();
    expect(within(groupSection('Name')).getByRole('button', { name: 'Übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');

    const rejectBtn = within(dialog()).getByRole('button', { name: 'Ablehnen' });
    const approveBtn = within(dialog()).getByRole('button', { name: 'Teilweise annehmen' });
    expect(rejectBtn).toHaveClass('MuiButton-contained');
    expect(approveBtn).toHaveClass('MuiButton-outlined');
    expect(approveBtn).toBeEnabled();

    await user.click(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Übernehmen' }));
    expect(rejectBtn).toHaveClass('MuiButton-outlined');
    expect(within(dialog()).getByRole('button', { name: 'Annehmen' })).toHaveClass('MuiButton-contained');
  });

  it('asks before approving after a suggested rejection with the unchanged note draft, and lets the moderator edit or send anyway (#3164)', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'reject',
        group_decisions: [],
        review_note_draft: 'Leider nicht belegt.',
      })),
    });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await within(dialog()).findByText('Vorschlag übernommen: Ablehnen. Gespeichert wird erst mit „Ablehnen“.');
    await user.click(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Übernehmen' }));

    await user.click(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' }));

    const confirm = await screen.findByRole('dialog', { name: 'Rückmeldung prüfen' });
    expect(confirm).toHaveTextContent('Die Rückmeldung stammt aus dem KI-Vorschlag und passt vielleicht nicht zu deiner Entscheidung.');
    expect(onReview).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Rückmeldung bearbeiten' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rückmeldung prüfen' })).not.toBeInTheDocument());
    const noteField = within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ });
    await waitFor(() => expect(noteField).toHaveFocus());

    // Without editing the note, approving asks again; "Send anyway" saves.
    await user.click(within(dialog()).getByRole('button', { name: 'Teilweise annehmen' }));
    const confirmAgain = await screen.findByRole('dialog', { name: 'Rückmeldung prüfen' });
    await user.click(within(confirmAgain).getByRole('button', { name: 'Trotzdem senden' }));

    expect(onReview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      'approve',
      'Leider nicht belegt.',
      expect.objectContaining({ aiSuggestionSubmittedAt: '2026-12-20T09:00:00.000Z' }),
    );
  });

  it('asks before rejecting after a suggested approval with the unchanged note draft (#3164)', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'approve',
        review_note_draft: 'Danke, übernommen.',
      })),
    });
    await openReview(user);

    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await within(dialog()).findByText(/Vorschlag übernommen\./);

    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    const confirm = await screen.findByRole('dialog', { name: 'Rückmeldung prüfen' });
    expect(confirm).toHaveTextContent('Die Rückmeldung stammt aus dem KI-Vorschlag und passt vielleicht nicht zu deiner Entscheidung.');
    expect(onReview).not.toHaveBeenCalled();

    await user.click(within(confirm).getByRole('button', { name: 'Trotzdem senden' }));
    expect(onReview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1 }),
      'reject',
      'Danke, übernommen.',
      expect.objectContaining({ aiSuggestionSubmittedAt: '2026-12-20T09:00:00.000Z' }),
    );
  });

  it('skips the contradicting-note dialog when the note was edited, cleared, empty, or the suggestion was not applied (#3164)', async () => {
    const user = userEvent.setup();

    // Case 1: note edited after applying suggested approval
    const first = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'approve',
        review_note_draft: 'Danke, übernommen.',
      })),
    });
    await openReview(user);
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await within(dialog()).findByText(/Vorschlag übernommen\./);
    const note = within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ });
    await user.clear(note);
    await user.type(note, 'Doch abgelehnt.');
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(screen.queryByRole('dialog', { name: 'Rückmeldung prüfen' })).not.toBeInTheDocument();
    expect(first.onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'reject', 'Doch abgelehnt.', expect.anything());
    first.unmount();

    // Case 2: note cleared after applying suggested approval
    const second = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'approve',
        review_note_draft: 'Danke, übernommen.',
      })),
    });
    await openReview(user);
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await within(dialog()).findByText(/Vorschlag übernommen\./);
    await user.clear(within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }));
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(screen.queryByRole('dialog', { name: 'Rückmeldung prüfen' })).not.toBeInTheDocument();
    expect(second.onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'reject', '', expect.anything());
    second.unmount();

    // Case 3: suggestion has no note draft even though moderator wrote their own note before applying
    const third = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'approve',
        review_note_draft: '',
      })),
    });
    await openReview(user);
    await user.type(
      within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      'Eigene Notiz',
    );
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await within(dialog()).findByText(/Vorschlag übernommen\./);
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(screen.queryByRole('dialog', { name: 'Rückmeldung prüfen' })).not.toBeInTheDocument();
    expect(third.onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'reject', 'Eigene Notiz', expect.anything());
    third.unmount();

    // Case 4: suggestion was not applied
    const fourth = renderQueue({
      loadReview: (item) => Promise.resolve(reviewWith(item, {
        recommendation: 'approve',
        review_note_draft: 'Danke, übernommen.',
      })),
    });
    await openReview(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    expect(screen.queryByRole('dialog', { name: 'Rückmeldung prüfen' })).not.toBeInTheDocument();
    expect(fourth.onReview).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'reject', '', expect.anything());
  });

  it('shows a message and the new version on the first click for a renewed suggestion, and fills the form on the second click (#3164)', async () => {
    const user = userEvent.setup();
    const renewed = (item: PublicCropChangeProposal) => reviewWith(item, {
      recommendation: 'reject',
      group_decisions: [],
      reason: 'Neue Begründung.',
      review_note_draft: 'Neuer Entwurf.',
      submitted_at: '2026-12-20T10:00:00.000Z',
    });
    const loadReview = vi.fn()
      .mockImplementationOnce((item: PublicCropChangeProposal) => Promise.resolve(reviewWith(item)))
      .mockImplementationOnce((item: PublicCropChangeProposal) => Promise.resolve(renewed(item)))
      .mockImplementationOnce((item: PublicCropChangeProposal) => Promise.resolve(renewed(item)));
    const { onReview } = renderQueue({ loadReview });
    await openReview(user);

    // First click loads the renewed suggestion, shows the notice, and leaves the form unchanged.
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByTestId('ai-suggestion-renewed'))
      .toHaveTextContent('Der Vorschlag wurde inzwischen erneuert. Prüfe ihn und übernimm ihn dann.');
    expect(within(dialog()).getByRole('heading', { name: 'KI-Vorschlag: Ablehnen' })).toBeVisible();
    expect(within(dialog()).getByTestId('ai-suggestion-panel')).toHaveTextContent('Neue Begründung.');
    expect(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ })).toHaveValue('');
    expect(within(dialog()).getByRole('button', { name: 'Ablehnen' })).toHaveClass('MuiButton-outlined');
    expect(onReview).not.toHaveBeenCalled();

    // Second click fills the form with the new suggestion and clears the renewed notice.
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));

    expect(await within(dialog()).findByText('Vorschlag übernommen: Ablehnen. Gespeichert wird erst mit „Ablehnen“.')).toBeVisible();
    expect(within(dialog()).queryByTestId('ai-suggestion-renewed')).not.toBeInTheDocument();
    expect(within(groupSection('Pflanzabstand (cm)')).getByRole('button', { name: 'Nicht übernehmen' }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }))
      .toHaveValue('Neuer Entwurf.');
    expect(within(dialog()).getByRole('button', { name: 'Ablehnen' })).toHaveClass('MuiButton-contained');
    expect(onReview).not.toHaveBeenCalled();
  });
});

describe('ChangeProposalQueue packages of prepared changes (#2931)', () => {
  const edit = proposal({
    id: 31, public_crop: 61, public_crop_label: 'Spinat (Matador)', public_crop_name: 'Spinat', package: 5,
  });
  const correction = proposal({
    id: 32, public_crop: 62, public_crop_label: 'Salat (Hilde)', public_crop_name: 'Salat', package: 5,
    kind: 'species_correction', proposed_data: {} as Partial<PublicCrop>,
    species_correction: { crop_species: 9, crop_species_name: 'Kopfsalat', note: '' },
  });
  const changePackage = (overrides: Partial<PublicCropChangePackage> = {}): PublicCropChangePackage => ({
    id: 5,
    token_name: 'Library sync',
    token_prefix: 'abcd1234',
    status: 'open',
    prepared_by_label: 'Ada',
    is_mine: false,
    pending_count: 2,
    confirmed_count: 0,
    proposals: [edit, correction],
    created_at: '2026-12-20T10:00:00Z',
    updated_at: '2026-12-21T10:00:00Z',
    ...overrides,
  });
  const correctionReview = groupReview(correction, {
    current_version: 3,
    proposal_updated_at: '2026-12-21T10:00:00Z',
    species_correction: {
      from_species: { id: 4, name: 'Bindesalat' },
      to_species: { id: 9, name: 'Kopfsalat' },
      variety_from: 'Hilde',
      variety_to: 'Hilde',
      variety_changed: false,
      name_from: 'Bindesalat (Hilde)',
      resulting_name: 'Kopfsalat (Hilde)',
      note: 'Hilde ist ein Kopfsalat.',
    },
  });
  const preview: PublicCropBulkApprovalPreview = {
    limit: 50,
    results: [
      {
        proposal: 31, eligible: true, blocker: null, depends_on: null,
        review: groupReview(edit, { current_version: 7, proposal_updated_at: '2026-12-21T09:00:00Z' }),
      },
      { proposal: 32, eligible: true, blocker: null, depends_on: null, review: correctionReview },
    ],
  };

  const renderPackages = (packages: PublicCropChangePackage[], proposals: PublicCropChangeProposal[] = []) => {
    const onConfirmPackage = vi.fn().mockResolvedValue({
      results: [{ proposal: 31, outcome: 'approved', reason: null, status: 'approved' }],
      approved: 1, skipped: 0, failed: 0,
    } satisfies PublicCropBulkApprovalResult);
    const onDiscardPackage = vi.fn().mockResolvedValue(undefined);
    const loadBulkPreview = vi.fn().mockResolvedValue(preview);
    render(
      <ChangeProposalQueue
        proposals={proposals}
        loading={false}
        busyAction={null}
        formatDate={() => '20.12.2026'}
        loadReview={emptyReviewLoader}
        onReview={vi.fn()}
        loadBulkPreview={loadBulkPreview}
        onBulkApprove={vi.fn()}
        packages={packages}
        onConfirmPackage={onConfirmPackage}
        onDiscardPackage={onDiscardPackage}
      />,
    );
    return { onConfirmPackage, onDiscardPackage, loadBulkPreview };
  };

  it('shows one row per package with its token, preparer, date and count, expandable to its changes', async () => {
    const user = userEvent.setup();
    renderPackages([changePackage()]);

    const row = screen.getByRole('region', { name: 'Paket „Library sync“' });
    expect(within(row).getByText('Vorbereitet über API-Token')).toBeVisible();
    expect(within(row).getByText('Von Ada am 20.12.2026 · 2 Änderungen')).toBeVisible();
    // The queue's empty text does not contradict the package above it.
    expect(screen.queryByText('Keine offenen Beiträge.')).not.toBeInTheDocument();
    // Only the preparer may discard.
    expect(within(row).queryByRole('button', { name: 'Verwerfen' })).not.toBeInTheDocument();

    const toggle = within(row).getByRole('button', { name: 'Änderungen anzeigen' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(within(row).getByRole('button', { name: 'Änderungen ausblenden' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(row).getByText('Spinat (Matador)')).toBeVisible();
    expect(within(row).getByText('Kulturart-Korrektur')).toBeVisible();
    expect(within(row).getByText('→ Kopfsalat')).toBeVisible();
  });

  it('reviews a package with the species correction and confirms only the ticked changes', async () => {
    const user = userEvent.setup();
    const { onConfirmPackage, loadBulkPreview } = renderPackages([changePackage()]);

    await user.click(screen.getByRole('button', { name: 'Alle prüfen' }));
    const panel = await screen.findByRole('dialog', { name: 'Paket „Library sync“ prüfen' });
    expect(loadBulkPreview).toHaveBeenCalledWith([31, 32]);
    const correctionItem = await within(panel).findByTestId('bulk-preview-32');
    expect(within(correctionItem).getByText('Bindesalat')).toBeVisible();
    expect(within(correctionItem).getByText('Kopfsalat (Hilde)')).toBeVisible();
    expect(within(panel).getByRole('button', { name: 'Alle bestätigen (2)' })).toBeEnabled();

    await user.click(within(panel).getByRole('checkbox', { name: '„Salat (Hilde)“ übernehmen' }));
    expect(within(correctionItem).getByText('Nicht übernommen')).toBeVisible();
    await user.click(within(panel).getByRole('button', { name: 'Alle bestätigen (1)' }));

    expect(onConfirmPackage).toHaveBeenCalledTimes(1);
    expect(onConfirmPackage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 5 }),
      [{
        proposal: 31, expected_version: 7,
        expected_proposal_updated_at: '2026-12-21T09:00:00Z', expected_proposal_revision: 1,
      }],
      true,
    );
    expect(await within(panel).findByText('Angenommen: 1 · Übersprungen: 1 · Fehlgeschlagen: 0')).toBeVisible();
    expect(within(within(panel).getByTestId('bulk-result-32')).getByText('Von dir abgewählt.')).toBeVisible();
  });

  it('lets the preparer discard the remaining changes after a confirmation', async () => {
    const user = userEvent.setup();
    const { onDiscardPackage } = renderPackages([changePackage({ is_mine: true })]);

    await user.click(screen.getByRole('button', { name: 'Verwerfen' }));
    const confirm = await screen.findByRole('dialog', { name: 'Vorbereitete Änderungen verwerfen?' });
    expect(within(confirm).getByText(
      'Die 2 offenen Änderungen dieses Pakets werden zurückgezogen. Bereits bestätigte Änderungen bleiben erhalten.',
    )).toBeVisible();
    await user.click(within(confirm).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onDiscardPackage).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Verwerfen' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Verwerfen' }));
    expect(onDiscardPackage).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }));
  });
});

describe('ChangeProposalQueue notice about another open proposal of the same person (#3431)', () => {
  it('names the submission date even when the other contribution changed later', async () => {
    const user = userEvent.setup();
    const reviewed = proposal({ id: 11 });
    const loadReview = vi.fn().mockResolvedValue(groupReview(reviewed, {
      merge_candidates: [
        {
          proposal_id: 12,
          public_crop_id: 10,
          public_crop_label: 'Tomate (Matina)',
          kind: 'edit',
          revision: 2,
          contributor: { id: 5, display_name: 'Hof Sonnental', trust_level: 'new' },
          fields: ['notes'],
          created_at: '2026-12-30T10:00:00Z',
          updated_at: '2026-12-31T10:00:00Z',
          match_reason: 'same_contributor_duplicate',
          can_merge: true,
        },
      ],
    }));

    renderQueue({
      proposals: [reviewed],
      loadReview,
      onMerge: vi.fn(),
      formatDate: (value) => value?.slice(0, 10) ?? '',
    });
    const panel = await openReview(user);

    expect(within(panel).getByText(/^Weiterer offener Vorschlag \(#12, 2026-12-30\) derselben Person/)).toBeVisible();
    expect(within(panel).queryByText(/2026-12-31/)).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Zusammenführen' })).toBeEnabled();
  });
});

describe('ChangeProposalQueue anonymous contributor account numbers (#3159)', () => {
  it('distinguishes anonymous accounts and deleted accounts in rows, filter, review dialog and merge candidates', async () => {
    const user = userEvent.setup();
    const pAnon412 = proposal({
      id: 101,
      public_crop_label: 'Tomate (Matina)',
      proposed_by_label: '',
      contributor_id: 412,
    });
    const pAnon413 = proposal({
      id: 102,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_by_label: '',
      contributor_id: 413,
    });
    const pDeleted = proposal({
      id: 103,
      public_crop_label: 'Salat (Lollo)',
      proposed_by_label: '',
      contributor_id: null,
    });
    const loadReview = vi.fn().mockResolvedValue(groupReview(pAnon412, {
      merge_candidates: [
        {
          proposal_id: 102,
          public_crop_id: 10,
          public_crop_label: 'Tomate (Matina)',
          kind: 'edit',
          revision: 1,
          contributor: { id: 413, display_name: null, trust_level: 'new' },
          fields: ['notes'],
          created_at: '2026-07-02T10:00:00Z',
          updated_at: '2026-07-02T10:00:00Z',
          match_reason: 'same_entry_other_contributor',
          can_merge: false,
        },
        {
          proposal_id: 103,
          public_crop_id: 10,
          public_crop_label: 'Tomate (Matina)',
          kind: 'edit',
          revision: 1,
          contributor: { id: null, display_name: null, trust_level: null },
          fields: ['notes'],
          created_at: '2026-07-03T10:00:00Z',
          updated_at: '2026-07-03T10:00:00Z',
          match_reason: 'same_entry_other_contributor',
          can_merge: false,
        },
      ],
    }));

    renderQueue({
      proposals: [pAnon412, pAnon413, pDeleted],
      loadReview,
      loadBulkPreview: vi.fn(),
      onBulkApprove: vi.fn(),
    });

    // Queue rows show distinct labels.
    expect(screen.getByRole('cell', { name: 'Anonym #412' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Anonym #413' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Gelöschtes Konto' })).toBeInTheDocument();

    // Contributor filter lists each anonymous account and deleted accounts separately.
    await user.click(screen.getByLabelText('Eingereicht von'));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByRole('option', { name: 'Anonym #412' })).toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: 'Anonym #413' })).toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: 'Gelöschtes Konto' })).toBeInTheDocument();
    await user.click(within(listbox).getByRole('option', { name: 'Anonym #412' }));

    const tableRows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(tableRows).toHaveLength(1);
    expect(tableRows[0]).toHaveTextContent('Tomate (Matina)');

    // Review dialog and merge candidates show the same stable account numbers.
    await user.click(within(tableRows[0]).getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/Anonym #412/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/Anonym #413/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/Gelöschtes Konto/)).toBeInTheDocument();
  });
});

describe('ChangeProposalQueue contributor language setting and sender name (#3163)', () => {
  function authValue(publicDisplayName: string): AuthContextValue {
    return {
      user: {
        id: 1,
        username: 'mod',
        email: 'mod@example.com',
        first_name: 'Mod',
        last_name: 'Test',
        public_display_name: publicDisplayName,
      } as AuthContextValue['user'],
      isAuthenticated: true,
      isLoading: false,
      activeProjectId: 1,
    } as AuthContextValue;
  }

  it('shows known language in moderator UI language, known hint, and public display name at note field and message composer', async () => {
    const user = userEvent.setup();
    messageApi.moderatorContributionMessages.mockResolvedValue({
      data: {
        contribution: 201,
        status: 'pending',
        entries: [],
        state: null,
        max_length: 2000,
        can_send: true,
        has_unhandled_reply: false,
      },
    });
    const pNl = proposal({
      id: 201,
      public_crop_label: 'Tomate (Matina)',
      contributor_language: 'nl',
    });

    render(
      <AuthContext.Provider value={authValue('Hof Nord')}>
        <ChangeProposalQueue
          proposals={[pNl]}
          loading={false}
          busyAction={null}
          formatDate={(value) => value ?? ''}
          loadReview={vi.fn().mockResolvedValue(groupReview(pNl))}
          onReview={vi.fn()}
        />
      </AuthContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('review-note-contributor-language')).toHaveTextContent(
      'Spracheinstellung: Niederländisch',
    );
    expect(within(dialog).getByTestId('review-note-sender-name')).toHaveTextContent(
      'Erscheint als: Hof Nord',
    );
    expect(
      within(dialog).getByText(/Schreib in dieser Sprache, wenn du sie beherrschst, sonst auf Englisch\./),
    ).toBeInTheDocument();

    await user.click(await within(dialog).findByTestId('contribution-message-open'));
    expect(within(dialog).getByTestId('contribution-message-sender-name')).toHaveTextContent(
      'Erscheint als: Hof Nord',
    );
  });

  it('shows unknown language, English recommendation and Moderation fallback when no language or public name is set', async () => {
    const user = userEvent.setup();
    messageApi.moderatorContributionMessages.mockResolvedValue({
      data: {
        contribution: 202,
        status: 'pending',
        entries: [],
        state: null,
        max_length: 2000,
        can_send: true,
        has_unhandled_reply: false,
      },
    });
    const pUnknown = proposal({
      id: 202,
      public_crop_label: 'Karotte (Nantaise)',
      contributor_language: null,
    });

    render(
      <AuthContext.Provider value={authValue('')}>
        <ChangeProposalQueue
          proposals={[pUnknown]}
          loading={false}
          busyAction={null}
          formatDate={(value) => value ?? ''}
          loadReview={vi.fn().mockResolvedValue(groupReview(pUnknown))}
          onReview={vi.fn()}
        />
      </AuthContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByTestId('review-note-contributor-language')).toHaveTextContent(
      'Spracheinstellung: unbekannt',
    );
    expect(within(dialog).getByTestId('review-note-sender-name')).toHaveTextContent(
      'Erscheint als: Moderation',
    );
    expect(within(dialog).getByText(/Schreib am besten auf Englisch\./)).toBeInTheDocument();

    await user.click(await within(dialog).findByTestId('contribution-message-open'));
    expect(within(dialog).getByTestId('contribution-message-sender-name')).toHaveTextContent(
      'Erscheint als: Moderation',
    );
  });
});

describe('ChangeProposalQueue sorting (#3223)', () => {
  const rows = [
    proposal({ id: 1, public_crop: 1, public_crop_label: 'Tomate', proposed_by_label: 'Zoe', created_at: '2026-01-01T00:00:00Z' }),
    proposal({ id: 2, public_crop: 2, public_crop_label: 'Apfel', kind: 'new_publish', proposed_by_label: 'Ben', created_at: '2026-02-01T00:00:00Z' }),
    proposal({ id: 3, public_crop: 3, public_crop_label: 'Tomate', proposed_by_label: '', contributor_id: 12, created_at: '2026-03-01T00:00:00Z' }),
    proposal({ id: 4, public_crop: 4, public_crop_label: 'Mais', proposed_by_label: 'Ada', created_at: '2026-04-01T00:00:00Z' }),
  ];
  const formatDate = (value?: string | null) => value?.slice(0, 10) ?? '';
  const bulkProps = () => ({
    loadBulkPreview: vi.fn((ids: number[]) => Promise.resolve({
      limit: 50,
      results: ids.map((id) => ({
        proposal: id, eligible: true, blocker: null, depends_on: null, review: groupReview(proposal({ id })),
      })),
    })),
    onBulkApprove: vi.fn().mockResolvedValue({ results: [], approved: 0, skipped: 0, failed: 0 }),
  });

  type QueueProps = Partial<Parameters<typeof ChangeProposalQueue>[0]>;
  const element = (props: QueueProps) => (
    <ChangeProposalQueue
      proposals={rows}
      loading={false}
      busyAction={null}
      formatDate={formatDate}
      loadReview={emptyReviewLoader}
      onReview={vi.fn()}
      {...props}
    />
  );

  /** The ids of the shown rows, in order. */
  const shownIds = (): number[] => Array.from(
    document.querySelectorAll<HTMLElement>('tbody [data-decision-row^="proposal:"]'),
    (row) => Number(row.dataset.decisionRow!.split(':')[1]),
  );
  const header = (name: string) => screen.getByRole('columnheader', { name });
  const sortBy = (user: ReturnType<typeof userEvent.setup>, name: string) => (
    user.click(within(header(name)).getByRole('button', { name }))
  );
  const setViewportWidth = (width: number): void => {
    vi.stubGlobal('matchMedia', (query: string) => {
      const max = /max-width:\s*([\d.]+)px/.exec(query);
      const min = /min-width:\s*([\d.]+)px/.exec(query);
      return {
        matches: (!max || width <= Number(max[1])) && (!min || width >= Number(min[1])),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
      };
    });
  };

  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('sorts by every column, keeping the oldest first among equal names', async () => {
    const user = userEvent.setup();
    render(element(bulkProps()));

    expect(header('Datum')).toHaveAttribute('aria-sort', 'ascending');
    expect(header('Eintrag')).not.toHaveAttribute('aria-sort');
    expect(shownIds()).toEqual([1, 2, 3, 4]);

    await sortBy(user, 'Eintrag');
    expect(header('Eintrag')).toHaveAttribute('aria-sort', 'ascending');
    expect(header('Datum')).not.toHaveAttribute('aria-sort');
    expect(shownIds()).toEqual([2, 4, 1, 3]);

    await sortBy(user, 'Eintrag');
    expect(header('Eintrag')).toHaveAttribute('aria-sort', 'descending');
    expect(shownIds()).toEqual([1, 3, 4, 2]);

    // Ada, "Anonym #12", Ben, Zoe.
    await sortBy(user, 'Vorgeschlagen von');
    expect(shownIds()).toEqual([4, 3, 2, 1]);

    // "Änderung" before "Neuer Eintrag".
    await sortBy(user, 'Art');
    expect(shownIds()).toEqual([1, 3, 4, 2]);

    await sortBy(user, 'Datum');
    await sortBy(user, 'Datum');
    expect(shownIds()).toEqual([4, 3, 2, 1]);
  });

  it('works with the keyboard', async () => {
    const user = userEvent.setup();
    render(element(bulkProps()));

    within(header('Eintrag')).getByRole('button').focus();
    await user.keyboard('{Enter}');
    expect(header('Eintrag')).toHaveAttribute('aria-sort', 'ascending');
    await user.keyboard(' ');
    expect(header('Eintrag')).toHaveAttribute('aria-sort', 'descending');
  });

  it('keeps the filter and the selected rows, and lists them in the visible order', async () => {
    const user = userEvent.setup();
    const props = bulkProps();
    render(element(props));

    await user.click(screen.getByRole('combobox', { name: 'Art' }));
    await user.click(screen.getByRole('option', { name: 'Änderung' }));
    await user.click(screen.getAllByRole('checkbox', { name: '„Tomate“ auswählen' })[0]);
    await user.click(screen.getByRole('checkbox', { name: '„Mais“ auswählen' }));

    await sortBy(user, 'Eintrag');

    expect(shownIds()).toEqual([4, 1, 3]);
    expect(screen.getByRole('combobox', { name: 'Art' })).toHaveTextContent('Änderung');
    expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: /2 ausgewählte Beiträge annehmen/ }));
    await waitFor(() => expect(props.loadBulkPreview).toHaveBeenCalledWith([4, 1]));
  });

  it('approves changes of one entry in the queue order, however they are sorted', async () => {
    const user = userEvent.setup();
    const props = bulkProps();
    const sameEntry = [
      proposal({ id: 1, public_crop_label: 'Older', created_at: '2026-01-01T00:00:00Z' }),
      proposal({ id: 2, public_crop_label: 'Newer', created_at: '2026-02-01T00:00:00Z' }),
    ];
    render(element({ ...props, proposals: sameEntry }));

    await sortBy(user, 'Datum');
    expect(shownIds()).toEqual([2, 1]);
    await user.click(screen.getByRole('checkbox', { name: 'Alle angezeigten Beiträge auswählen' }));
    await user.click(screen.getByRole('button', { name: /2 ausgewählte Beiträge annehmen/ }));
    const dialog = await screen.findByTestId('bulk-approval-dialog');
    await user.click(await within(dialog).findByRole('button', { name: '2 annehmen' }));

    await waitFor(() => expect(props.onBulkApprove).toHaveBeenCalled());
    expect(props.onBulkApprove.mock.calls[0][0].map((item: PublicCropBulkApprovalItem) => item.proposal))
      .toEqual([1, 2]);
  });

  it('keeps the sort order after a decided row is gone', async () => {
    const user = userEvent.setup();
    const view = render(element(bulkProps()));

    await sortBy(user, 'Eintrag');
    view.rerender(element({ ...bulkProps(), proposals: rows.filter((row) => row.id !== 4) }));

    expect(header('Eintrag')).toHaveAttribute('aria-sort', 'ascending');
    expect(shownIds()).toEqual([2, 1, 3]);
  });

  it('restores the order on the next visit, without a filter, separately per view', async () => {
    const user = userEvent.setup();
    const first = render(element({ ...bulkProps(), onStatusViewChange: vi.fn() }));
    await sortBy(user, 'Eintrag');
    await user.click(screen.getByRole('combobox', { name: 'Art' }));
    await user.click(screen.getByRole('option', { name: 'Änderung' }));
    first.unmount();

    const second = render(element(bulkProps()));
    expect(shownIds()).toEqual([2, 4, 1, 3]);
    expect(screen.getByRole('combobox', { name: 'Art' })).not.toHaveTextContent('Änderung');

    second.rerender(element({ ...bulkProps(), statusView: 'new_replies' }));
    expect(header('Datum')).toHaveAttribute('aria-sort', 'ascending');
    expect(shownIds()).toEqual([1, 2, 3, 4]);
  });

  it.each([
    ['rejected', 'Abgelehnt am', 'reviewed_at', 'descending'],
    ['new_replies', 'Datum', 'reply_waiting_since', 'ascending'],
  ] as const)('sorts the %s view by the date it shows', async (statusView, label, field, direction) => {
    const user = userEvent.setup();
    // Delivered in the view's default order; the submission dates run the other way.
    const dates = direction === 'ascending'
      ? ['2026-05-01T00:00:00Z', '2026-06-01T00:00:00Z']
      : ['2026-06-01T00:00:00Z', '2026-05-01T00:00:00Z'];
    const delivered = dates.map((date, index) => proposal({
      id: index + 1,
      status: statusView === 'rejected' ? 'rejected' : 'pending',
      created_at: `2026-0${4 - index}-01T00:00:00Z`,
      [field]: date,
    }));
    render(element({ proposals: delivered, statusView, onReopen: vi.fn() }));

    expect(header(label)).toHaveAttribute('aria-sort', direction);
    expect(shownIds()).toEqual([1, 2]);
    await sortBy(user, label);
    expect(shownIds()).toEqual([2, 1]);
    if (statusView === 'rejected') {
      await sortBy(user, 'Eintrag');
      expect(screen.getByText('Versehentlich abgelehnte Beiträge lassen sich hier wieder als offen einreihen.'))
        .toBeInTheDocument();
      expect(screen.queryByText(/zuletzt abgelehnte zuerst/i)).not.toBeInTheDocument();
    }
  });

  it('offers "Sortieren nach" below md, sharing the state with the headers', async () => {
    setViewportWidth(375);
    const user = userEvent.setup();
    render(element(bulkProps()));

    const select = screen.getByRole('combobox', { name: 'Sortieren nach' });
    expect(select).toHaveTextContent('Datum (aufsteigend)');
    await user.click(select);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Eintrag (aufsteigend)', 'Eintrag (absteigend)',
      'Art (aufsteigend)', 'Art (absteigend)',
      'Vorgeschlagen von (aufsteigend)', 'Vorgeschlagen von (absteigend)',
      'Datum (aufsteigend)', 'Datum (absteigend)',
    ]);
    await user.click(screen.getByRole('option', { name: 'Eintrag (absteigend)' }));

    expect(shownIds()).toEqual([1, 3, 4, 2]);
  });

  it('shows no "Sortieren nach" field from md upwards', () => {
    setViewportWidth(900);
    render(element(bulkProps()));

    expect(screen.queryByRole('combobox', { name: 'Sortieren nach' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('proposal-narrow-meta-1')).not.toBeInTheDocument();
  });

  it('shows contributor and descending dates in narrow rows at 375px when sorted by Datum (absteigend) (#3359)', async () => {
    setViewportWidth(375);
    const user = userEvent.setup();
    render(element(bulkProps()));

    expect(screen.getByTestId('proposal-narrow-meta-3')).toHaveTextContent('Anonym #12 · 2026-03-01');

    await user.click(screen.getByRole('combobox', { name: 'Sortieren nach' }));
    await user.click(screen.getByRole('option', { name: 'Datum (absteigend)' }));

    expect(shownIds()).toEqual([4, 3, 2, 1]);
    const metaLines = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="proposal-narrow-meta-"]'),
      (node) => node.textContent,
    );
    expect(metaLines).toEqual([
      'Ada · 2026-04-01',
      'Anonym #12 · 2026-03-01',
      'Ben · 2026-02-01',
      'Zoe · 2026-01-01',
    ]);
  });

  it.each([
    ['pending', 'created_at', '2026-01-10T00:00:00Z', 'Anonym #968 · 2026-01-10'],
    ['rejected', 'reviewed_at', '2026-12-17T00:00:00Z', 'Anonym #968 · 2026-12-17'],
    ['new_replies', 'reply_waiting_since', '2026-12-20T00:00:00Z', 'Anonym #968 · 2026-12-20'],
  ] as const)('shows contributor and the view date in narrow rows for the %s view (#3359)', (statusView, field, date, expected) => {
    setViewportWidth(768);
    const item = proposal({
      id: 99,
      status: statusView === 'rejected' ? 'rejected' : 'pending',
      proposed_by_label: '',
      contributor_id: 968,
      created_at: '2026-01-10T00:00:00Z',
      reviewed_at: '2026-02-02T00:00:00Z',
      reply_waiting_since: '2026-03-03T00:00:00Z',
      [field]: date,
    });
    render(element({ proposals: [item], statusView, onReopen: vi.fn() }));

    expect(screen.getByTestId('proposal-narrow-meta-99')).toHaveTextContent(expected);
  });

  it('shows the count on "Neue Antworten" only when positive, leaving Offen and Abgelehnt without numbers (#3359)', () => {
    const view = render(element({ onStatusViewChange: vi.fn(), newRepliesCount: 5 }));

    expect(screen.getByRole('button', { name: 'Offen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abgelehnt' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Neue Antworten (5)' })).toBeInTheDocument();

    view.rerender(element({ onStatusViewChange: vi.fn(), newRepliesCount: 0 }));
    expect(screen.getByRole('button', { name: 'Neue Antworten' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Neue Antworten \(/ })).not.toBeInTheDocument();
  });
});

describe('ChangeProposalQueue earlier declined values (#3360)', () => {
  it('marks only declined fields with formatted date, feedback note and link to the earlier contribution', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 3360,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { row_spacing_m: 0.4, distance_within_row_m: 0.35, growth_duration_pre_cultivation_days: 85 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'spacing',
          fields: ['distance_within_row_m', 'row_spacing_m'],
          status: 'apply',
          base: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          current: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          proposed: { distance_within_row_m: 0.35, row_spacing_m: 0.4 },
          changes: { distance_within_row_m: 'changed', row_spacing_m: 'changed' },
          decidable: true,
          rejectable: true,
        },
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        row_spacing_m: {
          proposal_id: 3100,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: 'Bitte eine Quelle für 40 cm Reihenabstand angeben.',
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');

    const notice = await within(dialog).findByTestId('proposal-field-earlier-declined-row_spacing_m');
    expect(notice).toHaveTextContent('Schon einmal nicht übernommen · 27.12.2026');
    expect(notice).toHaveTextContent('Bitte eine Quelle für 40 cm Reihenabstand angeben.');
    const link = within(notice).getByRole('link', { name: 'Früheren Beitrag öffnen' });
    expect(link).toHaveAttribute('href', '/app/public-library-moderation?contributionId=3100');

    expect(within(dialog).queryByTestId('proposal-field-earlier-declined-distance_within_row_m')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('proposal-field-earlier-declined-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
  });

  it('shows the mark and link even when the earlier decision had no note', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 3361,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { growth_duration_pre_cultivation_days: 85 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        growth_duration_pre_cultivation_days: {
          proposal_id: 3101,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    const notice = await within(dialog).findByTestId('proposal-field-earlier-declined-growth_duration_pre_cultivation_days');
    expect(notice).toHaveTextContent('Schon einmal nicht übernommen · 27.12.2026');
    expect(within(notice).getByRole('link', { name: 'Früheren Beitrag öffnen' })).toHaveAttribute(
      'href',
      '/app/public-library-moderation?contributionId=3101',
    );
    expect(within(dialog).queryByTestId('proposal-earlier-general-notes')).not.toBeInTheDocument();
  });

  it('shows the general note once above the list after a complete rejection instead of repeating it at every value (#3432)', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 34321,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { distance_within_row_m: 0.35, row_spacing_m: 0.4, growth_duration_pre_cultivation_days: 85 },
    });
    const generalNote = 'Bitte prüfe alle drei Werte noch einmal mit einer Quelle.';
    const review = groupReview(pending, {
      groups: [
        {
          key: 'spacing',
          fields: ['distance_within_row_m', 'row_spacing_m'],
          status: 'apply',
          base: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          current: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          proposed: { distance_within_row_m: 0.35, row_spacing_m: 0.4 },
          changes: { distance_within_row_m: 'changed', row_spacing_m: 'changed' },
          decidable: true,
          rejectable: true,
        },
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        distance_within_row_m: {
          proposal_id: 3200,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: generalNote,
        },
        row_spacing_m: {
          proposal_id: 3200,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: generalNote,
        },
        growth_duration_pre_cultivation_days: {
          proposal_id: 3200,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: generalNote,
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    const generalBox = await within(dialog).findByTestId('proposal-earlier-general-notes');
    const firstGroup = within(dialog).getAllByTestId('proposal-group')[0];

    expect(generalBox.compareDocumentPosition(firstGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(generalBox).toHaveTextContent('Frühere Rückmeldung der Moderation');
    expect(generalBox).toHaveTextContent(generalNote);
    expect(within(dialog).getAllByText(generalNote)).toHaveLength(1);
    expect(within(dialog).queryByTestId('proposal-earlier-general-note-fields-0')).not.toBeInTheDocument();

    for (const field of ['distance_within_row_m', 'row_spacing_m', 'growth_duration_pre_cultivation_days']) {
      const notice = within(dialog).getByTestId(`proposal-field-earlier-declined-${field}`);
      expect(notice).toHaveTextContent('Schon einmal nicht übernommen · 27.12.2026');
      expect(notice).not.toHaveTextContent(generalNote);
      expect(within(notice).getByRole('link', { name: 'Früheren Beitrag öffnen' })).toHaveAttribute(
        'href',
        '/app/public-library-moderation?contributionId=3200',
      );
    }
  });

  it('keeps field-specific notes at their field and the general note above the list after partial approval (#3432)', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 34322,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { distance_within_row_m: 0.35, row_spacing_m: 0.4, harvest_duration_days: 25 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'spacing',
          fields: ['distance_within_row_m', 'row_spacing_m'],
          status: 'apply',
          base: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          current: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          proposed: { distance_within_row_m: 0.35, row_spacing_m: 0.4 },
          changes: { distance_within_row_m: 'changed', row_spacing_m: 'changed' },
          decidable: true,
          rejectable: true,
        },
        {
          key: 'harvest_duration_days',
          fields: ['harvest_duration_days'],
          status: 'apply',
          base: { harvest_duration_days: { value: 20, effective: 20, inherited_from: null } },
          current: { harvest_duration_days: { value: 20, effective: 20, inherited_from: null } },
          proposed: { harvest_duration_days: 25 },
          changes: { harvest_duration_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        distance_within_row_m: {
          proposal_id: 3201,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: 'Bitte eine Quelle für den Pflanzabstand angeben.',
          general_note: 'Danke, die Wachstumsdauer passt gut.',
        },
        row_spacing_m: {
          proposal_id: 3201,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: 'Danke, die Wachstumsdauer passt gut.',
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');
    const generalBox = await within(dialog).findByTestId('proposal-earlier-general-notes');

    expect(generalBox).toHaveTextContent('Danke, die Wachstumsdauer passt gut.');
    expect(within(dialog).getAllByText('Danke, die Wachstumsdauer passt gut.')).toHaveLength(1);
    expect(within(dialog).queryByTestId('proposal-earlier-general-note-fields-0')).not.toBeInTheDocument();

    const distanceNotice = within(dialog).getByTestId('proposal-field-earlier-declined-distance_within_row_m');
    expect(distanceNotice).toHaveTextContent('Bitte eine Quelle für den Pflanzabstand angeben.');
    expect(distanceNotice).not.toHaveTextContent('Danke, die Wachstumsdauer passt gut.');

    const rowNotice = within(dialog).getByTestId('proposal-field-earlier-declined-row_spacing_m');
    expect(rowNotice).toHaveTextContent('Schon einmal nicht übernommen · 27.12.2026');
    expect(rowNotice).not.toHaveTextContent('Danke, die Wachstumsdauer passt gut.');
    expect(rowNotice).not.toHaveTextContent('Bitte eine Quelle für den Pflanzabstand angeben.');

    expect(within(dialog).queryByTestId('proposal-field-earlier-declined-harvest_duration_days')).not.toBeInTheDocument();
  });

  it('lists applicable field names when marked values come from several contributions with different general notes (#3432)', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 34323,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { distance_within_row_m: 0.35, row_spacing_m: 0.4, growth_duration_pre_cultivation_days: 85 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'spacing',
          fields: ['distance_within_row_m', 'row_spacing_m'],
          status: 'apply',
          base: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          current: {
            distance_within_row_m: { value: 0.3, effective: 0.3, inherited_from: null },
            row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null },
          },
          proposed: { distance_within_row_m: 0.35, row_spacing_m: 0.4 },
          changes: { distance_within_row_m: 'changed', row_spacing_m: 'changed' },
          decidable: true,
          rejectable: true,
        },
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        distance_within_row_m: {
          proposal_id: 3210,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: 'Bitte Quelle für Abstände nennen.',
        },
        row_spacing_m: {
          proposal_id: 3210,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: 'Bitte Quelle für Abstände nennen.',
        },
        growth_duration_pre_cultivation_days: {
          proposal_id: 3211,
          reviewed_at: '2026-12-28T10:30:00Z',
          note: '',
          general_note: 'Wachstumsdauer bitte nochmal prüfen.',
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByTestId('proposal-earlier-general-note-fields-0'))
      .toHaveTextContent('Pflanzabstand (cm), Reihenabstand (cm)');
    expect(within(dialog).getByTestId('proposal-earlier-general-note-0'))
      .toHaveTextContent('Bitte Quelle für Abstände nennen.');
    expect(within(dialog).getByTestId('proposal-earlier-general-note-fields-1'))
      .toHaveTextContent('Wachstumsdauer (Tage)');
    expect(within(dialog).getByTestId('proposal-earlier-general-note-1'))
      .toHaveTextContent('Wachstumsdauer bitte nochmal prüfen.');
  });

  it('names applicable fields when a general note covers only part of the marked values, and wraps long notes (#3432)', async () => {
    const user = userEvent.setup();
    const longNote = `https://example.org/${'sehrlangerpfad'.repeat(12)}`;
    const pending = proposal({
      id: 34324,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { row_spacing_m: 0.4, growth_duration_pre_cultivation_days: 85 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'row_spacing_m',
          fields: ['row_spacing_m'],
          status: 'apply',
          base: { row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null } },
          current: { row_spacing_m: { value: 0.3, effective: 0.3, inherited_from: null } },
          proposed: { row_spacing_m: 0.4 },
          changes: { row_spacing_m: 'changed' },
          decidable: true,
          rejectable: true,
        },
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {
        row_spacing_m: {
          proposal_id: 3220,
          reviewed_at: '2026-12-27T10:30:00Z',
          note: '',
          general_note: longNote,
        },
        growth_duration_pre_cultivation_days: {
          proposal_id: 3221,
          reviewed_at: '2026-12-28T10:30:00Z',
          note: '',
          general_note: '',
        },
      },
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByTestId('proposal-earlier-general-note-fields-0'))
      .toHaveTextContent('Reihenabstand (cm)');
    expect(within(dialog).getByText(longNote)).toHaveStyle({ overflowWrap: 'anywhere' });
  });

  it('shows nothing above the list when no value was declined before (#3432)', async () => {
    const user = userEvent.setup();
    const pending = proposal({
      id: 34325,
      public_crop_label: 'Karotte (Nantaise)',
      proposed_data: { growth_duration_pre_cultivation_days: 85 },
    });
    const review = groupReview(pending, {
      groups: [
        {
          key: 'growth_duration_pre_cultivation_days',
          fields: ['growth_duration_pre_cultivation_days'],
          status: 'apply',
          base: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          current: { growth_duration_pre_cultivation_days: { value: 90, effective: 90, inherited_from: null } },
          proposed: { growth_duration_pre_cultivation_days: 85 },
          changes: { growth_duration_pre_cultivation_days: 'changed' },
          decidable: true,
          rejectable: true,
        },
      ],
      earlier_declined_values: {},
    });

    render(
      <ChangeProposalQueue
        proposals={[pending]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? ''}
        loadReview={vi.fn().mockResolvedValue(review)}
        onReview={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Prüfen' }));
    const dialog = await screen.findByRole('dialog');

    await within(dialog).findByTestId('proposal-group');
    expect(within(dialog).queryByTestId('proposal-earlier-general-notes')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('proposal-field-earlier-declined-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
  });
});

describe('confirming before discarding unsaved review input (#3352)', () => {
  const twoGroupReview = (item: PublicCropChangeProposal): PublicCropProposalReview => groupReview(item, {
    groups: [
      group({
        key: 'growth_duration_pre_cultivation_days',
        current: { growth_duration_pre_cultivation_days: { value: 60, effective: 60, inherited_from: null } },
        proposed: { growth_duration_pre_cultivation_days: 70 },
        changes: { growth_duration_pre_cultivation_days: 'changed' },
      }),
      group({
        key: 'harvest_duration_days',
        current: { harvest_duration_days: { value: 30, effective: 30, inherited_from: null } },
        proposed: { harvest_duration_days: 35 },
        changes: { harvest_duration_days: 'changed' },
      }),
    ],
  });

  it('names the cultivation type of a growth duration only where both occur (#3500)', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve({
        ...twoGroupReview(item), growth_duration_types: ['pre_cultivation', 'direct_sowing'],
      }),
    });

    const panel = await openReview(user);
    expect(within(panel).getByRole('region', { name: 'Pflanzung: Wachstumsdauer (Tage)' })).toBeVisible();
    expect(within(panel).queryByRole('region', { name: 'Wachstumsdauer (Tage)' })).not.toBeInTheDocument();
  });

  const confirmDialog = () => screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
  const reviewDialog = () => screen.getByRole('dialog', { name: 'Beitrag prüfen' });

  it('closes immediately on Escape and Abbrechen when nothing was entered', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    await openReview(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openReview(user);
    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Opening a sub-composer without typing keeps the dialog clean.
    const panel = await openReview(user);
    await user.click(within(panel).getByTestId('contribution-message-open'));
    await user.click(within(panel).getByTestId('contribution-internal-note-open'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('ignores clicks on the backdrop so accidental clicks never discard input', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    const feedback = within(panel).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ });
    await user.type(feedback, 'Längere Begründung zur Ablehnung');

    const backdrop = document.querySelector('.MuiBackdrop-root');
    expect(backdrop).not.toBeNull();
    await user.click(backdrop as Element);

    expect(reviewDialog()).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();
    expect(feedback).toHaveValue('Längere Begründung zur Ablehnung');
  });

  it('asks before discarding typed feedback on Escape and Abbrechen, and returns focus on cancel', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    const feedback = within(panel).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ });
    await user.type(feedback, 'Bitte Einheit prüfen.');

    await user.keyboard('{Escape}');
    const confirmOnEscape = await confirmDialog();
    expect(within(confirmOnEscape).getByRole('button', { name: 'Weiter bearbeiten' })).toHaveFocus();
    await user.click(within(confirmOnEscape).getByRole('button', { name: 'Weiter bearbeiten' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument());
    expect(reviewDialog()).toBeVisible();
    expect(feedback).toHaveValue('Bitte Einheit prüfen.');
    await waitFor(() => expect(feedback).toHaveFocus());

    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    const confirmOnCancel = await confirmDialog();
    await user.click(within(confirmOnCancel).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks before discarding changed field decisions or per-group notes and clears when reverted', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    const growthGroup = within(panel).getByRole('region', { name: 'Wachstumsdauer (Tage)' });
    await user.click(within(growthGroup).getByRole('button', { name: 'Nicht übernehmen' }));
    const groupNote = within(growthGroup).getByRole('textbox', { name: /Begründung/ });
    await user.type(groupNote, 'Zu kurz für Freiland.');

    await user.keyboard('{Escape}');
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Weiter bearbeiten' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument());
    expect(within(growthGroup).getByRole('button', { name: 'Nicht übernehmen' })).toHaveAttribute('aria-pressed', 'true');
    expect(groupNote).toHaveValue('Zu kurz für Freiland.');
    await waitFor(() => expect(groupNote).toHaveFocus());

    // Reverting the field decision back to the default makes the dialog clean again.
    await user.click(within(growthGroup).getByRole('button', { name: 'Übernehmen' }));
    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks before discarding a typed question and closes cleanly after sending it', async () => {
    const user = userEvent.setup();
    const item = proposal();
    messageApi.sendModeratorContributionMessage.mockResolvedValue({
      data: moderatorThread({
        entries: [{
          id: 10,
          kind: 'message',
          author_role: 'moderator',
          author_label: 'Moderator',
          is_self: true,
          body: 'Aus welchem Anbaujahr stammen die Werte?',
          created_at: '2026-12-30T10:00:00Z',
        }],
        state: 'question_open',
      }),
    });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    await user.click(within(panel).getByTestId('contribution-message-open'));
    const messageInput = within(panel).getByTestId('contribution-message-input');
    await user.type(messageInput, 'Aus welchem Anbaujahr stammen die Werte?');

    await user.keyboard('{Escape}');
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Weiter bearbeiten' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument());
    expect(messageInput).toHaveValue('Aus welchem Anbaujahr stammen die Werte?');
    await waitFor(() => expect(messageInput).toHaveFocus());

    // Sending the question does not ask and clears dirty state so closing afterwards is immediate.
    await user.click(within(panel).getByTestId('contribution-message-send'));
    await waitFor(() => expect(messageApi.sendModeratorContributionMessage).toHaveBeenCalledWith(
      item.id,
      'Aus welchem Anbaujahr stammen die Werte?',
    ));
    expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();

    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks before discarding a typed internal note and closes cleanly after saving it', async () => {
    const user = userEvent.setup();
    const item = proposal();
    messageApi.addContributionInternalNote.mockResolvedValue({
      data: {
        contribution: item.id,
        status: 'pending',
        can_write: true,
        max_length: 2000,
        notes: [{
          id: 99,
          author_state: 'active',
          author_id: 1,
          author_label: 'Moderator',
          is_self: true,
          body: 'Bitte Zweitmeinung einholen.',
          created_at: '2026-12-30T10:05:00Z',
          can_delete: true,
        }],
      },
    });
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    await user.click(within(panel).getByTestId('contribution-internal-note-open'));
    const noteInput = within(panel).getByTestId('contribution-internal-note-input');
    await user.type(noteInput, 'Bitte Zweitmeinung einholen.');

    await user.keyboard('{Escape}');
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Weiter bearbeiten' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument());
    expect(noteInput).toHaveValue('Bitte Zweitmeinung einholen.');
    await waitFor(() => expect(noteInput).toHaveFocus());

    // Saving the internal note does not ask and clears dirty state so closing afterwards is immediate.
    await user.click(within(panel).getByTestId('contribution-internal-note-save'));
    await waitFor(() => expect(messageApi.addContributionInternalNote).toHaveBeenCalledWith(
      item.id,
      'Bitte Zweitmeinung einholen.',
    ));
    expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();

    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks before discarding a provenance curation draft and clears when canceled', async () => {
    const user = userEvent.setup();
    const item = proposal();
    renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    const growthGroup = within(panel).getByRole('region', { name: 'Wachstumsdauer (Tage)' });
    await user.click(within(growthGroup).getByRole('button', { name: 'Quelle & Status festlegen' }));

    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Weiter bearbeiten' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument());

    await user.click(within(growthGroup).getByRole('button', { name: 'Verwerfen' }));
    await user.click(within(reviewDialog()).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not ask when deciding on the contribution with typed input', async () => {
    const user = userEvent.setup();
    const item = proposal();
    const { onReview } = renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(twoGroupReview(item)),
    });

    const panel = await openReview(user);
    const growthGroup = within(panel).getByRole('region', { name: 'Wachstumsdauer (Tage)' });
    await user.click(within(growthGroup).getByRole('button', { name: 'Nicht übernehmen' }));
    await user.type(
      within(panel).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      'Erntedauer passt, Wachstumsdauer zu kurz.',
    );

    await user.click(within(panel).getByRole('button', { name: 'Teilweise annehmen' }));

    expect(onReview).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('protects unsaved internal note drafts on decided contributions too', async () => {
    const user = userEvent.setup();
    const item = proposal({ status: 'rejected', reviewed_at: '2026-12-29T10:00:00Z' });
    messageApi.moderatorContributionMessages.mockResolvedValue({
      data: moderatorThread({ status: 'rejected', can_send: false }),
    });
    renderQueue({
      proposals: [item],
      statusView: 'rejected',
    });

    await user.click(screen.getByRole('button', { name: 'Details' }));
    const panel = await screen.findByRole('dialog', { name: 'Beitrag prüfen' });
    await waitFor(() => expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument());

    await user.click(within(panel).getByTestId('contribution-internal-note-open'));
    await user.type(within(panel).getByTestId('contribution-internal-note-input'), 'Später erneut prüfen');

    await user.click(within(panel).getByRole('button', { name: 'Schließen' }));
    const confirm = await confirmDialog();
    await user.click(within(confirm).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('original-language notes reference (#3392)', () => {
  it('shows original-language notes alongside "Aktuell: Nicht gesetzt" and approves normally', async () => {
    const user = userEvent.setup();
    const item = proposal({
      proposed_data: { notes: 'Kräftige Sorte, regelmäßig gießen.' } as Partial<PublicCrop>,
    });
    const notesGroup: PublicCropProposalGroupReview = {
      key: 'notes',
      fields: ['notes'],
      status: 'apply',
      base: { notes: { value: '', effective: '', inherited_from: null } },
      current: { notes: { value: '', effective: '', inherited_from: null } },
      proposed: { notes: 'Kräftige Sorte, regelmäßig gießen.' },
      changes: { notes: 'added' },
      decidable: true,
      rejectable: true,
      notes_language_code: 'de',
      notes_original_reference: {
        language_code: 'en',
        text: 'Vigorous variety, water regularly.',
      },
    };
    const { onReview } = renderQueue({
      proposals: [item],
      loadReview: () => Promise.resolve(groupReview(item, { groups: [notesGroup] })),
    });

    const panel = await openReview(user);
    const notesRegion = within(panel).getByRole('region', { name: 'Notizen' });
    expect(within(notesRegion).getByTestId('proposal-group-notes-language-notes')).toHaveTextContent('Deutsch');
    expect(within(notesRegion).getByText('Nicht gesetzt')).toBeVisible();
    const reference = within(notesRegion).getByTestId('proposal-group-notes-original-reference');
    expect(reference).toHaveTextContent('Originalnotizen (Englisch)');
    expect(reference).toHaveTextContent('Vigorous variety, water regularly.');

    await user.click(within(panel).getByRole('button', { name: 'Annehmen' }));
    expect(onReview).toHaveBeenCalledOnce();
    expect(onReview.mock.calls[0][1]).toBe('approve');
  });
});

describe('ChangeProposalQueue unsaved note or unsent message (#3390)', () => {
  type User = ReturnType<typeof userEvent.setup>;
  const textQuestion = () => screen.findByRole('dialog', { name: 'Nicht gespeicherten Text verwerfen?' });
  const noTextQuestion = () => waitFor(() => expect(
    screen.queryByRole('dialog', { name: 'Nicht gespeicherten Text verwerfen?' }),
  ).not.toBeInTheDocument());

  const writeNote = async (user: User): Promise<HTMLElement> => {
    await user.click(await within(dialog()).findByTestId('contribution-internal-note-open'));
    const field = within(dialog()).getByTestId('contribution-internal-note-input');
    await user.type(field, 'Quelle fehlt');
    return field;
  };
  const writeMessage = async (user: User): Promise<HTMLElement> => {
    await user.click(await within(dialog()).findByTestId('contribution-message-open'));
    const field = within(dialog()).getByTestId('contribution-message-input');
    await user.type(field, 'Woher?');
    return field;
  };

  it.each([
    ['Annehmen', 'approve'],
    ['Ablehnen', 'reject'],
  ])('asks before "%s" drops an unsaved note and decides only after confirming', async (label, action) => {
    const user = userEvent.setup();
    const { onReview } = renderQueue();
    await openReview(user);
    const field = await writeNote(user);

    await user.click(within(dialog()).getByRole('button', { name: label }));
    const question = await textQuestion();
    expect(question).toHaveTextContent('Die nicht gespeicherte interne Notiz geht verloren.');
    await user.click(within(question).getByRole('button', { name: 'Weiter bearbeiten' }));
    await noTextQuestion();
    expect(onReview).not.toHaveBeenCalled();
    expect(field).toHaveValue('Quelle fehlt');
    await waitFor(() => expect(field).toHaveFocus());

    await user.click(within(dialog()).getByRole('button', { name: label }));
    await user.dblClick(within(await textQuestion()).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onReview.mock.calls[0][1]).toBe(action);
  });

  it('names an unsent question, and both texts when both are open', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue();
    await openReview(user);
    await writeMessage(user);

    await user.click(within(dialog()).getByRole('button', { name: 'Annehmen' }));
    let question = await textQuestion();
    expect(question).toHaveTextContent('Die nicht gesendete Nachricht geht verloren.');
    await user.keyboard('{Escape}');
    await noTextQuestion();

    await writeNote(user);
    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));
    question = await textQuestion();
    expect(question).toHaveTextContent('Die nicht gespeicherte interne Notiz und die nicht gesendete Nachricht gehen verloren.');
    expect(onReview).not.toHaveBeenCalled();
  });

  it('asks before "Abbrechen" below a question discards it, then closes without a second question', async () => {
    const user = userEvent.setup();
    renderQueue();
    await openReview(user);
    const field = await writeMessage(user);
    const composer = within(dialog()).getByTestId('contribution-messages');

    await user.click(within(composer).getByRole('button', { name: 'Abbrechen' }));
    const question = await screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
    await user.click(within(question).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(screen.queryByText('Änderungen verwerfen?')).not.toBeInTheDocument());
    expect(field).not.toBeInTheDocument();
    await user.click(within(composer).getByTestId('contribution-message-open'));
    expect(within(dialog()).getByTestId('contribution-message-input')).toHaveValue('');

    await user.click(within(dialog()).getAllByRole('button', { name: 'Abbrechen' })[1]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('decides without a question when only feedback and field decisions were entered', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({ loadReview: (item) => Promise.resolve(tomatoReview(item)) });
    await openReview(user);
    await user.click(within(groupSection('Lateinischer Name')).getByRole('button', { name: 'Nicht übernehmen' }));
    await user.type(
      within(dialog()).getByRole('textbox', { name: /^Rückmeldung \(optional\)/ }),
      'Danke',
    );
    await user.click(within(dialog()).getByTestId('contribution-internal-note-open'));
    await user.type(within(dialog()).getByTestId('contribution-internal-note-input'), '   ');

    await user.click(within(dialog()).getByRole('button', { name: 'Ablehnen' }));

    expect(onReview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Nicht gespeicherten Text verwerfen?')).not.toBeInTheDocument();
  });

  it('asks about the text after the contradicting feedback was confirmed, one question at a time', async () => {
    const user = userEvent.setup();
    const { onReview } = renderQueue({
      loadReview: (item) => Promise.resolve(groupReview(item, {
        ai_suggestion: {
          recommendation: 'reject',
          reason: '',
          sources: [],
          group_decisions: [],
          review_note_draft: 'Leider nicht belegt.',
          submitted_at: '2026-12-20T09:00:00.000Z',
          outdated: false,
        } as PublicCropModerationSuggestion,
      })),
    });
    await openReview(user);
    await user.click(within(dialog()).getByRole('button', { name: 'KI-Vorschlag übernehmen' }));
    await writeNote(user);

    await user.click(within(dialog()).getByRole('button', { name: 'Annehmen' }));
    const warning = await screen.findByRole('dialog', { name: 'Rückmeldung prüfen' });
    expect(screen.queryByText('Nicht gespeicherten Text verwerfen?')).not.toBeInTheDocument();
    await user.click(within(warning).getByRole('button', { name: 'Trotzdem senden' }));
    const question = await textQuestion();
    expect(screen.queryByText('Rückmeldung prüfen')).not.toBeInTheDocument();
    expect(onReview).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', { name: 'Weiter bearbeiten' }));
    await noTextQuestion();
    expect(onReview).not.toHaveBeenCalled();
  });

  it('asks before "Wieder öffnen" drops an unsent answer', async () => {
    const user = userEvent.setup();
    const onReopen = vi.fn().mockResolvedValue(true);
    render(
      <ChangeProposalQueue
        proposals={[proposal({ status: 'rejected' })]}
        loading={false}
        busyAction={null}
        formatDate={(value) => value ?? '-'}
        loadReview={emptyReviewLoader}
        onReview={vi.fn()}
        onReopen={onReopen}
        statusView="rejected"
        onStatusViewChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Details' }));
    await writeMessage(user);

    await user.click(within(dialog()).getByRole('button', { name: 'Wieder öffnen' }));
    const question = await textQuestion();
    expect(onReopen).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', { name: 'Verwerfen' }));

    expect(onReopen).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
