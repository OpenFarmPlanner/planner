import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AccountSettingsApiTokensCard from '../pages/accountSettingsApiTokensCard';
import type { ApiToken, ApiTokenCreated } from '../api/types';

const authUser: {
  is_superuser: boolean;
  is_staff: boolean;
  is_public_library_moderator: boolean;
  memberships: { project_id: number; project_name: string; role: 'admin' | 'member' }[];
} = {
  is_superuser: false,
  is_staff: false,
  is_public_library_moderator: false,
  memberships: [
    { project_id: 1, project_name: 'Hof Nord', role: 'admin' as const },
    { project_id: 2, project_name: 'Hof Süd', role: 'member' as const },
  ],
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: authUser }),
}));

const listMock = vi.fn();
const createMock = vi.fn();
const revokeMock = vi.fn();

vi.mock('../api/api', () => ({
  apiTokenAPI: {
    list: () => listMock(),
    create: (payload: unknown) => createMock(payload),
    revoke: (id: number) => revokeMock(id),
  },
}));

const PREPARE_LABEL = 'Änderungen an der Kulturbibliothek vorbereiten';
const DIRECT_LABEL = 'Kulturbibliothek direkt bearbeiten';

function token(overrides: Partial<ApiToken> = {}): ApiToken {
  return {
    id: 10,
    name: 'Codex',
    project: 1,
    project_name: 'Hof Nord',
    scope: 'read',
    library_direct_edit: false,
    library_prepare_changes: false,
    library_changes: null,
    library_moderation_read: false,
    library_moderation_suggest: false,
    token_prefix: 'abcd1234',
    status: 'active',
    created_at: '2026-07-01T10:00:00Z',
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function dateInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function createdToken(overrides: Partial<ApiTokenCreated> = {}): ApiTokenCreated {
  return { ...token(), token: 'ofp_pat_plaintext-shown-once', ...overrides };
}

describe('AccountSettingsApiTokensCard', () => {
  beforeEach(() => {
    listMock.mockReset();
    createMock.mockReset();
    revokeMock.mockReset();
    authUser.is_superuser = false;
    authUser.is_staff = false;
    authUser.is_public_library_moderator = false;
  });

  it('shows the short scope intro without a lead-in before the docs link', async () => {
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);

    expect(
      await screen.findByText(
        'Jedes Token gilt nur für ein Projekt und kann keine Mitglieder, Einladungen oder Kontoeinstellungen ändern.',
      ),
    ).toBeInTheDocument();
    const docsLink = await screen.findByRole('link', { name: 'API-Dokumentation öffnen' });
    expect(docsLink.parentElement).toHaveTextContent(/^API-Dokumentation öffnen$/);
  });

  it('links to the API documentation in a new tab', async () => {
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);

    const docsLink = await screen.findByRole('link', { name: 'API-Dokumentation öffnen' });
    expect(docsLink.getAttribute('href')).toMatch(/\/api\/docs\/$/);
    expect(docsLink).toHaveAttribute('target', '_blank');
    expect(docsLink).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('lists existing tokens with their project, scope, and status', async () => {
    listMock.mockResolvedValue({ data: [token({ scope: 'write' })] });

    render(<AccountSettingsApiTokensCard />);

    // A subsection of the account settings' API access card, never collapsed.
    expect(screen.getByRole('heading', { level: 3, name: 'API-Tokens für externe Tools' })).toBeInTheDocument();
    expect(await screen.findByText('Codex')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Rechte' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Projekt' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Erstellt/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Läuft ab' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Zuletzt verwendet' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Aktion' })).toBeInTheDocument();
    expect(screen.getByText('Lesen und schreiben')).toBeInTheDocument();
    expect(screen.getByText(/Hof Nord/)).toBeInTheDocument();
  });

  it('sorts tokens by creation time descending by default', async () => {
    listMock.mockResolvedValue({
      data: [
        token({ id: 10, name: 'Older token', created_at: '2026-07-01T10:00:00Z' }),
        token({ id: 11, name: 'Newest token', created_at: '2026-08-01T10:00:00Z' }),
      ],
    });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Newest token')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    const newestRowIndex = rows.findIndex((row) => row.textContent?.includes('Newest token'));
    const olderRowIndex = rows.findIndex((row) => row.textContent?.includes('Older token'));
    expect(newestRowIndex).toBeGreaterThan(-1);
    expect(olderRowIndex).toBeGreaterThan(-1);
    expect(newestRowIndex).toBeLessThan(olderRowIndex);
  });

  it('keeps expired and revoked tokens collapsed below active tokens by default', async () => {
    const user = userEvent.setup();
    const expiredToken = token({
      id: 11,
      name: 'Expired agent',
      status: 'expired',
      expires_at: '2026-01-01T00:00:00Z',
    });
    const revokedToken = token({
      id: 12,
      name: 'Revoked agent',
      status: 'revoked',
      revoked_at: '2026-07-15T08:00:00Z',
    });
    listMock.mockResolvedValue({ data: [token(), expiredToken, revokedToken] });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Codex')).toBeInTheDocument();
    expect(screen.queryByText('Expired agent')).not.toBeInTheDocument();
    expect(screen.queryByText('Revoked agent')).not.toBeInTheDocument();

    const toggle = screen.getByRole('button', {
      name: 'Abgelaufene und widerrufene Tokens anzeigen (2)',
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Expired agent')).toBeInTheDocument();
    expect(screen.getByText('Revoked agent')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader', { name: 'Rechte' })).toHaveLength(2);
    expect(screen.getAllByRole('columnheader', { name: 'Aktion' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Widerrufen' })).toHaveLength(1);

    await user.click(toggle);

    await waitFor(() => expect(screen.queryByText('Expired agent')).not.toBeInTheDocument());
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('hides the inactive-token section when there are no expired or revoked tokens', async () => {
    listMock.mockResolvedValue({ data: [token()] });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Codex')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Abgelaufene und widerrufene Tokens anzeigen/ }),
    ).not.toBeInTheDocument();
  });

  it('never renders a full token value in the list', async () => {
    listMock.mockResolvedValue({ data: [token()] });

    render(<AccountSettingsApiTokensCard />);

    await screen.findByText('Codex');
    expect(screen.queryByText(/abcd1234…/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ofp_pat_/)).not.toBeInTheDocument();
  });

  it('shows an empty state when the user has no tokens', async () => {
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Du hast noch keine API-Tokens erstellt.')).toBeInTheDocument();
  });

  it('creates a token for the selected project and scope', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken() });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');

    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Claude Code');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Claude Code',
      project: 1,
      scope: 'write',
      expires_at: null,
    });
  });

  it('creates a delete-scoped token when explicitly selected', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken({ scope: 'delete' }) });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');

    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Delete Agent');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen, schreiben und löschen' }));
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Delete Agent',
      project: 1,
      scope: 'delete',
      expires_at: null,
    });
  });

  it('offers moderators only the prepare option for a writing token (#2931)', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken({ scope: 'write', library_prepare_changes: true }) });

    const { unmount } = render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    expect(screen.queryByRole('switch', { name: PREPARE_LABEL })).not.toBeInTheDocument();
    unmount();

    authUser.is_public_library_moderator = true;
    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    expect(screen.queryByRole('switch', { name: PREPARE_LABEL })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), 'Library sync');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    expect(screen.queryByRole('switch', { name: DIRECT_LABEL })).not.toBeInTheDocument();
    const prepare = screen.getByRole('switch', { name: PREPARE_LABEL });
    expect(prepare).toHaveAccessibleDescription(
      'Änderungen über dieses Token landen gesammelt in der Moderation. '
      + 'Live gehen sie erst, wenn sie dort bestätigt werden.',
    );
    await user.click(prepare);
    const expiry = screen.getByLabelText('Ablaufdatum');
    expect(expiry).toHaveValue(dateInDays(90));
    expect(expiry).toHaveAttribute('max', dateInDays(365));
    expect(expiry).toHaveAccessibleDescription(/^Pflicht für vorbereitete Änderungen: spätestens /);

    fireEvent.change(expiry, { target: { value: '' } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(createMock).not.toHaveBeenCalled();
    expect(expiry).toHaveAccessibleDescription(/^Vorbereitete Änderungen brauchen ein Ablaufdatum bis spätestens /);

    fireEvent.change(expiry, { target: { value: dateInDays(366) } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(createMock).not.toHaveBeenCalled();
    expect(expiry).toHaveAccessibleDescription(/^Wähle ein Datum bis spätestens /);

    const expiresOn = dateInDays(365);
    fireEvent.change(expiry, { target: { value: expiresOn } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Library sync',
      project: 1,
      scope: 'write',
      expires_at: new Date(`${expiresOn}T23:59:59`).toISOString(),
      library_prepare_changes: true,
    });
  });

  it('keeps user-entered expiry dates and clears only the untouched 90-day preselection (#3161)', async () => {
    const user = userEvent.setup();
    authUser.is_public_library_moderator = true;
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));

    const prepare = screen.getByRole('switch', { name: PREPARE_LABEL });
    const expiry = screen.getByLabelText('Ablaufdatum (optional)');

    // Toggling on fills 90 days; toggling off clears untouched preselection.
    await user.click(prepare);
    expect(expiry).toHaveValue(dateInDays(90));
    await user.click(prepare);
    expect(expiry).toHaveValue('');

    // A date entered before toggling on is never overwritten or cleared.
    const customDate = dateInDays(14);
    fireEvent.change(expiry, { target: { value: customDate } });
    await user.click(prepare);
    expect(expiry).toHaveValue(customDate);
    await user.click(prepare);
    expect(expiry).toHaveValue(customDate);

    // Editing after auto-fill marks it as touched, so toggling off keeps it.
    fireEvent.change(expiry, { target: { value: '' } });
    await user.click(prepare);
    expect(expiry).toHaveValue(dateInDays(90));
    const editedDate = dateInDays(30);
    fireEvent.change(expiry, { target: { value: editedDate } });
    await user.click(prepare);
    expect(expiry).toHaveValue(editedDate);
  });

  it('lets a superuser choose either direct edits or prepared changes, not both (#1650, #2931)', async () => {
    const user = userEvent.setup();
    authUser.is_superuser = true;
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken({ scope: 'write', library_direct_edit: true }) });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Library sync');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    const prepare = screen.getByRole('switch', { name: PREPARE_LABEL });
    const directEdit = screen.getByRole('switch', { name: DIRECT_LABEL });
    await user.click(prepare);
    const expiryBeforeDirect = screen.getByLabelText('Ablaufdatum');
    expect(expiryBeforeDirect).toHaveValue(dateInDays(90));
    await user.click(directEdit);
    expect(directEdit).toBeChecked();
    expect(prepare).not.toBeChecked();
    expect(expiryBeforeDirect).toHaveValue('');
    expect(expiryBeforeDirect).toHaveAttribute('max', dateInDays(7));
    expect(directEdit).toHaveAccessibleDescription(
      'Änderungen an der Kulturbibliothek über dieses Token gehen ohne Moderation sofort live. '
      + 'Nur für Werkzeuge, denen du vertraust; das Token braucht ein Ablaufdatum.',
    );
    const expiry = screen.getByLabelText('Ablaufdatum');
    expect(expiry).toHaveAccessibleDescription(/^Pflicht für direkte Bearbeitung: spätestens /);

    // Without an expiry nothing is sent and the field explains what is missing.
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(createMock).not.toHaveBeenCalled();
    expect(expiry).toHaveAttribute('aria-invalid', 'true');
    expect(expiry).toHaveAccessibleDescription(/^Direkte Bearbeitung braucht ein Ablaufdatum bis spätestens /);
    expect(expiry).toHaveFocus();

    // A date beyond the seven-day lifetime is refused as well.
    fireEvent.change(expiry, { target: { value: dateInDays(30) } });
    expect(expiry).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(createMock).not.toHaveBeenCalled();
    expect(expiry).toHaveAccessibleDescription(/^Wähle ein Datum bis spätestens /);

    const expiresOn = dateInDays(7);
    fireEvent.change(expiry, { target: { value: expiresOn } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Library sync',
      project: 1,
      scope: 'write',
      expires_at: new Date(`${expiresOn}T23:59:59`).toISOString(),
      library_direct_edit: true,
    });
  });

  it('keeps the expiry optional once direct library edits are switched off (#2761)', async () => {
    const user = userEvent.setup();
    authUser.is_superuser = true;
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken({ scope: 'write' }) });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Sync');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    const directEdit = screen.getByRole('switch', { name: 'Kulturbibliothek direkt bearbeiten' });
    await user.click(directEdit);
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(createMock).not.toHaveBeenCalled();
    await user.click(directEdit);
    expect(screen.getByLabelText('Ablaufdatum (optional)')).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Sync', project: 1, scope: 'write', expires_at: null,
    });
  });

  it('hides the library expiry error once the token becomes read-only (#2761, #2931)', async () => {
    const user = userEvent.setup();
    authUser.is_public_library_moderator = true;
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Sync');
    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    await user.click(screen.getByRole('switch', { name: PREPARE_LABEL }));
    fireEvent.change(screen.getByLabelText('Ablaufdatum'), { target: { value: '' } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
    expect(screen.getByLabelText('Ablaufdatum')).toHaveAttribute('aria-invalid', 'true');

    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen' }));

    const expiry = screen.getByLabelText('Ablaufdatum (optional)');
    expect(expiry).not.toHaveAttribute('aria-invalid', 'true');
    expect(expiry).not.toHaveAccessibleDescription(/Vorbereitete Änderungen/);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('marks a token that edits the crop library directly or prepares changes (#2931)', async () => {
    listMock.mockResolvedValue({
      data: [
        token({ scope: 'write', library_direct_edit: true, library_changes: 'direct' }),
        token({ id: 11, name: 'Prep', scope: 'write', library_prepare_changes: true, library_changes: 'prepare' }),
      ],
    });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Bibliothek direkt')).toBeInTheDocument();
    expect(screen.getByText('Bibliothek vorbereitet')).toBeInTheDocument();
  });

  it('offers moderation queue read access only to moderators, including read tokens (#2503)', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({
      data: createdToken({ scope: 'read', library_moderation_read: true }),
    });

    const { unmount } = render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    expect(screen.queryByRole('switch', { name: 'Moderationswarteschlange lesen' })).not.toBeInTheDocument();
    unmount();

    authUser.is_public_library_moderator = true;
    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Moderation triage');
    const modRead = screen.getByRole('switch', { name: 'Moderationswarteschlange lesen' });
    expect(modRead).toHaveAccessibleDescription(
      'Dieses Token darf die Moderationswarteschlange der Kulturbibliothek nur lesend abrufen (ohne Entscheidungen).',
    );
    await user.click(modRead);
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Moderation triage',
      project: 1,
      scope: 'read',
      expires_at: null,
      library_moderation_read: true,
    });
  });

  it('offers suggested decisions only together with queue access (#2751)', async () => {
    const user = userEvent.setup();
    authUser.is_public_library_moderator = true;
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({
      data: createdToken({ scope: 'read', library_moderation_read: true, library_moderation_suggest: true }),
    });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Moderation triage');
    const suggest = screen.getByRole('switch', { name: 'Entscheidungsvorschläge eintragen' });
    expect(suggest).toBeDisabled();
    expect(suggest).toHaveAccessibleDescription(
      'Dieses Token darf zu offenen Beiträgen einen Vorschlag hinterlegen. Annehmen und ablehnen kannst nur du in der App.',
    );

    const modRead = screen.getByRole('switch', { name: 'Moderationswarteschlange lesen' });
    await user.click(modRead);
    await user.click(suggest);
    expect(suggest).toBeChecked();
    // Switching the queue access off switches suggestions off too.
    await user.click(modRead);
    expect(suggest).not.toBeChecked();
    expect(suggest).toBeDisabled();
    await user.click(modRead);
    await user.click(suggest);
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      name: 'Moderation triage',
      project: 1,
      scope: 'read',
      expires_at: null,
      library_moderation_read: true,
      library_moderation_suggest: true,
    });
  });

  it('marks a token that may add suggested decisions (#2751)', async () => {
    listMock.mockResolvedValue({
      data: [token({ scope: 'read', library_moderation_read: true, library_moderation_suggest: true })],
    });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Moderation (Vorschläge)')).toBeInTheDocument();
  });

  it('marks a token with moderation queue read access', async () => {
    listMock.mockResolvedValue({ data: [token({ scope: 'read', library_moderation_read: true })] });

    render(<AccountSettingsApiTokensCard />);

    expect(await screen.findByText('Moderation (lesen)')).toBeInTheDocument();
  });

  it('shows the plaintext token once, with an explicit one-time warning', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockResolvedValue({ data: createdToken() });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');

    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Codex');
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/nur dieses eine Mal angezeigt und kann danach nicht erneut abgerufen werden/),
    ).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('ofp_pat_plaintext-shown-once')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Ich habe das Token gespeichert' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('ofp_pat_plaintext-shown-once')).not.toBeInTheDocument();
  });

  it('revokes a token and reloads the list', async () => {
    const user = userEvent.setup();
    listMock
      .mockResolvedValueOnce({ data: [token()] })
      .mockResolvedValueOnce({ data: [token({ status: 'revoked' })] });
    revokeMock.mockResolvedValue({ data: token({ status: 'revoked' }) });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Codex');

    await user.click(screen.getByRole('button', { name: 'Widerrufen' }));

    await waitFor(() => expect(revokeMock).toHaveBeenCalledWith(10));
    expect(screen.getByRole('button', {
      name: 'Abgelaufene und widerrufene Tokens anzeigen (1)',
    })).toBeInTheDocument();
    expect(screen.queryByText('Codex')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Widerrufen' })).not.toBeInTheDocument();
  });

  it('offers no token creation when the user belongs to no project', async () => {
    const originalMemberships = authUser.memberships;
    authUser.memberships = [];
    listMock.mockResolvedValue({ data: [] });

    try {
      render(<AccountSettingsApiTokensCard />);

      expect(
        await screen.findByText(
          'Du musst Mitglied in einem Projekt sein, um ein API-Token erstellen zu können.',
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Token erstellen' })).toBeDisabled();
    } finally {
      authUser.memberships = originalMemberships;
    }
  });

  it('surfaces a creation error instead of pretending the token exists', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockRejectedValue(new Error('boom'));

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');

    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Codex');
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('limits the expiry date to tomorrow up to one year ahead, or seven days for direct edits (#2766, #3161)', async () => {
    const user = userEvent.setup();
    authUser.is_public_library_moderator = true;
    authUser.is_superuser = true;
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

    const expiry = screen.getByLabelText('Ablaufdatum (optional)');
    expect(expiry).toHaveAttribute('min', dateInDays(1));
    expect(expiry).toHaveAttribute('max', dateInDays(365));

    await user.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await user.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    await user.click(screen.getByRole('switch', { name: PREPARE_LABEL }));
    expect(screen.getByLabelText('Ablaufdatum')).toHaveAttribute('max', dateInDays(365));

    await user.click(screen.getByRole('switch', { name: DIRECT_LABEL }));
    expect(screen.getByLabelText('Ablaufdatum')).toHaveAttribute('max', dateInDays(7));
  });

  it('explains an expiry date outside the picker limits at the date field without a request (#2766)', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Codex');
    const expiry = screen.getByLabelText('Ablaufdatum (optional)');

    for (const [days, message] of [
      [800, 'Wähle ein Datum innerhalb der nächsten 365 Tage.'],
      [-3, 'Wähle ein Datum in der Zukunft.'],
    ] as const) {
      fireEvent.change(expiry, { target: { value: dateInDays(days) } });
      await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);
      expect(expiry).toHaveAttribute('aria-invalid', 'true');
      expect(expiry).toHaveAccessibleDescription(message);
      expect(expiry).toHaveFocus();
      expect(screen.getAllByRole('button', { name: 'Token erstellen' })[0]).toBeEnabled();
    }
    expect(createMock).not.toHaveBeenCalled();
  });

  it('shows a rejected expiry date at the date field instead of a generic error (#2766)', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });
    createMock.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          expires_at: ['The expiry date must be within 365 days.'],
          code: 'validation_error',
          field_errors: { expires_at: [{ code: 'expiry_too_far', limit: 365 }] },
        },
        headers: {},
      },
    });

    render(<AccountSettingsApiTokensCard />);
    await screen.findByText('Du hast noch keine API-Tokens erstellt.');
    await user.click(screen.getByRole('button', { name: 'Token erstellen' }));
    await user.type(screen.getByLabelText('Name'), 'Codex');
    fireEvent.change(screen.getByLabelText('Ablaufdatum (optional)'), { target: { value: dateInDays(30) } });
    await user.click(screen.getAllByRole('button', { name: 'Token erstellen' })[0]);

    const expiry = screen.getByLabelText('Ablaufdatum (optional)');
    await waitFor(() => expect(expiry).toHaveAttribute('aria-invalid', 'true'));
    expect(expiry).toHaveAccessibleDescription('Wähle ein Datum innerhalb der nächsten 365 Tage.');
    expect(expiry).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Token erstellen' })[0]).toBeEnabled();

    fireEvent.change(expiry, { target: { value: dateInDays(31) } });
    expect(expiry).not.toHaveAttribute('aria-invalid', 'true');
  });
  it('asks for a missing name at the field instead of creating a token', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue({ data: [] });

    render(<AccountSettingsApiTokensCard />);
    await user.click(await screen.findByRole('button', { name: /Token erstellen/ }));
    await user.click(screen.getByRole('button', { name: /Token erstellen/ }));

    const field = screen.getByLabelText('Name');
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription('Gib einen Namen ein.');
    expect(createMock).not.toHaveBeenCalled();

    await user.type(field, 'Codex');
    expect(field).not.toHaveAttribute('aria-invalid', 'true');
  });

});
