import { beforeEach, describe, it, expect, vi, type MockInstance } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { changePassword, requestEmailChange, updatePublicDisplayName } from '../auth/authApi';
import AccountSettingsPage from '../pages/AccountSettingsPage';
import { DEV_ONBOARDING_PREVIEW_STORAGE_KEY } from '../projects/devOnboardingPreview';
import { AuthContext, type AuthContextValue } from '../auth/authContextShared';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../utils/globalSnackbar';
import { WhatsNewContext, type WhatsNewContextValue } from '../whatsNew/whatsNewContext';
import { manualChapterPath } from '../manual/manualChapters';

const authState = {
  user: {
    id: 1,
    email: 'demo@example.com',
    display_name: 'Demo',
    display_label: 'Demo',
    public_display_name: '',
    is_active: true,
    default_project_id: null,
    last_project_id: null,
    resolved_project_id: null,
    needs_project_selection: false,
    memberships: [],
    has_password: true,
    account_pending_deletion: false,
    scheduled_deletion_at: null,
  },
  requestAccountDeletion: vi.fn(async () => ({ detail: 'ok', scheduled_deletion_at: new Date().toISOString() })),
  refreshUser: vi.fn(async () => authState.user),
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('../hooks/useNavigationBlocker', () => ({
  useNavigationBlocker: vi.fn(),
}));

const moderatorRequestApiMocks = vi.hoisted(() => ({
  mine: vi.fn(async () => ({ data: { is_moderator: false, request: null } })),
  create: vi.fn(async () => ({ data: { id: 1, user: 1, user_label: 'Demo', motivation: 'I can help.', status: 'pending' } })),
}));

const moderatorApiMocks = vi.hoisted(() => ({
  acceptInvitation: vi.fn(async () => ({})),
  declineInvitation: vi.fn(async () => ({})),
  giveUp: vi.fn(async () => ({})),
}));

const socialAuthMocks = vi.hoisted(() => ({
  getSocialProviders: vi.fn(async () => []),
  getSocialConnections: vi.fn(async () => []),
  startSocialLogin: vi.fn(),
}));

vi.mock('../api/api', () => ({
  publicLibraryModeratorRequestAPI: moderatorRequestApiMocks,
  publicLibraryModeratorAPI: moderatorApiMocks,
  apiTokenAPI: {
    list: vi.fn(async () => ({ data: [] })),
    create: vi.fn(),
    revoke: vi.fn(),
  },
  mcpOAuthAPI: {
    listConnections: vi.fn(async () => ({ data: [] })),
    revokeConnection: vi.fn(),
  },
}));

vi.mock('../auth/socialAuth', async () => {
  const actual = await vi.importActual<typeof import('../auth/socialAuth')>('../auth/socialAuth');
  return {
    ...actual,
    getSocialProviders: () => socialAuthMocks.getSocialProviders(),
    getSocialConnections: () => socialAuthMocks.getSocialConnections(),
    startSocialLogin: socialAuthMocks.startSocialLogin,
  };
});

vi.mock('../auth/authApi', async () => ({
  ...await vi.importActual<typeof import('../auth/authApi')>('../auth/authApi'),
  updateProfile: vi.fn(async () => ({ detail: 'Profil aktualisiert.', user: authState.user })),
  updatePublicDisplayName: vi.fn(async () => ({ detail: 'Profil aktualisiert.', user: authState.user })),
  requestEmailChange: vi.fn(async () => ({ detail: 'Bestätigungslink gesendet.' })),
  changePassword: vi.fn(async () => ({ detail: 'Passwort geändert.' })),
  getAccountDataExport: vi.fn(async () => ({ account: { email: 'demo@example.com' } })),
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

describe('AccountSettingsPage', () => {
  /** The sections appear once the moderator status has loaded (#2375). */
  const sectionsShown = () => screen.findByRole('heading', { level: 2, name: 'Profil' });

  const createObjectURLMock = vi.fn(() => 'blob:openfarmplanner-data-export');
  const revokeObjectURLMock = vi.fn();
  let anchorClickMock: MockInstance<() => void>;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    createObjectURLMock.mockClear();
    revokeObjectURLMock.mockClear();
    // setupTests restores all spies after each test, so re-spy per test.
    anchorClickMock = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    moderatorRequestApiMocks.mine.mockClear();
    moderatorRequestApiMocks.create.mockClear();
    moderatorRequestApiMocks.mine.mockResolvedValue({ data: { is_moderator: false, request: null } });
    socialAuthMocks.getSocialProviders.mockClear();
    socialAuthMocks.getSocialConnections.mockClear();
    socialAuthMocks.startSocialLogin.mockClear();
    socialAuthMocks.getSocialProviders.mockResolvedValue([
      { id: 'google', name: 'Google', login_url: '/api/auth/social/google/login/' },
    ]);
    socialAuthMocks.getSocialConnections.mockResolvedValue([]);
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURLMock });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURLMock });
  });

  it('shows every section as an open card in a fixed order, with a section navigation', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    // The developer section only exists in development builds (vitest runs as one).
    expect(headings).toEqual([
      'Profil',
      'Sprache',
      'Anmeldung & Sicherheit',
      'API-Zugriff',
      'Datenschutz & Datenexport',
      'Hinweise',
      'Was ist neu?',
      'Entwickler',
      'Konto löschen',
    ]);
    const nav = screen.getByRole('navigation', { name: 'Abschnitte' });
    expect(within(nav).getByRole('link', { name: 'Sprache' })).toHaveAttribute('href', '#language');
    expect(within(nav).getByRole('link', { name: 'Hinweise' })).toHaveAttribute('href', '#hints');
    expect(within(nav).getByRole('link', { name: 'Konto löschen' })).toHaveAttribute('href', '#delete-account');
    // Nothing is collapsed any more: every section's content is on the page.
    expect(screen.queryByRole('button', { expanded: false })).not.toBeInTheDocument();
    expect(screen.queryByText(/Die Sprache der Oberfläche gehört zu deinem Konto/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Sprache' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Sprache' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Meine Daten herunterladen' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anzeigename ändern' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Namen festlegen' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Kulturbibliothek' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Zugangsdaten' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 3, name: 'Anmeldemethoden' })).toBeInTheDocument();
    expect(await screen.findByText('Diese Anmeldemethoden sind mit deinem Konto verknüpft.')).toBeInTheDocument();
    expect(screen.getByText('E-Mail & Passwort · Aktiv')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'E-Mail-Adresse ändern' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Passwort ändern' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Neue E-Mail-Adresse')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Neues Passwort')).not.toBeInTheDocument();
  });

  it('shows the sections only once the moderator status is known, so none of them shifts afterwards (#2375)', async () => {
    let resolveStatus: (value: { data: { is_moderator: boolean; request: null } }) => void = () => {};
    moderatorRequestApiMocks.mine.mockReturnValueOnce(new Promise((resolve) => { resolveStatus = resolve; }));
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);

    expect(screen.getByText('Lädt...')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();

    resolveStatus({ data: { is_moderator: false, request: null } });
    expect(await screen.findByRole('textbox', { name: 'Warum möchtest du moderieren?' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Konto löschen' })).toBeInTheDocument();
    expect(screen.queryByText('Lädt...')).not.toBeInTheDocument();
  });

  it('saves the automatic What\'s New preference and keeps the history reachable', async () => {
    const setAutoShow = vi.fn().mockResolvedValue(undefined);
    const openHistory = vi.fn();
    const whatsNew = {
      account: 1, status: { account: 1, published: true, auto_show: true, unread: 0, summary_due: false },
      openingStatus: null, historyOpen: false, openHistory, closeHistory: vi.fn(), refresh: vi.fn(),
      markSeen: vi.fn(), setAutoShow, claimSummary: vi.fn(), takeOpeningCheck: vi.fn(),
    } satisfies WhatsNewContextValue;
    render(
      <MemoryRouter>
        <WhatsNewContext.Provider value={whatsNew}><AccountSettingsPage /></WhatsNewContext.Provider>
      </MemoryRouter>,
    );
    await sectionsShown();
    const toggle = screen.getByRole('switch', { name: 'Updates automatisch anzeigen' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(setAutoShow).toHaveBeenCalledWith(false));
    fireEvent.click(screen.getByRole('button', { name: 'Alle Neuigkeiten anzeigen' }));
    expect(openHistory).toHaveBeenCalled();
  });

  it('groups both API token kinds as subsections of one API access card', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    const apiSection = screen.getByRole('region', { name: 'API-Zugriff' });
    expect(within(apiSection).getByRole('heading', { level: 3, name: 'API-Tokens für externe Tools' })).toBeInTheDocument();
  });

  it('shows what is missing in the email change at the fields and clears it while typing', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    await userEvent.click(screen.getByRole('button', { name: 'E-Mail-Adresse ändern' }));
    const email = screen.getByRole('textbox', { name: 'Neue E-Mail-Adresse' });
    const password = screen.getByLabelText('Aktuelles Passwort');
    expect(email).not.toHaveAttribute('aria-invalid', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Bestätigungslink senden' }));
    expect(email).toHaveAccessibleDescription('Gib die neue E-Mail-Adresse ein.');
    expect(password).toHaveAccessibleDescription('Gib dein aktuelles Passwort ein.');
    expect(email).toHaveFocus();

    await userEvent.type(email, 'neu');
    expect(email).toHaveAccessibleDescription('Gib eine gültige E-Mail-Adresse ein.');
    await userEvent.type(email, '@example.org');
    expect(email).not.toHaveAttribute('aria-invalid', 'true');

    await userEvent.keyboard('{Enter}');
    expect(password).toHaveFocus();
    expect(requestEmailChange).not.toHaveBeenCalled();
  });

  it('shows all missing password fields at once and focuses the first', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    await userEvent.click(screen.getByRole('button', { name: 'Passwort ändern' }));
    await userEvent.click(screen.getByRole('button', { name: 'Passwort speichern' }));

    const current = screen.getByLabelText('Aktuelles Passwort');
    expect(current).toHaveFocus();
    expect(current).toHaveAccessibleDescription('Gib dein aktuelles Passwort ein.');
    expect(screen.getByLabelText('Neues Passwort')).toHaveAccessibleDescription('Gib ein neues Passwort ein.');
    expect(screen.getByLabelText('Neues Passwort wiederholen')).toHaveAccessibleDescription('Wiederhole das neue Passwort.');
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('asks for the moderator motivation at the field instead of sending', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    const motivation = screen.getByRole('textbox', { name: 'Warum möchtest du moderieren?' });
    await userEvent.type(motivation, '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Anfrage senden' }));

    expect(motivation).toHaveFocus();
    expect(motivation).toHaveAccessibleDescription('Schreib, warum du moderieren möchtest.');
    expect(moderatorRequestApiMocks.create).not.toHaveBeenCalled();

    await userEvent.type(motivation, 'Ich helfe gern.');
    expect(motivation).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('downloads the data export and confirms it in a snackbar', async () => {
    const snackbars: GlobalSnackbarDetail[] = [];
    const listener = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, listener);
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    fireEvent.click(screen.getByRole('button', { name: 'Meine Daten herunterladen' }));

    await waitFor(() => expect(snackbars).toEqual([{ message: 'Datenexport wurde erstellt.', severity: 'success' }]));
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, listener);
    expect(createObjectURLMock).toHaveBeenCalledOnce();
    expect(anchorClickMock).toHaveBeenCalledOnce();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:openfarmplanner-data-export');
  });

  it('marks account deletion as the danger section and keeps delete disabled until the confirmation phrase is present', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    const dangerSection = screen.getByRole('region', { name: 'Konto löschen' });
    expect(within(dangerSection).getByText(/Projekte ohne weitere Mitglieder werden einschließlich ihrer Projektdaten gelöscht/)).toBeInTheDocument();
    expect(within(dangerSection).getByText(/veröffentlichte Einträge in der Kulturbibliothek bleiben bestehen/)).toBeInTheDocument();

    fireEvent.click(within(dangerSection).getByRole('button', { name: 'Konto löschen …' }));
    const dialog = await screen.findByRole('dialog', { name: 'Konto zur Löschung vormerken' });
    const warning = within(dialog).getByRole('alert');
    expect(warning).toHaveTextContent('Dein Konto wird sofort deaktiviert.');
    expect(warning).toHaveTextContent('Innerhalb von 14 Tagen kannst du die Löschung rückgängig machen.');
    expect(warning).toHaveTextContent('Danach werden dein Konto und deine persönlichen Kontodaten dauerhaft gelöscht.');
    expect(warning).toHaveTextContent('Projekte ohne weitere Mitglieder werden einschließlich ihrer Projektdaten gelöscht');
    expect(warning).toHaveTextContent('Gemeinsam genutzte Projekte und veröffentlichte Einträge in der Kulturbibliothek bleiben bestehen');
    expect(warning).not.toHaveTextContent(/anonymisiert/);
    expect(dialog).toHaveAccessibleDescription(warning.textContent ?? '');
    expect(within(dialog).getAllByText(/dauerhaft gelöscht/)).toHaveLength(1);
    const confirmButton = within(dialog).getByRole('button', { name: 'Konto zur Löschung vormerken' });
    expect(confirmButton).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Aktuelles Passwort'), { target: { value: 'secret' } });
    fireEvent.change(within(dialog).getByLabelText('Bestätigungstext'), { target: { value: 'DELETE' } });
    expect(confirmButton).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Bestätigungstext'), { target: { value: 'LÖSCHEN' } });
    expect(confirmButton).toBeEnabled();
  });

  it('keeps the warning and exact phrase for an account without a password', async () => {
    const user = authState.user;
    authState.user = { ...user, has_password: false };
    try {
      render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
      await sectionsShown();
      fireEvent.click(screen.getByRole('button', { name: 'Konto löschen …' }));
      const dialog = await screen.findByRole('dialog', { name: 'Konto zur Löschung vormerken' });
      expect(within(dialog).getByRole('alert')).toHaveTextContent('dauerhaft gelöscht');
      expect(within(dialog).queryByLabelText('Aktuelles Passwort')).not.toBeInTheDocument();
      const confirm = within(dialog).getByRole('button', { name: 'Konto zur Löschung vormerken' });
      expect(confirm).toBeDisabled();
      fireEvent.change(within(dialog).getByLabelText('Bestätigungstext'), { target: { value: 'LÖSCHEN' } });
      expect(confirm).toBeEnabled();
    } finally {
      authState.user = user;
    }
  });

  it('links back to the last visited project page', () => {
    window.sessionStorage.setItem('ofp.lastProjectRoute', '/app/crops?crop=4');
    const originalUser = authState.user;
    authState.user = { ...originalUser, memberships: [{ project_id: 7, project_name: 'Gärtnerei Nord', role: 'admin' }] } as unknown as typeof originalUser;
    Object.assign(authState, { activeProjectId: 7 });
    try {
      render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);

      expect(screen.getByRole('link', { name: 'Zurück zu Gärtnerei Nord' })).toHaveAttribute('href', '/app/crops?crop=4');
    } finally {
      authState.user = originalUser;
      Object.assign(authState, { activeProjectId: null });
    }
  });

  it('submits a public library moderator request from account settings', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    expect(await screen.findByText('Als Moderator mithelfen')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Warum möchtest du moderieren?'), { target: { value: 'Ich kenne mich mit Kulturarten aus.' } });
    fireEvent.change(screen.getByLabelText(/Name im Moderationsteam/), { target: { value: 'Team Martin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Anfrage senden' }));

    expect(moderatorRequestApiMocks.create).toHaveBeenCalledWith('Ich kenne mich mit Kulturarten aus.', 'Team Martin', ['de']);
    expect(await screen.findByText('Deine Anfrage wird geprüft.')).toBeInTheDocument();
  });

  it('explains the guest-demo limits and keeps account changes from opening', async () => {
    const snackbars: GlobalSnackbarDetail[] = [];
    const listener = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, listener);
    const guestAuth = { user: { ...authState.user, is_guest_demo: true } } as unknown as AuthContextValue;
    render(
      <AuthContext.Provider value={guestAuth}>
        <MemoryRouter><AccountSettingsPage /></MemoryRouter>
      </AuthContext.Provider>,
    );
    await sectionsShown();

    expect(screen.getByTestId('guest-demo-notice')).toHaveTextContent('Du nutzt die Demo ohne Konto.');
    fireEvent.click(screen.getByRole('button', { name: 'Anzeigename ändern' }));
    fireEvent.click(screen.getByRole('button', { name: 'Konto löschen …' }));
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, listener);

    expect(screen.queryByRole('textbox', { name: 'Anzeigename' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Konto zur Löschung vormerken' })).not.toBeInTheDocument();
    expect(snackbars).toHaveLength(2);
    expect(snackbars[0]).toEqual({
      message: 'In der Demo nicht verfügbar. Mit einem kostenlosen Konto kannst du diese Funktion nutzen.',
      severity: 'info',
    });
  });

  it('saves the public display name with Enter', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    await userEvent.click(screen.getByRole('button', { name: 'Namen festlegen' }));
    const input = screen.getByLabelText('Name bei Veröffentlichungen');
    await userEvent.clear(input);
    await userEvent.type(input, 'Martin Stipsitz{Enter}');

    expect(updatePublicDisplayName).toHaveBeenCalledWith('Martin Stipsitz');
  });

  it('grants the role only through accepting an invitation and then offers giving it up (#2923)', async () => {
    moderatorRequestApiMocks.mine
      .mockResolvedValueOnce({ data: { is_moderator: false, request: null, invitation: { id: 4, created_at: '' } } } as never)
      .mockResolvedValue({ data: { is_moderator: true, can_give_up: true, request: null, profile: { team_name: 'Team Martin', languages: ['de'] } } } as never);
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    expect(screen.getByText('Du wurdest eingeladen, die Kulturbibliothek zu moderieren.')).toBeInTheDocument();
    // The guide can be read before accepting (#3214).
    expect(screen.getByRole('link', { name: 'Mehr dazu im Handbuch' }))
      .toHaveAttribute('href', manualChapterPath('library-moderation', 'de'));
    expect(screen.queryByRole('textbox', { name: 'Warum möchtest du moderieren?' })).not.toBeInTheDocument();
    expect(screen.getByTestId('moderator-team-hint')).toHaveTextContent('nicht deine E-Mail-Adresse');
    fireEvent.change(screen.getByLabelText(/Name im Moderationsteam/), { target: { value: 'Team Martin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Einladung annehmen' }));
    await waitFor(() => expect(moderatorApiMocks.acceptInvitation).toHaveBeenCalledWith(4, 'Team Martin', ['de']));
    await waitFor(() => expect(authState.refreshUser).toHaveBeenCalled());

    fireEvent.click(await screen.findByRole('button', { name: 'Moderatorrolle abgeben' }));
    const dialog = screen.getByRole('dialog', { name: 'Moderatorrolle abgeben?' });
    expect(moderatorApiMocks.giveUp).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Moderatorrolle abgeben' }));
    await waitFor(() => expect(moderatorApiMocks.giveUp).toHaveBeenCalled());
  });

  it('scrolls the #moderator-role heading to the top of the viewport so invitation actions stay visible', async () => {
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    moderatorRequestApiMocks.mine
      .mockResolvedValueOnce({ data: { is_moderator: false, request: null, invitation: { id: 6, created_at: '' } } } as never);
    try {
      render(
        <MemoryRouter initialEntries={['/app/account-settings#moderator-role']}>
          <AccountSettingsPage />
        </MemoryRouter>,
      );
      await sectionsShown();

      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' }));
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('declines an invitation and offers the application again (#2923)', async () => {
    moderatorRequestApiMocks.mine
      .mockResolvedValueOnce({ data: { is_moderator: false, request: null, invitation: { id: 5, created_at: '' } } } as never);
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    fireEvent.click(screen.getByRole('button', { name: 'Ablehnen' }));

    await waitFor(() => expect(moderatorApiMocks.declineInvitation).toHaveBeenCalledWith(5));
    expect(await screen.findByRole('textbox', { name: 'Warum möchtest du moderieren?' })).toBeInTheDocument();
  });

  it('describes the moderator role in terms of reviewing proposals, not approving all public crop edits (BUG-M03 copy regression guard)', async () => {
    render(<MemoryRouter><AccountSettingsPage /></MemoryRouter>);
    await sectionsShown();

    expect(await screen.findByText('Hilf dabei, Vorschläge für neue Kulturarten zu prüfen und die Kulturbibliothek konsistent zu halten.')).toBeInTheDocument();
  });

  it('starts the developer onboarding preview without deleting data', async () => {
    localStorage.setItem('activeProjectId', '1');

    render(
      <MemoryRouter initialEntries={['/app/account-settings']}>
        <Routes>
          <Route path="/app/account-settings" element={<><AccountSettingsPage /><LocationProbe /></>} />
          <Route path="/app/project-selection" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await sectionsShown();

    fireEvent.click(screen.getByRole('button', { name: 'Onboarding erneut anzeigen' }));

    expect(localStorage.getItem(DEV_ONBOARDING_PREVIEW_STORAGE_KEY)).toBe('1');
    expect(localStorage.getItem('activeProjectId')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/app/project-selection');
  });
});
