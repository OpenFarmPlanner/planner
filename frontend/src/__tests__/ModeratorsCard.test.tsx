import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ModeratorsCard from '../crop-library/components/ModeratorsCard';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  invite: vi.fn(),
  remove: vi.fn(),
  withdrawInvitation: vi.fn(),
  roleEvents: vi.fn(),
}));

vi.mock('../api/api', () => ({ publicLibraryModeratorAPI: mocks }));

const overview = {
  moderators: [
    { user_id: 1, user_label: 'Ada Admin', email: 'admin@example.com', is_admin: true },
    { user_id: 2, user_label: 'Mara', email: 'mara@example.com', is_admin: false },
  ],
  invitations: [
    { id: 9, user_label: 'new@example.com', email: 'new@example.com', invited_by_label: 'Ada Admin', created_at: '2026-12-01T10:00:00Z' },
  ],
};

const apiError = (code: string): AxiosError => new AxiosError(
  'refused', undefined, undefined, undefined, { status: 400, data: { code } } as AxiosResponse,
);

const renderCard = () => render(<ModeratorsCard formatDate={() => '1. Dez. 2026'} refreshToken={0} />);

describe('ModeratorsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.overview.mockResolvedValue({ data: overview });
    mocks.invite.mockResolvedValue({ data: {} });
    mocks.remove.mockResolvedValue({});
    mocks.withdrawInvitation.mockResolvedValue({});
    mocks.roleEvents.mockResolvedValue({
      data: {
        results: [{ id: 3, action: 'invited', user_label: 'new@example.com', actor_label: '', created_at: '2026-12-01T10:00:00Z' }],
        next: null,
      },
    });
  });

  it('lists moderators, marking admins as not removable, and open invitations', async () => {
    renderCard();

    const list = await screen.findByRole('list', { name: 'Moderatoren' });
    const [admin, moderator] = within(list).getAllByRole('listitem');
    expect(within(admin).getByText('Admin')).toBeInTheDocument();
    expect(within(admin).queryByRole('button')).not.toBeInTheDocument();
    expect(within(moderator).getByRole('button', { name: 'Mara die Rolle entziehen' })).toBeInTheDocument();
    expect(screen.getByText('Eingeladen am 1. Dez. 2026 von Ada Admin')).toBeInTheDocument();
  });

  it('removes a role only after confirmation', async () => {
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Mara die Rolle entziehen' }));
    const dialog = screen.getByRole('dialog', { name: 'Moderatorrolle entziehen?' });
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rolle entziehen' }));

    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith(2));
    await waitFor(() => expect(mocks.overview).toHaveBeenCalledTimes(2));
  });

  it('withdraws an open invitation', async () => {
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Einladung an new@example.com zurückziehen' }));

    await waitFor(() => expect(mocks.withdrawInvitation).toHaveBeenCalledWith(9));
  });

  it('keeps the invite button enabled and shows each error at the email field', async () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Moderator einladen' }));
    const dialog = screen.getByRole('dialog', { name: 'Moderator einladen' });
    const field = within(dialog).getByRole('textbox', { name: 'E-Mail-Adresse' });
    const submit = within(dialog).getByRole('button', { name: 'Einladen' });

    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(field).toHaveAccessibleDescription('Bitte gib eine E-Mail-Adresse ein.');
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'nobody' } });
    fireEvent.click(submit);
    expect(field).toHaveAccessibleDescription('Bitte gib eine gültige E-Mail-Adresse ein.');
    expect(mocks.invite).not.toHaveBeenCalled();

    mocks.invite.mockRejectedValueOnce(apiError('moderator_invite_request_pending'));
    fireEvent.change(field, { target: { value: 'nobody@example.com' } });
    fireEvent.click(submit);
    await waitFor(() => expect(field).toHaveAccessibleDescription(/Moderator-Anfragen/));
    expect(field).toBeInvalid();

    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.invite).toHaveBeenLastCalledWith('nobody@example.com');
  });

  it('shows who did what only on request', async () => {
    renderCard();
    expect(mocks.roleEvents).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Verlauf anzeigen' }));

    expect(await screen.findByText(/Gelöschtes Konto hat new@example.com eingeladen\./)).toBeInTheDocument();
  });
});
