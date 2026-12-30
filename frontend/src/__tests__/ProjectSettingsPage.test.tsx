import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../utils/globalSnackbar';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { UsCustomaryProject } from './helpers/unitSystem';
import ProjectSettingsPage from '../pages/ProjectSettingsPage';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { AuthContext, type AuthContextValue } from '../auth/authContextShared';

const inviteMock = vi.fn(async () => ({ data: { code: 'invitation_sent', mail_sent: true } }));
const listMock = vi.fn(async () => ({ data: [] }));
const listMembersMock = vi.fn(async () => ({
  data: [
    {
      id: 11,
      user: 2,
      user_email: 'member@example.com',
      user_display_name: 'Member Name',
      project: 1,
      role: 'member',
      created_at: '2026-03-18T08:00:00Z',
    },
  ],
}));
const updateMemberMock = vi.fn(async () => ({ data: { id: 11, role: 'admin' } }));
const removeMemberMock = vi.fn(async () => ({}));
const revokeInvitationMock = vi.fn();
const updateProjectMock = vi.fn(async () => ({ data: { id: 1, name: 'Beta' } }));
const deleteProjectMock = vi.fn(async () => ({}));
const getProjectMock = vi.fn(async () => ({
  data: {
    id: 1, name: 'Alpha', allow_succession_during_harvest: true, succession_min_days_after_harvest_start: 14,
    confirm_crop_library_changes: false,
  },
}));
const restoreProjectMock = vi.fn(async () => ({ data: { id: 1, name: 'Alpha' } }));
const refreshUserMock = vi.fn(async () => null);
const seasonPatternGetMock = vi.fn(async () => ({ data: { start_day: 1, start_month: 1 } }));
const seasonPatternPreviewMock = vi.fn(async () => ({
  data: { periods: [], reference_season: null, transition: null },
}));
const seasonPatternUpdateMock = vi.fn(async () => ({ data: { start_day: 1, start_month: 3 } }));

const authState = {
  user: {
    id: 1,
    memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' as const }],
  },
  refreshUser: refreshUserMock,
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    projectAPI: {
      ...actual.projectAPI,
      invite: (...args: unknown[]) => inviteMock(...args),
      listInvitations: (...args: unknown[]) => listMock(...args),
      listMembers: (...args: unknown[]) => listMembersMock(...args),
      updateMember: (...args: unknown[]) => updateMemberMock(...args),
      removeMember: (...args: unknown[]) => removeMemberMock(...args),
      revokeInvitation: (...args: unknown[]) => revokeInvitationMock(...args),
      update: (...args: unknown[]) => updateProjectMock(...args),
      get: (...args: unknown[]) => getProjectMock(...args),
      delete: (...args: unknown[]) => deleteProjectMock(...args),
      restore: (...args: unknown[]) => restoreProjectMock(...args),
    },
    seasonAPI: {
      ...actual.seasonAPI,
      list: async () => ({ data: { count: 0, next: null, previous: null, results: [] } }),
    },
    seasonPatternAPI: {
      ...actual.seasonPatternAPI,
      get: (...args: unknown[]) => seasonPatternGetMock(...args),
      preview: (...args: unknown[]) => seasonPatternPreviewMock(...args),
      update: (...args: unknown[]) => seasonPatternUpdateMock(...args),
    },
  };
});

let snackbars: GlobalSnackbarDetail[] = [];
const recordSnackbar = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
const expectSuccessSnackbar = (message: string) =>
  waitFor(() => expect(snackbars).toContainEqual({ message, severity: 'success' }));

