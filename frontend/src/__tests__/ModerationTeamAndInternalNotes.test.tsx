import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { publicCropAPI, publicLibraryModeratorAPI } from '../api/api';
import type { PublicCropChangeProposal } from '../api/types';
import ChangeProposalBulkApprovalDialog from '../crop-library/components/ChangeProposalBulkApprovalDialog';
import ContributionInternalNotes from '../crop-library/components/ContributionInternalNotes';
import ModerationTeamCard from '../crop-library/components/ModerationTeamCard';
import { hasInternalNotes } from '../crop-library/changeProposalBulk';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    publicLibraryModeratorAPI: {
      ...actual.publicLibraryModeratorAPI,
      team: vi.fn(),
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      contributionInternalNotes: vi.fn(),
      addContributionInternalNote: vi.fn(),
      deleteContributionInternalNote: vi.fn(),
    },
  };
});

const mockedTeam = vi.mocked(publicLibraryModeratorAPI.team);
const mockedListNotes = vi.mocked(publicCropAPI.contributionInternalNotes);
const mockedAddNote = vi.mocked(publicCropAPI.addContributionInternalNote);
const mockedDeleteNote = vi.mocked(publicCropAPI.deleteContributionInternalNote);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ModerationTeamCard (#3166)', () => {
  it('renders names, languages, admin chip, and Moderator #id fallback without emails', async () => {
    mockedTeam.mockResolvedValue({
      data: {
        members: [
          { user_id: 1, name: 'Anna Team', languages: ['de', 'en'], is_admin: true },
          { user_id: 12, name: '', languages: [], is_admin: false },
        ],
      },
    } as never);

    render(<ModerationTeamCard refreshToken={0} />);

    expect(await screen.findByText('Moderationsteam')).toBeInTheDocument();
    expect(screen.getByText('Anna Team')).toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
    expect(screen.getByText('Moderator #12')).toBeInTheDocument();
    expect(screen.getByText('Deutsch, Englisch')).toBeInTheDocument();
  });
});

describe('ContributionInternalNotes (#3166)', () => {
  it('renders distinct heading, helper wording, author states, save and confirmed delete', async () => {
    mockedListNotes.mockResolvedValue({
      data: {
        contribution: 55,
        status: 'pending',
        can_write: true,
        max_length: 2000,
        notes: [
          {
            id: 1,
            author_state: 'active',
            author_id: 7,
            author_label: 'Team Alpha',
            is_self: true,
            body: 'Bitte Quelle prüfen.',
            created_at: '2026-12-27T10:00:00Z',
            can_delete: true,
          },
          {
            id: 2,
            author_state: 'former_moderator',
            author_id: null,
            author_label: '',
            is_self: false,
            body: 'Rückfrage war schon geklärt.',
            created_at: '2026-12-27T10:05:00Z',
            can_delete: false,
          },
          {
            id: 3,
            author_state: 'deleted',
            author_id: null,
            author_label: '',
            is_self: false,
            body: 'Alte Notiz.',
            created_at: '2026-12-27T10:10:00Z',
            can_delete: false,
          },
        ],
      },
    } as never);
    mockedAddNote.mockResolvedValue({
      data: {
        contribution: 55,
        status: 'pending',
        can_write: true,
        max_length: 2000,
        notes: [
          {
            id: 1,
            author_state: 'active',
            author_id: 7,
            author_label: 'Team Alpha',
            is_self: true,
            body: 'Neue interne Info',
            created_at: '2026-12-27T10:15:00Z',
            can_delete: true,
          },
        ],
      },
    } as never);
    mockedDeleteNote.mockResolvedValue({
      data: {
        contribution: 55,
        status: 'pending',
        can_write: true,
        max_length: 2000,
        notes: [],
      },
    } as never);

    const onCountChange = vi.fn();
    render(<ContributionInternalNotes contributionId={55} onCountChange={onCountChange} />);

    expect(await screen.findByText('Interne Notizen')).toBeInTheDocument();
    expect(screen.getByText('Nur für Moderatoren sichtbar')).toBeInTheDocument();
    expect(screen.getByText(/Team Alpha/)).toBeInTheDocument();
    expect(screen.getByText(/Ehemaliger Moderator/)).toBeInTheDocument();
    expect(screen.getByText(/Gelöschtes Konto/)).toBeInTheDocument();

    // The input opens only on demand, focused and with the data-request hint.
    expect(screen.queryByTestId('contribution-internal-note-input')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Interne Notiz hinzufügen' }));
    expect(screen.getByTestId('contribution-internal-note-input')).toHaveFocus();
    expect(screen.getByText(/Bitte sachlich bleiben: Notizen können/)).toBeInTheDocument();

    // Cancel asks first; discarding closes the field, clears it and returns focus to the button.
    fireEvent.change(screen.getByTestId('contribution-internal-note-input'), {
      target: { value: 'Entwurf' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    const question = await screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
    fireEvent.click(within(question).getByRole('button', { name: 'Verwerfen' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByTestId('contribution-internal-note-input')).not.toBeInTheDocument();
    const addButton = screen.getByRole('button', { name: 'Interne Notiz hinzufügen' });
    await waitFor(() => expect(addButton).toHaveFocus());
    fireEvent.click(addButton);
    expect(screen.getByTestId('contribution-internal-note-input')).toHaveValue('');

    // Empty submit shows field error without calling API.
    fireEvent.click(screen.getByTestId('contribution-internal-note-save'));
    expect(screen.getByText('Bitte schreibe eine Notiz.')).toBeInTheDocument();
    expect(mockedAddNote).not.toHaveBeenCalled();

    // Valid submit calls API with trimmed text.
    fireEvent.change(screen.getByTestId('contribution-internal-note-input'), {
      target: { value: '  Neue interne Info  ' },
    });
    fireEvent.click(screen.getByTestId('contribution-internal-note-save'));
    await waitFor(() => expect(mockedAddNote).toHaveBeenCalledWith(55, 'Neue interne Info'));
    expect(onCountChange).toHaveBeenCalled();

    // Saving closes the input and returns focus to the button.
    await waitFor(() => expect(
      screen.getByRole('button', { name: 'Interne Notiz hinzufügen' }),
    ).toHaveFocus());
    expect(screen.queryByTestId('contribution-internal-note-input')).not.toBeInTheDocument();

    // Delete asks for confirmation first.
    fireEvent.click(screen.getByRole('button', { name: 'Interne Notiz löschen' }));
    const dialog = await screen.findByRole('dialog', { name: 'Interne Notiz löschen?' });
    expect(mockedDeleteNote).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(mockedDeleteNote).toHaveBeenCalledWith(55, 1));
  });

  describe('keyboard focus after deleting a note (#3391)', () => {
    const note = (id: number, canDelete = true) => ({
      id, author_state: 'active', author_id: 7, author_label: 'Team Alpha', is_self: canDelete,
      body: `Notiz ${id}`, created_at: '2026-12-27T10:00:00Z', can_delete: canDelete,
    });
    const payload = (...ids: number[]) => ({
      data: {
        contribution: 57, status: 'pending', can_write: true, max_length: 2000,
        notes: ids.map((id) => note(id, id !== 2)),
      },
    } as never);
    const trash = (id: number) => screen.getByTestId(`internal-note-delete-${id}`);
    const addButton = () => screen.getByRole('button', { name: 'Interne Notiz hinzufügen' });
    const renderNotes = async (...ids: number[]) => {
      mockedListNotes.mockResolvedValue(payload(...ids));
      const user = userEvent.setup();
      render(<><ContributionInternalNotes contributionId={57} /><button type="button">Elsewhere</button></>);
      await screen.findByText('Notiz 1');
      return user;
    };
    const openConfirmation = async (user: ReturnType<typeof userEvent.setup>, id: number) => {
      trash(id).focus();
      await user.keyboard('{Enter}');
      return screen.findByRole('dialog', { name: 'Interne Notiz löschen?' });
    };
    const confirm = async (user: ReturnType<typeof userEvent.setup>, id: number) => {
      const dialog = await openConfirmation(user, id);
      within(dialog).getByRole('button', { name: 'Löschen' }).focus();
      await user.keyboard('{Enter}');
    };

    it('moves to the next own note, then to the add button', async () => {
      const user = await renderNotes(1, 2, 3);
      mockedDeleteNote.mockResolvedValueOnce(payload(2, 3)).mockResolvedValueOnce(payload(2));

      await confirm(user, 1);
      await waitFor(() => expect(trash(3)).toHaveFocus());

      await confirm(user, 3);
      await waitFor(() => expect(addButton()).toHaveFocus());
    });

    it('moves to the previous own note after deleting the last one', async () => {
      const user = await renderNotes(1, 2, 3);
      mockedDeleteNote.mockResolvedValue(payload(1, 2));

      await confirm(user, 3);

      await waitFor(() => expect(trash(1)).toHaveFocus());
    });

    it('stays on the same button after canceling or a failed deletion', async () => {
      const user = await renderNotes(1, 3);
      const dialog = await openConfirmation(user, 1);
      const cancel = within(dialog).getByRole('button', { name: 'Abbrechen' });
      await waitFor(() => expect(cancel).toHaveFocus());
      await user.keyboard('{Enter}');
      await waitFor(() => expect(trash(1)).toHaveFocus());

      mockedDeleteNote.mockRejectedValue(new Error('offline'));
      await confirm(user, 1);
      await waitFor(() => expect(trash(1)).toHaveFocus());
      expect(mockedDeleteNote).toHaveBeenCalledTimes(1);
    });

    it('leaves the focus where the moderator moved it meanwhile', async () => {
      const user = await renderNotes(1, 3);
      let finish: (value: never) => void = () => undefined;
      mockedDeleteNote.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      await confirm(user, 1);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
      elsewhere.focus();

      finish(payload(3));

      await waitFor(() => expect(trash(3)).toBeEnabled());
      expect(elsewhere).toHaveFocus();
    });
  });

  it('shows read-only hint when contribution is closed', async () => {
    mockedListNotes.mockResolvedValue({
      data: {
        contribution: 56,
        status: 'withdrawn',
        can_write: false,
        max_length: 2000,
        notes: [],
      },
    } as never);

    render(<ContributionInternalNotes contributionId={56} />);

    expect(await screen.findByTestId('contribution-internal-notes-readonly')).toBeInTheDocument();
    expect(screen.queryByTestId('contribution-internal-note-input')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Interne Notiz hinzufügen' })).not.toBeInTheDocument();
  });

  describe('an unsaved note (#3390)', () => {
    const notes = { contribution: 58, status: 'pending', can_write: true, max_length: 2000, notes: [] };
    const writeNote = async (text: string) => {
      mockedListNotes.mockResolvedValue({ data: notes } as never);
      render(<ContributionInternalNotes contributionId={58} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Interne Notiz hinzufügen' }));
      const field = screen.getByTestId('contribution-internal-note-input');
      fireEvent.change(field, { target: { value: text } });
      return field;
    };

    it('returns to the field with the text after "Weiter bearbeiten"', async () => {
      const field = await writeNote('Entwurf');

      fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      const question = await screen.findByRole('dialog', { name: 'Änderungen verwerfen?' });
      fireEvent.click(within(question).getByRole('button', { name: 'Weiter bearbeiten' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Entwurf');
      expect(field).toHaveFocus();
    });

    it.each(['', '   '])('closes a field holding "%s" at once', async (text) => {
      const field = await writeNote(text);

      fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

      expect(field).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('keeps the text visible when saving fails because the contribution changed', async () => {
      mockedAddNote.mockRejectedValue(Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 409, data: { code: 'contribution_notes_closed' } },
      }));
      const field = await writeNote('Entwurf');

      fireEvent.click(screen.getByTestId('contribution-internal-note-save'));

      await waitFor(() => expect(mockedListNotes).toHaveBeenCalledTimes(2));
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Entwurf');
    });

    it('keeps the text visible when reloading the notes fails', async () => {
      mockedAddNote.mockRejectedValue(Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 409, data: { code: 'contribution_notes_closed' } },
      }));
      const field = await writeNote('Entwurf');
      mockedListNotes.mockRejectedValue(new Error('offline'));

      fireEvent.click(screen.getByTestId('contribution-internal-note-save'));

      expect(await screen.findByText('Die internen Notizen konnten nicht geladen werden.')).toBeInTheDocument();
      expect(field).toBeInTheDocument();
      expect(field).toHaveValue('Entwurf');
    });
  });

  it('reports unsaved draft state via onDirtyChange and clears it on save or unmount (#3352)', async () => {
    mockedListNotes.mockResolvedValue({
      data: { contribution: 57, status: 'pending', can_write: true, max_length: 2000, notes: [] },
    } as never);
    mockedAddNote.mockResolvedValue({
      data: {
        contribution: 57,
        status: 'pending',
        can_write: true,
        max_length: 2000,
        notes: [{
          id: 10,
          author_state: 'active',
          author_id: 1,
          author_label: 'Team Alpha',
          is_self: true,
          body: 'Gespeicherte Notiz',
          created_at: '2026-12-30T10:00:00Z',
          can_delete: true,
        }],
      },
    } as never);

    const onDirtyChange = vi.fn();
    const { unmount } = render(
      <ContributionInternalNotes contributionId={57} onDirtyChange={onDirtyChange} />,
    );

    await screen.findByRole('button', { name: 'Interne Notiz hinzufügen' });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: 'Interne Notiz hinzufügen' }));
    fireEvent.change(screen.getByTestId('contribution-internal-note-input'), {
      target: { value: 'Gespeicherte Notiz' },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByTestId('contribution-internal-note-save'));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    fireEvent.click(screen.getByRole('button', { name: 'Interne Notiz hinzufügen' }));
    fireEvent.change(screen.getByTestId('contribution-internal-note-input'), {
      target: { value: 'Offener Entwurf' },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});

describe('bulk approval preselection with internal notes (#3166)', () => {
  it('excludes proposals with internal notes by default and shows the reason', async () => {
    const noted: PublicCropChangeProposal = {
      id: 101,
      public_crop: 1,
      public_crop_label: 'Karotte',
      kind: 'edit',
      summary: 'Update',
      proposed_data: {},
      status: 'pending',
      internal_note_count: 2,
    };
    const clean: PublicCropChangeProposal = {
      id: 102,
      public_crop: 2,
      public_crop_label: 'Salat',
      kind: 'edit',
      summary: 'Update',
      proposed_data: {},
      status: 'pending',
      internal_note_count: 0,
    };
    expect(hasInternalNotes(noted)).toBe(true);
    expect(hasInternalNotes(clean)).toBe(false);

    const loadPreview = vi.fn().mockResolvedValue({
      limit: 50,
      results: [
        {
          proposal: 101,
          eligible: true,
          blocker: null,
          depends_on: null,
          review: {
            current_version: 1,
            proposal_updated_at: '2026-12-27T10:00:00Z',
            proposal_revision: 1,
            status: 'approvable',
            bulk_blocker: null,
            groups: [],
          },
        },
        {
          proposal: 102,
          eligible: true,
          blocker: null,
          depends_on: null,
          review: {
            current_version: 1,
            proposal_updated_at: '2026-12-27T10:00:00Z',
            proposal_revision: 1,
            status: 'approvable',
            bulk_blocker: null,
            groups: [],
          },
        },
      ],
    });
    const onApprove = vi.fn().mockResolvedValue({
      results: [], approved: 0, skipped: 0, failed: 0,
    });

    render(
      <ChangeProposalBulkApprovalDialog
        proposals={[noted, clean]}
        formatDate={() => '27.12.2026'}
        loadPreview={loadPreview}
        onApprove={onApprove}
        onClose={() => {}}
        onReview={() => {}}
        reviewOpen={false}
        reloadKey={0}
      />,
    );

    expect(await screen.findByTestId('bulk-notes-reason-101')).toHaveTextContent(
      'Es gibt interne Notizen.',
    );
    const notedCard = screen.getByTestId('bulk-preview-101');
    const checkbox = within(notedCard).getByRole('checkbox');
    expect(checkbox).not.toBeChecked();

    // Moderator can explicitly include it.
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
  });
});