describe('ProjectSettingsPage', () => {
  afterEach(() => {
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
  });

  beforeEach(() => {
    snackbars = [];
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, recordSnackbar);
    window.localStorage.setItem('activeProjectId', '1');
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
    };
    inviteMock.mockClear();
    listMock.mockClear();
    listMembersMock.mockClear();
    updateMemberMock.mockClear();
    removeMemberMock.mockClear();
    revokeInvitationMock.mockClear();
    updateProjectMock.mockClear();
    deleteProjectMock.mockClear();
    getProjectMock.mockClear();
    restoreProjectMock.mockClear();
    refreshUserMock.mockClear();
    seasonPatternGetMock.mockClear();
    seasonPatternPreviewMock.mockClear();
    seasonPatternUpdateMock.mockClear();
    listMock.mockResolvedValue({ data: [] });
    listMembersMock.mockResolvedValue({
      data: [
        {
          id: 11,
          user: 2,
          user_email: 'member@example.com',
          user_display_name: 'Member Name',
          project: 1,
          role: 'member',
          created_at: '2026-03-18T08:00:00Z',
        },
      ],
    });
  });

  it('lays the settings out as tabbed sections in a fixed order', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await screen.findByText('Member Name');

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Allgemein',
      'Saison-Muster',
      'Anbauplanung',
      'Mitglieder',
      'Projektdaten exportieren',
      'Projekt löschen',
    ]);
    const nav = screen.getByRole('navigation', { name: 'Abschnitte' });
    expect(within(nav).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '#general',
      '#season-pattern',
      '#scheduling',
      '#members',
      '#project-export',
      '#delete-project',
    ]);
    const members = screen.getByRole('region', { name: 'Mitglieder' });
    expect(within(members).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Person einladen',
      'Mitglieder (1)',
      'Offene Einladungen',
    ]);
  });

  it('offers project deletion as the danger section with the existing confirmation dialog', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const dangerSection = await screen.findByRole('region', { name: 'Projekt löschen' });
    expect(within(dangerSection).getByText('Gelöschte Projekte lassen sich 30 Tage lang wiederherstellen.')).toBeInTheDocument();
    fireEvent.click(within(dangerSection).getByRole('button', { name: 'Projekt löschen …' }));

    const dialog = await screen.findByRole('dialog', { name: 'Projekt wirklich löschen?' });
    expect(within(dialog).getByRole('button', { name: 'Projekt löschen' })).toBeDisabled();
  });

  it('shows a loading placeholder instead of the empty members message while members load', async () => {
    let resolveMembers!: (value: { data: unknown[] }) => void;
    listMembersMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveMembers = resolve; }),
    );
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    expect(screen.getByTestId('members-loading-placeholder')).toBeInTheDocument();
    expect(screen.queryByText('Noch keine Mitglieder.')).not.toBeInTheDocument();

    await waitFor(() => expect(listMembersMock).toHaveBeenCalled());
    resolveMembers({
      data: [
        {
          id: 11,
          user: 2,
          user_email: 'member@example.com',
          user_display_name: 'Member Name',
          project: 1,
          role: 'member',
          created_at: '2026-03-18T08:00:00Z',
        },
      ],
    });
    expect(await screen.findByText('Member Name')).toBeInTheDocument();
    expect(screen.queryByTestId('members-loading-placeholder')).not.toBeInTheDocument();
  });

  it('lists only open invitations and says so plainly when there are none', async () => {
    listMock.mockResolvedValueOnce({
      data: [
        {
          id: 3,
          email: 'accepted@example.com',
          role: 'member',
          token: 'accepted-token',
          status: 'accepted',
          resolved_status: 'accepted',
          expires_at: '2026-04-11T13:07:30Z',
          accepted_at: '2026-04-01T13:07:30Z',
          revoked_at: null,
          created_at: '2026-03-28T13:07:30Z',
        },
      ],
    });
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const emptyText = await screen.findByText('Keine offenen Einladungen.');
    // Plain grey text, not an info box.
    expect(emptyText.closest('.MuiAlert-root')).toBeNull();
    expect(screen.queryByText('accepted@example.com')).not.toBeInTheDocument();
  });

  it('revokes an open invitation and confirms it in a snackbar', async () => {
    listMock.mockResolvedValueOnce({
      data: [
        {
          id: 4,
          email: 'open@example.com',
          role: 'admin',
          token: 'open-token',
          status: 'pending',
          resolved_status: 'pending',
          expires_at: '2026-04-11T13:07:30Z',
          accepted_at: null,
          revoked_at: null,
          created_at: '2026-03-28T13:07:30Z',
        },
      ],
    });
    revokeInvitationMock.mockResolvedValueOnce({});
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const row = (await screen.findByText('open@example.com')).closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Einladung widerrufen' }));

    await waitFor(() => expect(revokeInvitationMock).toHaveBeenCalledWith(1, 4));
    await expectSuccessSnackbar('Einladung widerrufen.');
  });

  it('invites a user from project settings page', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith(1));
    await waitFor(() => expect(listMembersMock).toHaveBeenCalledWith(1));

    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'invitee@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Einladen' }));

    await waitFor(() => expect(inviteMock).toHaveBeenCalledWith(1, { email: 'invitee@example.com', role: 'member' }));
    await expectSuccessSnackbar('Einladung gesendet.');
    expect(screen.getByLabelText('E-Mail')).toHaveValue('');
  });

  it('keeps the invite button enabled and explains an empty or invalid email at the field', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith(1));

    const inviteButton = screen.getByRole('button', { name: 'Einladen' });
    const emailInput = screen.getByLabelText('E-Mail');
    expect(inviteButton).toBeEnabled();
    fireEvent.click(inviteButton);
    expect(await screen.findByText('Bitte gib eine E-Mail-Adresse ein.')).toBeInTheDocument();
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput).toHaveFocus();

    fireEvent.change(emailInput, { target: { value: 'not-an-email' } });
    fireEvent.click(inviteButton);
    expect(await screen.findByText('Bitte gib eine gültige E-Mail-Adresse ein.')).toBeInTheDocument();
    expect(emailInput).toHaveFocus();
    expect(inviteMock).not.toHaveBeenCalled();
  });

  it('updates member roles and removes members from project settings page', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    await screen.findByText('Member Name');
    fireEvent.click(screen.getByRole('button', { name: 'Aktionen für Member Name' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Zum Admin machen' }));
    await waitFor(() => expect(updateMemberMock).toHaveBeenCalledWith(1, 11, 'admin'));
    await expectSuccessSnackbar('Mitgliedsrolle aktualisiert.');

    fireEvent.click(screen.getByRole('button', { name: 'Aktionen für Member Name' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Aus Projekt entfernen' }));
    expect(await screen.findByText('Mitglied wirklich entfernen?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt entfernen' }));
    await waitFor(() => expect(removeMemberMock).toHaveBeenCalledWith(1, 11));
  });

  it('uses the member email as the primary label when the display name is empty', async () => {
    listMembersMock.mockResolvedValueOnce({
      data: [
        {
          id: 12,
          user: 1,
          user_email: 'martin.stipsitz@gmail.com',
          user_display_name: '',
          project: 1,
          role: 'admin',
          created_at: '2026-03-18T08:00:00Z',
        },
      ],
    });

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const ownRow = (await screen.findByText('martin.stipsitz@gmail.com')).closest('li') as HTMLElement;
    expect(screen.queryByText('Ohne Anzeigenamen')).not.toBeInTheDocument();
    // The own row shows a badge and the role as text only: the backend allows
    // neither changing your own role nor leaving, so it offers no action at all.
    expect(within(ownRow).getByText('Ich')).toBeInTheDocument();
    expect(within(ownRow).getByText('Admin')).toBeInTheDocument();
    expect(within(ownRow).getByText('MS')).toBeInTheDocument();
    expect(within(ownRow).queryByRole('button')).not.toBeInTheDocument();
    expect(within(ownRow).queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mitglieder (1)' })).toBeInTheDocument();
  });

  it('explains in the guest demo that invitations are unavailable instead of sending one', async () => {
    const guestAuth = { user: { ...authState.user, is_guest_demo: true } } as unknown as AuthContextValue;
    render(
      <AuthContext.Provider value={guestAuth}>
        <MemoryRouter><ProjectSettingsPage /></MemoryRouter>
      </AuthContext.Provider>,
    );
    await waitFor(() => expect(listMembersMock).toHaveBeenCalledWith(1));

    expect(screen.getByTestId('guest-demo-notice')).toHaveTextContent('In der Demo kannst du keine Personen in das Projekt einladen.');
    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'invitee@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Einladen' }));
    await waitFor(() => expect(snackbars).toHaveLength(1));
    expect(snackbars[0].severity).toBe('info');
    expect(inviteMock).not.toHaveBeenCalled();
  });

  it('shows a neutral no-access state for invitations when the user is not an admin', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'member' }],
    };

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    await waitFor(() => expect(listMembersMock).toHaveBeenCalledWith(1));
    await waitFor(() => expect(listMock).not.toHaveBeenCalled());
    expect(await screen.findByText(/Für die Mitgliederverwaltung benötigst du Admin-Rechte/)).toBeInTheDocument();
    // Members can neither invite nor see invitations, and get no member actions.
    expect(screen.queryByRole('heading', { name: 'Person einladen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Offene Einladungen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Aktionen für/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Einladungen konnten nicht geladen werden.')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Projekt löschen' })).not.toBeInTheDocument();
  });

  it('shows invitation load errors only for admins when the API fails', async () => {
    listMock.mockRejectedValueOnce(new Error('boom'));

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    expect(await screen.findByText('Einladungen konnten nicht geladen werden.')).toBeInTheDocument();
  });

  it('shows a warning alert when invitation mail delivery fails', async () => {
    inviteMock.mockResolvedValueOnce({
      data: {
        code: 'invitation_sent',
        mail_sent: false,
        invite_link: 'https://example.org/openfarmplanner/invite/accept?token=test-token',
      },
    });

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith(1));

    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'invitee@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Einladen' }));

    const warningMessage = await screen.findByText(/Einladung erstellt, aber E-Mail konnte nicht zugestellt werden\./);
    const alertElement = warningMessage.closest('.MuiAlert-root');
    expect(alertElement).not.toBeNull();
    expect(alertElement?.className).toContain('MuiAlert-colorWarning');
  });

  it('localizes a known invitation error and hides server text and HTML', async () => {
    inviteMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 503,
        data: {
          code: 'email_send_failed',
          message: 'private message',
          detail: '<!DOCTYPE html><html><body>500 Internal Server Error</body></html>',
        },
      },
    });

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith(1));

    fireEvent.change(screen.getByLabelText('E-Mail'), { target: { value: 'invitee@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Einladen' }));

    expect(await screen.findByText(/Die E-Mail konnte nicht gesendet werden\./)).toBeInTheDocument();
    expect(screen.getByText(/info@openfarmplanner.org/)).toBeInTheDocument();
    expect(screen.queryByText(/Internal Server Error/)).not.toBeInTheDocument();
  });

  it('sorts invitations by expiry date descending', async () => {
    listMock.mockResolvedValueOnce({
      data: [
        {
          id: 2,
          email: 'older@example.com',
          role: 'member',
          token: 'older-token',
          status: 'pending',
          resolved_status: 'pending',
          expires_at: '2026-04-11T13:07:30Z',
          accepted_at: null,
          revoked_at: null,
          created_at: '2026-03-28T13:07:30Z',
        },
        {
          id: 1,
          email: 'newer@example.com',
          role: 'member',
          token: 'newer-token',
          status: 'pending',
          resolved_status: 'pending',
          expires_at: '2026-04-12T08:58:52Z',
          accepted_at: null,
          revoked_at: null,
          created_at: '2026-03-29T08:58:52Z',
        },
      ],
    });

    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const newerInvitation = await screen.findByText('newer@example.com');
    const olderInvitation = screen.getByText('older@example.com');
    expect(
      newerInvitation.compareDocumentPosition(olderInvitation) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it('shows project name as an inline editable field', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    expect(await screen.findByLabelText('Projektname')).toHaveValue('Alpha');
    expect(screen.queryByRole('button', { name: 'Projekt umbenennen' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Regionale Begriffe')).toBeInTheDocument();
    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    expect(saveButton).toBeDisabled();
    fireEvent.mouseOver(saveButton.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Es gibt keine ungespeicherten Änderungen.');
  });

  it('keeps inline project name changes unsaved when the field loses focus', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');
    expect(projectNameInput).toHaveValue('Alpha');

    fireEvent.change(projectNameInput, { target: { value: 'Beta' } });
    fireEvent.blur(projectNameInput);

    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(projectNameInput).toHaveValue('Beta');
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  });

  it('allows renaming via PATCH from the explicit save button', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');

    fireEvent.change(projectNameInput, { target: { value: 'Beta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Beta' }));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
    await expectSuccessSnackbar('Projekteinstellungen gespeichert.');
  });

  it('updates the regional terminology setting', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'germany', role: 'admin' }],
    };
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    fireEvent.mouseDown(await screen.findByLabelText('Regionale Begriffe'));
    fireEvent.click(await screen.findByRole('option', { name: 'Österreich' }));
    // Name and region share one form: choosing a region alone saves nothing.
    expect(updateProjectMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { region: 'austria' }));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
    await expectSuccessSnackbar('Projekteinstellungen gespeichert.');
  });

  it('prefills the regional offer currency and lets the admin set a project override', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const currency = await screen.findByRole('combobox', { name: 'Standardwährung für Angebote' });
    expect(currency).toHaveValue('Nach Projektregion (EUR)');
    await user.click(currency);
    await user.clear(currency);
    await user.type(currency, 'GBP');
    await user.click(await screen.findByRole('option', { name: /^GBP/ }));
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { default_currency: 'GBP' }));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
  });

  it('switches the units next to the currency and saves only them', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const units = await screen.findByRole('combobox', { name: 'Einheiten' });
    expect(units).toHaveTextContent('Metrisch');
    const currency = screen.getByRole('combobox', { name: 'Standardwährung für Angebote' });
    const comboboxes = screen.getAllByRole('combobox');
    expect(comboboxes.indexOf(units)).toBe(comboboxes.indexOf(currency) + 1);

    fireEvent.mouseDown(units);
    fireEvent.click(await screen.findByRole('option', { name: 'US-amerikanisch' }));
    expect(updateProjectMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { unit_system: 'us_customary' }));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
    await expectSuccessSnackbar('Projekteinstellungen gespeichert.');
  });

  it('shows the units to members without letting them change them', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'member' }],
    };
    render(<MemoryRouter><UsCustomaryProject><ProjectSettingsPage /></UsCustomaryProject></MemoryRouter>);
    const units = await screen.findByRole('combobox', { name: 'Einheiten' });
    expect(units).toHaveTextContent('US-amerikanisch');
    expect(units).toHaveAttribute('aria-disabled', 'true');
  });

  it('validates editable default bed dimensions and saves blank sides as null', async () => {
    authState.user = {
      id: 1,
      memberships: [{
        project_id: 1, project_name: 'Alpha', role: 'admin',
        project_default_bed_length_m: 10, project_default_bed_width_m: 1.2,
      }],
    };
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const settings = await screen.findByRole('group', { name: 'Standardmaße für Beete' });
    const length = within(settings).getByRole('textbox', { name: 'Länge (m)' });
    const width = within(settings).getByRole('textbox', { name: 'Breite (m)' });
    const save = within(screen.getByRole('region', { name: 'Allgemein' })).getByRole('button', { name: 'Speichern' });
    expect(length).toHaveValue('10');
    expect(width).toHaveValue('1,2');

    fireEvent.change(width, { target: { value: '-2' } });
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(width).toHaveFocus();

    fireEvent.change(width, { target: { value: '1,7' } });
    expect(width).toHaveAttribute('aria-invalid', 'false');
    fireEvent.change(length, { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, {
      default_bed_length_m: null, default_bed_width_m: 1.7,
    }));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
  });

  it('shows and saves the default bed in feet without changing an untouched side (#3231)', async () => {
    authState.user = {
      id: 1,
      memberships: [{
        project_id: 1, project_name: 'Alpha', role: 'admin',
        project_default_bed_length_m: 10, project_default_bed_width_m: 1.2,
      }],
    };
    render(<UsCustomaryProject><MemoryRouter><ProjectSettingsPage /></MemoryRouter></UsCustomaryProject>);

    const settings = await screen.findByRole('group', { name: 'Standardmaße für Beete' });
    expect(within(settings).getByRole('textbox', { name: 'Länge (ft)' })).toHaveValue('32,81');
    fireEvent.change(within(settings).getByRole('textbox', { name: 'Breite (ft)' }), { target: { value: '2,5' } });
    fireEvent.click(within(screen.getByRole('region', { name: 'Allgemein' })).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { default_bed_width_m: 0.762 }));
  });

  it('shows all general form errors at once and focuses the first invalid field in visual order', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const general = within(await screen.findByRole('region', { name: 'Allgemein' }));
    const projectNameInput = general.getByLabelText('Projektname');
    const lengthInput = general.getByRole('textbox', { name: 'Länge (m)' });
    const save = general.getByRole('button', { name: 'Speichern' });

    fireEvent.change(projectNameInput, { target: { value: '   ' } });
    fireEvent.change(lengthInput, { target: { value: '0' } });
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(await general.findByText('Projektname darf nicht leer sein.')).toBeInTheDocument();
    expect(general.getByText('Muss größer als 0 sein.')).toBeInTheDocument();
    expect(projectNameInput).toHaveAttribute('aria-invalid', 'true');
    expect(lengthInput).toHaveAttribute('aria-invalid', 'true');
    expect(projectNameInput).toHaveFocus();
  });

  it.each([
    [['Länge (m)'], { default_bed_length_m: null }],
    [['Breite (m)'], { default_bed_width_m: null }],
    [['Länge (m)', 'Breite (m)'], { default_bed_length_m: null, default_bed_width_m: null }],
  ])('clears %j without sending untouched dimensions', async (labels, payload) => {
    authState.user = {
      id: 1,
      memberships: [{
        project_id: 1, project_name: 'Alpha', role: 'admin',
        project_default_bed_length_m: 10, project_default_bed_width_m: 1.2,
      }],
    };
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const general = within(screen.getByRole('region', { name: 'Allgemein' }));
    for (const label of labels) {
      await user.clear(general.getByRole('textbox', { name: label }));
    }
    await user.click(general.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledExactlyOnceWith(1, payload));
  });

  it('preserves precise dimensions when cancelling changes or saving the project name', async () => {
    authState.user = {
      id: 1,
      memberships: [{
        project_id: 1, project_name: 'Alpha', role: 'admin',
        project_default_bed_length_m: 10.12345678, project_default_bed_width_m: 0.00000036,
      }],
    };
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    const general = within(screen.getByRole('region', { name: 'Allgemein' }));
    const length = general.getByRole('textbox', { name: 'Länge (m)' });
    const width = general.getByRole('textbox', { name: 'Breite (m)' });
    const save = general.getByRole('button', { name: 'Speichern' });
    expect(length).toHaveValue('10,12345678');
    expect(width).toHaveValue('0,00000036');
    expect(save).toBeDisabled();

    fireEvent.change(length, { target: { value: '20' } });
    expect(save).toBeEnabled();
    fireEvent.click(general.getByRole('button', { name: 'Abbrechen' }));
    expect(length).toHaveValue('10,12345678');
    expect(save).toBeDisabled();

    fireEvent.change(general.getByRole('textbox', { name: 'Projektname' }), { target: { value: 'Beta' } });
    fireEvent.click(save);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Beta' }));
  });

  it('saves a changed name and region together in one request', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'germany', role: 'admin' }],
    };
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    fireEvent.change(await screen.findByLabelText('Projektname'), { target: { value: 'Beta' } });
    fireEvent.mouseDown(screen.getByLabelText('Regionale Begriffe'));
    fireEvent.click(await screen.findByRole('option', { name: 'Schweiz' }));
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Beta', region: 'switzerland' }));
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
  });

  it('cancels unsaved general changes back to the stored values', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');

    fireEvent.change(projectNameInput, { target: { value: 'Beta' } });
    const generalSection = screen.getByRole('region', { name: 'Allgemein' });
    fireEvent.click(within(generalSection).getByRole('button', { name: 'Abbrechen' }));

    expect(projectNameInput).toHaveValue('Alpha');
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it('prevents empty project name saves and explains why at the field', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');

    fireEvent.change(projectNameInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(await screen.findByText('Projektname darf nicht leer sein.')).toBeInTheDocument();
    expect(projectNameInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('ignores unchanged project name saves', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    expect(await screen.findByLabelText('Projektname')).toHaveValue('Alpha');
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();

    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it('submits rename on Enter key', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');
    fireEvent.change(projectNameInput, { target: { value: 'Gamma' } });
    // Enter submits the general form (a native form submit in a browser).
    fireEvent.submit(projectNameInput.closest('form') as HTMLFormElement);

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Gamma' }));
  });

  it('restores the previous inline project name on Escape without API call', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const projectNameInput = await screen.findByLabelText('Projektname');

    fireEvent.change(projectNameInput, { target: { value: 'Delta' } });
    fireEvent.keyDown(projectNameInput, { key: 'Escape', code: 'Escape' });

    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(projectNameInput).toHaveValue('Alpha');
  });

  it('offers a developer shortcut to delete the active project without typing its name', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Dev: ohne Namensbestätigung löschen' }));

    await waitFor(() => expect(deleteProjectMock).toHaveBeenCalledWith(1));
    await waitFor(() => expect(refreshUserMock).toHaveBeenCalled());
  });

  it('scrolls the season-pattern section into view when deep-linked with #season-pattern', async () => {
    const original = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      render(
        <MemoryRouter initialEntries={['/app/project-settings#season-pattern']}>
          <ProjectSettingsPage />
        </MemoryRouter>,
      );

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(document.getElementById('season-pattern')).not.toBeNull();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('refreshes the active-season suggestion after the season pattern is saved', async () => {
    const reloadActiveSeason = vi.fn();
    render(
      <MemoryRouter>
        <Routes>
          <Route
            element={<Outlet context={{ reloadActiveSeason } as unknown as RootLayoutOutletContext} />}
          >
            <Route index element={<ProjectSettingsPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.mouseDown(await screen.findByLabelText('Jährlicher Saisonbeginn'));
    fireEvent.click(await screen.findByRole('option', { name: 'März' }));
    fireEvent.click(screen.getByRole('button', { name: 'Saison-Muster speichern' }));

    await waitFor(() => expect(seasonPatternUpdateMock).toHaveBeenCalledWith({ start_day: 1, start_month: 3 }));
    await waitFor(() => expect(reloadActiveSeason).toHaveBeenCalledTimes(1));
  });

  it('shows the last existing season and a gap row in the season-pattern preview', async () => {
    seasonPatternPreviewMock.mockResolvedValue({
      data: {
        periods: [{ start_date: '2026-01-01', end_date: '2026-12-31', is_current: true }],
        reference_season: { start_date: '2024-09-01', end_date: '2025-08-31', label: '24/25' },
        transition: { kind: 'gap', start_date: '2025-09-01', end_date: '2025-12-31' },
      },
    });

    render(
      <MemoryRouter>
        <ProjectSettingsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('24/25')).toBeInTheDocument();
    expect(screen.getByText('(zuletzt bestehende Saison)')).toBeInTheDocument();
    expect(screen.getByText('Lücke')).toBeInTheDocument();
    expect(screen.getByText('Optionen beim Anlegen wählbar')).toBeInTheDocument();
  });
  it('saves the crop-planning succession settings and disables the gap while switched off', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const section = await screen.findByRole('region', { name: 'Anbauplanung' });
    const toggle = within(section).getByRole('switch', { name: 'Folgekultur während der Erntephase erlauben' });
    const minDays = within(section).getByRole('textbox', { name: 'Mindestabstand ab Erntebeginn' });
    await waitFor(() => expect(minDays).toHaveValue('14'));
    expect(toggle).toBeChecked();
    expect(within(section).getByText(/Frühestens so viele Tage nach Erntebeginn der Vorkultur/)).toBeInTheDocument();

    fireEvent.change(minDays, { target: { value: '21' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Anbauplanung speichern' }));
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, {
      allow_succession_during_harvest: true,
      succession_min_days_after_harvest_start: 21,
      confirm_crop_library_changes: false,
    }));
    await expectSuccessSnackbar('Projekteinstellungen gespeichert.');
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);
    expect(minDays).toBeDisabled();
    fireEvent.click(within(section).getByRole('button', { name: 'Anbauplanung speichern' }));
    await waitFor(() => expect(updateProjectMock).toHaveBeenLastCalledWith(1, {
      allow_succession_during_harvest: false,
      succession_min_days_after_harvest_start: 21,
      confirm_crop_library_changes: false,
    }));
  });

  it('saves whether crop library changes are confirmed first (#2762)', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const section = await screen.findByRole('region', { name: 'Anbauplanung' });
    const library = within(section).getByRole('group', { name: 'Kulturbibliothek' });
    const toggle = within(library).getByRole('switch', { name: 'Änderungen der Kulturbibliothek immer zuerst bestätigen' });
    const save = within(section).getByRole('button', { name: 'Anbauplanung speichern' });
    await waitFor(() => expect(within(section).getByRole('textbox', { name: 'Mindestabstand ab Erntebeginn' })).toHaveValue('14'));
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/werden verknüpfte Kulturen sonst automatisch umgestellt/);
    expect(save).toBeDisabled();

    fireEvent.click(toggle);
    fireEvent.click(within(section).getByRole('button', { name: 'Änderungen an der Anbauplanung verwerfen' }));
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    fireEvent.click(save);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, {
      allow_succession_during_harvest: true,
      succession_min_days_after_harvest_start: 14,
      confirm_crop_library_changes: true,
    }));
    await expectSuccessSnackbar('Projekteinstellungen gespeichert.');
    await waitFor(() => expect(save).toBeDisabled());
  });

  it('rejects a negative succession gap at the field without disabling Save and focuses the field on submit', async () => {
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    const section = await screen.findByRole('region', { name: 'Anbauplanung' });
    const minDays = within(section).getByRole('textbox', { name: 'Mindestabstand ab Erntebeginn' });
    const save = within(section).getByRole('button', { name: 'Anbauplanung speichern' });
    await waitFor(() => expect(minDays).toHaveValue('14'));

    fireEvent.change(minDays, { target: { value: '-1' } });

    expect(within(section).getByText('Gib eine ganze Zahl von 0 bis 365 ein.')).toBeInTheDocument();
    expect(within(section).getByText(/Frühestens so viele Tage nach Erntebeginn der Vorkultur/)).toBeInTheDocument();
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(minDays).toHaveAttribute('aria-invalid', 'true');
    expect(minDays).toHaveFocus();

    fireEvent.change(minDays, { target: { value: '20' } });
    expect(within(section).queryByText('Gib eine ganze Zahl von 0 bis 365 ein.')).not.toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, {
      allow_succession_during_harvest: true,
      succession_min_days_after_harvest_start: 20,
      confirm_crop_library_changes: false,
    }));
  });

  it('defaults invitations to Member, describes dropdown options and updates the summary sentence immediately', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await waitFor(() => expect(listMock).toHaveBeenCalledWith(1));

    const roleCombobox = screen.getByRole('combobox', { name: 'Rolle' });
    expect(roleCombobox).toHaveTextContent('Mitglied');
    expect(
      screen.getByText('Mitglieder können Projektdaten wie Anbauflächen, Kulturen und Anbaupläne ansehen, anlegen, bearbeiten und löschen.'),
    ).toBeInTheDocument();

    await user.click(roleCombobox);
    const memberOption = await screen.findByRole('option', { name: 'Mitglied' });
    const adminOption = screen.getByRole('option', { name: 'Admin' });
    expect(within(memberOption).getByText('Projektdaten ansehen, bearbeiten und löschen')).toBeInTheDocument();
    expect(within(adminOption).getByText('Zusätzlich Einstellungen, Mitglieder, Verlauf und Projektlöschung')).toBeInTheDocument();

    await user.click(adminOption);
    expect(roleCombobox).toHaveTextContent('Admin');
    expect(
      screen.getByText('Admins haben dieselben Rechte und verwalten zusätzlich Projekteinstellungen, Mitglieder, Versionswiederherstellung und Projektlöschung.'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('E-Mail'), 'admin-invitee@example.com');
    await user.click(screen.getByRole('button', { name: 'Einladen' }));
    await waitFor(() => expect(inviteMock).toHaveBeenCalledWith(1, { email: 'admin-invitee@example.com', role: 'admin' }));
    // Resets back to Member default after successful submission.
    await waitFor(() => expect(roleCombobox).toHaveTextContent('Mitglied'));
    expect(
      screen.getByText('Mitglieder können Projektdaten wie Anbauflächen, Kulturen und Anbaupläne ansehen, anlegen, bearbeiten und löschen.'),
    ).toBeInTheDocument();
  });

  it('opens the on-demand roles comparison popover on desktop and restores focus on close', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await screen.findByText('Member Name');

    const trigger = screen.getByRole('button', { name: 'Rollen und Rechte' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByRole('heading', { level: 3, name: 'Mitglied' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { level: 3, name: 'Admin' })).toBeInTheDocument();
    expect(within(dialog).getByText(/Projektdaten ansehen, anlegen, bearbeiten und löschen/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Projekteinstellungen bearbeiten/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Frühere Projektstände im Versionsverlauf wiederherstellen/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Projekt löschen, innerhalb von 30 Tagen wiederherstellen/)).toBeInTheDocument();
    expect(within(dialog).getByText(/nicht für Plattform-Administration, Moderation der öffentlichen Kulturbibliothek oder API-Tokens/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rollen und Rechte im Projekt' })).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('renders the roles comparison as a full-screen dialog on narrow mobile and short phone landscape viewports', async () => {
    const originalMatchMedia = window.matchMedia;
    const mockMatchMedia = (query: string) => ({
      matches: query.includes('max-height: 500px') || query.includes('max-width:599.95px') || query.includes('max-width: 599.95px'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    });
    window.matchMedia = vi.fn().mockImplementation(mockMatchMedia);
    try {
      const user = userEvent.setup();
      render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
      await screen.findByText('Member Name');

      await user.click(screen.getByRole('button', { name: 'Rollen und Rechte' }));
      const dialog = await screen.findByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
      expect(dialog.className).toContain('MuiDialog-paperFullScreen');
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('exposes role descriptions and the permission overview in the existing member role-change menu', async () => {
    listMembersMock.mockResolvedValueOnce({
      data: [
        {
          id: 11,
          user: 2,
          user_email: 'member@example.com',
          user_display_name: 'Member Name',
          project: 1,
          role: 'member',
          created_at: '2026-03-18T08:00:00Z',
        },
        {
          id: 12,
          user: 3,
          user_email: 'co-admin@example.com',
          user_display_name: 'Co Admin',
          project: 1,
          role: 'admin',
          created_at: '2026-03-18T08:00:00Z',
        },
      ],
    });
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);
    await screen.findByText('Co Admin');

    const memberMenuTrigger = screen.getByRole('button', { name: 'Aktionen für Member Name' });
    await user.click(memberMenuTrigger);
    const makeAdminItem = await screen.findByRole('menuitem', { name: 'Zum Admin machen' });
    expect(within(makeAdminItem).getByText('Zusätzlich Einstellungen, Mitglieder, Verlauf und Projektlöschung')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Rollen und Rechte' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
    expect(within(dialog).getByText(/Alle Rechte eines Mitglieds, zusätzlich:/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rollen und Rechte im Projekt' })).not.toBeInTheDocument());
    await waitFor(() => expect(memberMenuTrigger).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Aktionen für Co Admin' }));
    const makeMemberItem = await screen.findByRole('menuitem', { name: 'Zum Mitglied machen' });
    expect(within(makeMemberItem).getByText('Projektdaten ansehen, bearbeiten und löschen')).toBeInTheDocument();
    await user.click(makeMemberItem);
    await waitFor(() => expect(updateMemberMock).toHaveBeenCalledWith(1, 12, 'member'));
  });

  it('lets non-admin members open the permission overview without exposing management controls', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'member' }],
    };
    const user = userEvent.setup();
    render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

    await screen.findByText('Member Name');
    expect(screen.queryByRole('heading', { name: 'Person einladen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Aktionen für/ })).not.toBeInTheDocument();

    const trigger = screen.getByRole('button', { name: 'Rollen und Rechte' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
    expect(within(dialog).getByText(/Projektdaten ansehen, anlegen, bearbeiten und löschen/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Projekteinstellungen bearbeiten/)).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Rollen und Rechte im Projekt' })).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
