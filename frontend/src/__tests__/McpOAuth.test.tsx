import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import AccountSettingsMcpConnectionsCard from '../pages/accountSettingsMcpConnectionsCard';
import McpOAuthAuthorizePage from '../pages/McpOAuthAuthorizePage';
import type { McpOAuthAuthorizeContext, McpOAuthConnection } from '../api/types';

const listConnectionsMock = vi.fn();
const updateConnectionMock = vi.fn();
const revokeConnectionMock = vi.fn();
const getAuthorizeContextMock = vi.fn();
const submitAuthorizeDecisionMock = vi.fn();

vi.mock('../api/api', () => ({
  mcpOAuthAPI: {
    listConnections: () => listConnectionsMock(),
    updateConnection: (id: number, payload: unknown) => updateConnectionMock(id, payload),
    revokeConnection: (id: number) => revokeConnectionMock(id),
    getAuthorizeContext: (params: URLSearchParams) => getAuthorizeContextMock(params),
    submitAuthorizeDecision: (payload: unknown) => submitAuthorizeDecisionMock(payload),
  },
}));

const mockAuth = vi.hoisted(() => ({ isModerator: false }));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: {
      memberships: [
        { project_id: 7, project_name: 'Sonnenhof', role: 'admin' },
        { project_id: 9, project_name: 'Bergfeld', role: 'member' },
      ],
      is_public_library_moderator: mockAuth.isModerator,
    },
  }),
}));

const MODERATION_SWITCH = 'Moderationswarteschlange lesen';
const SUGGEST_SWITCH = 'Entscheidungsvorschläge eintragen';

function makeConnection(overrides: Partial<McpOAuthConnection> = {}): McpOAuthConnection {
  return {
    id: 1,
    client_id: 'ofp_mcp_cli_test',
    client_name: 'Claude',
    client_uri: 'https://claude.ai',
    projects: [{ id: 7, name: 'Sonnenhof', scope: 'write' }],
    auto_add_new_projects: false,
    library_moderation_read: false,
    library_moderation_suggest: false,
    status: 'active',
    created_at: '2026-12-09T10:00:00Z',
    last_used_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function makeAuthContext(
  overrides: Partial<McpOAuthAuthorizeContext> = {},
): McpOAuthAuthorizeContext {
  return {
    client_id: 'ofp_mcp_cli_test',
    client_name: 'Claude',
    client_id_host: '',
    client_uri: 'https://claude.ai',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    redirect_host: 'claude.ai',
    requested_scope: 'write',
    allowed_scopes: ['read', 'write'],
    resource: 'https://openfarmplanner.org/api/mcp',
    state: 'state-xyz',
    projects: [
      { id: 7, name: 'Sonnenhof' },
      { id: 9, name: 'Bergfeld' },
    ],
    can_read_library_moderation: false,
    ...overrides,
  };
}

describe('AccountSettingsMcpConnectionsCard', () => {
  beforeEach(() => {
    listConnectionsMock.mockReset();
    updateConnectionMock.mockReset();
    revokeConnectionMock.mockReset();
    mockAuth.isModerator = false;
  });

  it('marks connections that may read the moderation queue', async () => {
    listConnectionsMock.mockResolvedValueOnce({
      data: [
        makeConnection({ library_moderation_read: true }),
        makeConnection({ id: 2, client_name: 'ChatGPT' }),
      ],
    });

    render(<AccountSettingsMcpConnectionsCard />);

    expect(await screen.findByText('ChatGPT')).toBeInTheDocument();
    expect(screen.getAllByText('Moderation (lesen)')).toHaveLength(1);
  });

  it('lets a moderator switch moderation queue access in the edit dialog', async () => {
    mockAuth.isModerator = true;
    const connection = makeConnection();
    listConnectionsMock.mockResolvedValue({ data: [connection] });
    updateConnectionMock.mockResolvedValueOnce({
      data: { ...connection, library_moderation_read: true },
    });

    render(<AccountSettingsMcpConnectionsCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Verbindung bearbeiten' });
    const moderationSwitch = within(dialog).getByRole('switch', { name: MODERATION_SWITCH });

    expect(moderationSwitch).not.toBeChecked();
    expect(moderationSwitch).toHaveAccessibleDescription(
      'Diese Verbindung darf offene Beiträge zur Kulturbibliothek lesen, aber nicht darüber entscheiden. Namen und Vertrauensstufen werden nicht übertragen.',
    );
    await userEvent.click(moderationSwitch);
    // Granting queue access is more access: the data transfer notice appears.
    expect(within(dialog).getByText(/externen KI-Client übertragen/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() =>
      expect(updateConnectionMock).toHaveBeenCalledWith(1, {
        projects: [{ project_id: 7, scope: 'write' }],
        auto_add_new_projects: false,
        library_moderation_read: true,
        library_moderation_suggest: false,
      }),
    );
  });

  it('lets a moderator switch suggested decisions only together with queue access (#2751)', async () => {
    mockAuth.isModerator = true;
    const connection = makeConnection({ library_moderation_read: true });
    listConnectionsMock.mockResolvedValue({ data: [connection] });
    updateConnectionMock.mockResolvedValue({
      data: { ...connection, library_moderation_suggest: true },
    });

    render(<AccountSettingsMcpConnectionsCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Verbindung bearbeiten' });
    const suggestSwitch = within(dialog).getByRole('switch', { name: SUGGEST_SWITCH });
    expect(suggestSwitch).not.toBeChecked();
    expect(suggestSwitch).toHaveAccessibleDescription(
      'Diese Verbindung darf zu offenen Beiträgen einen Vorschlag hinterlegen. Annehmen und ablehnen kannst nur du in der App.',
    );

    await userEvent.click(suggestSwitch);
    await userEvent.click(within(dialog).getByRole('switch', { name: MODERATION_SWITCH }));
    // Switching the queue access off switches suggestions off as well.
    expect(suggestSwitch).not.toBeChecked();
    expect(suggestSwitch).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('switch', { name: MODERATION_SWITCH }));
    await userEvent.click(suggestSwitch);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() =>
      expect(updateConnectionMock).toHaveBeenCalledWith(1, {
        projects: [{ project_id: 7, scope: 'write' }],
        auto_add_new_projects: false,
        library_moderation_read: true,
        library_moderation_suggest: true,
      }),
    );
  });

  it('marks connections that may add suggested decisions (#2751)', async () => {
    listConnectionsMock.mockResolvedValueOnce({
      data: [makeConnection({ library_moderation_read: true, library_moderation_suggest: true })],
    });

    render(<AccountSettingsMcpConnectionsCard />);

    expect(await screen.findByText('Moderation (Vorschläge)')).toBeInTheDocument();
  });

  it('lists the projects and permissions of active connections and revokes on button click', async () => {
    const active = makeConnection({
      projects: [
        { id: 9, name: 'Bergfeld', scope: 'read' },
        { id: 7, name: 'Sonnenhof', scope: 'write' },
      ],
    });
    const revoked = makeConnection({
      id: 2,
      client_name: 'Old Client',
      status: 'revoked',
      revoked_at: '2026-12-09T11:00:00Z',
    });
    listConnectionsMock
      .mockResolvedValueOnce({ data: [active, revoked] })
      .mockResolvedValueOnce({ data: [revoked] });
    revokeConnectionMock.mockResolvedValueOnce({ data: { ...active, status: 'revoked' } });

    render(<AccountSettingsMcpConnectionsCard />);

    expect(await screen.findByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('Sonnenhof')).toBeInTheDocument();
    expect(screen.getByText('Bergfeld')).toBeInTheDocument();
    expect(screen.getByText('Lesen und schreiben')).toBeInTheDocument();
    expect(screen.getByText('Lesen')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Widerrufene Verbindungen anzeigen \(1\)/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Anleitung im Handbuch' })).toHaveAttribute(
      'href',
      '/handbuch/ki-assistenten',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Widerrufen' }));

    await waitFor(() => expect(revokeConnectionMock).toHaveBeenCalledWith(1));
    expect(
      await screen.findByText('Die Verbindung für „Claude“ wurde widerrufen.'),
    ).toBeInTheDocument();
  });

  it('offers no edit or revoke action for a revoked connection', async () => {
    listConnectionsMock.mockResolvedValueOnce({
      data: [makeConnection({ status: 'revoked', revoked_at: '2026-12-09T11:00:00Z' })],
    });

    render(<AccountSettingsMcpConnectionsCard />);

    await userEvent.click(
      await screen.findByRole('button', { name: /Widerrufene Verbindungen anzeigen \(1\)/i }),
    );
    expect(await screen.findByText('Claude')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bearbeiten' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Widerrufen' })).not.toBeInTheDocument();
  });

  it('edits a connection with its current values and rejects an empty selection', async () => {
    const connection = makeConnection();
    listConnectionsMock.mockResolvedValue({ data: [connection] });
    updateConnectionMock.mockResolvedValueOnce({
      data: {
        ...connection,
        projects: [
          { id: 9, name: 'Bergfeld', scope: 'read' },
          { id: 7, name: 'Sonnenhof', scope: 'write' },
        ],
      },
    });

    render(<AccountSettingsMcpConnectionsCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bearbeiten' }));

    const dialog = await screen.findByRole('dialog', { name: 'Verbindung bearbeiten' });
    const sonnenhof = within(dialog).getByRole('checkbox', { name: 'Sonnenhof' });
    expect(sonnenhof).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Bergfeld' })).not.toBeChecked();
    expect(
      within(dialog).getByRole('combobox', { name: 'Berechtigungen für Sonnenhof' }),
    ).toHaveTextContent('Lesen und schreiben');
    expect(
      within(dialog).getByRole('switch', {
        name: 'Neue Projekte, die ich erstelle, automatisch hinzufügen',
      }),
    ).not.toBeChecked();
    // Only moderators are offered moderation queue access.
    expect(within(dialog).queryByRole('switch', { name: MODERATION_SWITCH })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/externen KI-Client übertragen/)).not.toBeInTheDocument();

    await userEvent.click(sonnenhof);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(
      await within(dialog).findByText(
        'Wähle mindestens ein Projekt aus. Um den Zugriff ganz zu beenden, widerrufe die Verbindung.',
      ),
    ).toBeInTheDocument();
    expect(updateConnectionMock).not.toHaveBeenCalled();
    const firstBox = within(dialog).getAllByRole('checkbox')[0];
    expect(firstBox).toHaveFocus();
    within(dialog).getByRole('button', { name: 'Speichern' }).focus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(firstBox).toHaveFocus();

    await userEvent.click(sonnenhof);
    expect(within(dialog).queryByText(/externen KI-Client übertragen/)).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Bergfeld' }));
    // A project that was not connected before grants more: the data transfer notice appears.
    expect(within(dialog).getByText(/externen KI-Client übertragen/)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() =>
      expect(updateConnectionMock).toHaveBeenCalledWith(1, {
        projects: [
          { project_id: 7, scope: 'read' },
          { project_id: 9, scope: 'read' },
        ],
        auto_add_new_projects: false,
      }),
    );
    expect(
      await screen.findByText('Die Verbindung für „Claude“ wurde gespeichert.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Verbindung bearbeiten' })).not.toBeInTheDocument(),
    );
  });

  it('shows the data transfer notice only when a permission is raised', async () => {
    listConnectionsMock.mockResolvedValue({ data: [makeConnection()] });

    render(<AccountSettingsMcpConnectionsCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Verbindung bearbeiten' });

    await userEvent.click(
      within(dialog).getByRole('combobox', { name: 'Berechtigungen für Sonnenhof' }),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Lesen' }));
    expect(within(dialog).queryByText(/externen KI-Client übertragen/)).not.toBeInTheDocument();

    await userEvent.click(
      within(dialog).getByRole('combobox', { name: 'Berechtigungen für Sonnenhof' }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Lesen, schreiben und löschen' }),
    );
    expect(within(dialog).getByText(/externen KI-Client übertragen/)).toBeInTheDocument();
  });
});

describe('McpOAuthAuthorizePage', () => {
  beforeEach(() => {
    getAuthorizeContextMock.mockReset();
    submitAuthorizeDecisionMock.mockReset();
  });

  function renderAuthorizePage() {
    render(
      <MemoryRouter
        initialEntries={[
          '/app/mcp/authorize?client_id=ofp_mcp_cli_test&response_type=code&code_challenge=abc&code_challenge_method=S256&scope=read%20write%20delete&state=state-xyz',
        ]}
      >
        <Routes>
          <Route path="/app/mcp/authorize" element={<McpOAuthAuthorizePage />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('preselects a single project with read access even when the client requests every scope', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({
      data: makeAuthContext({
        requested_scope: 'delete',
        allowed_scopes: ['read', 'write', 'delete'],
        projects: [{ id: 7, name: 'Sonnenhof' }],
      }),
    });
    submitAuthorizeDecisionMock.mockResolvedValue({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc' },
    });
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });

    renderAuthorizePage();

    expect(await screen.findByRole('checkbox', { name: 'Sonnenhof' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Berechtigungen für Sonnenhof' })).toHaveTextContent(
      'Lesen',
    );
    expect(screen.queryByRole('checkbox', { name: 'Alle auswählen' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    await waitFor(() =>
      expect(submitAuthorizeDecisionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'approve',
          projects: [{ project_id: 7, scope: 'read' }],
          auto_add_new_projects: false,
        }),
      ),
    );
    vi.unstubAllGlobals();
  });

  it('names the verified host of a metadata-document client and its loopback redirect', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({
      data: makeAuthContext({
        client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
        client_name: 'Claude Code',
        client_id_host: 'claude.ai',
        redirect_uri: 'http://localhost:3118/callback',
        redirect_host: 'localhost:3118',
      }),
    });

    renderAuthorizePage();

    expect(await screen.findByText(/Claude Code \(claude\.ai\)/)).toHaveTextContent(
      'Die Anmeldung kehrt danach zu localhost:3118 auf diesem Gerät zurück.',
    );
  });

  it('preselects nothing among several projects and submits a permission per selected project', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({ data: makeAuthContext() });
    submitAuthorizeDecisionMock.mockResolvedValueOnce({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=state-xyz' },
    });
    const assignMock = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign: assignMock });

    renderAuthorizePage();

    expect(await screen.findByText(/Claude \(claude\.ai\)/)).toBeInTheDocument();
    expect(screen.getByText(/externen KI-Client übertragen/i)).toBeInTheDocument();
    expect(screen.getByText(/Die Verbindung sieht nur die ausgewählten Projekte/)).toBeInTheDocument();
    expect(screen.queryByText(/auf diesem Gerät/)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Sonnenhof' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Bergfeld' })).not.toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    expect(screen.getByText('Wähle mindestens ein Projekt aus.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Alle auswählen' })).toHaveFocus();
    expect(screen.getByRole('checkbox', { name: 'Sonnenhof' })).toHaveAccessibleDescription('Wähle mindestens ein Projekt aus.');
    expect(submitAuthorizeDecisionMock).not.toHaveBeenCalled();

    // A second empty press takes the user back to the selection, too.
    screen.getByRole('button', { name: 'Zugriff erlauben' }).focus();
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    expect(screen.getByRole('checkbox', { name: 'Alle auswählen' })).toHaveFocus();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Alle auswählen' }));
    expect(screen.getByRole('checkbox', { name: 'Sonnenhof' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Bergfeld' })).toBeChecked();
    expect(screen.queryByText('Wähle mindestens ein Projekt aus.')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('combobox', { name: 'Berechtigungen für Bergfeld' }));
    // The client asked for write access only, so delete is not offered.
    expect(
      screen.queryByRole('option', { name: 'Lesen, schreiben und löschen' }),
    ).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    await userEvent.click(
      screen.getByRole('switch', {
        name: 'Neue Projekte, die ich erstelle, automatisch hinzufügen',
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));

    await waitFor(() =>
      expect(submitAuthorizeDecisionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          client_id: 'ofp_mcp_cli_test',
          decision: 'approve',
          projects: [
            { project_id: 7, scope: 'read' },
            { project_id: 9, scope: 'write' },
          ],
          auto_add_new_projects: true,
        }),
      ),
    );
    expect(assignMock).toHaveBeenCalledWith(
      'https://claude.ai/api/mcp/auth_callback?code=abc&state=state-xyz',
    );
    vi.unstubAllGlobals();
  });

  it('offers moderators the moderation queue switch, off by default', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({
      data: makeAuthContext({
        projects: [{ id: 7, name: 'Sonnenhof' }],
        can_read_library_moderation: true,
      }),
    });
    submitAuthorizeDecisionMock.mockResolvedValue({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc' },
    });
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });

    renderAuthorizePage();

    const moderationSwitch = await screen.findByRole('switch', { name: MODERATION_SWITCH });
    const suggestSwitch = screen.getByRole('switch', { name: SUGGEST_SWITCH });
    expect(moderationSwitch).not.toBeChecked();
    expect(suggestSwitch).not.toBeChecked();
    expect(suggestSwitch).toBeDisabled();
    await userEvent.click(moderationSwitch);
    await userEvent.click(suggestSwitch);
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    await waitFor(() =>
      expect(submitAuthorizeDecisionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: 'approve',
          library_moderation_read: true,
          library_moderation_suggest: true,
        }),
      ),
    );
    vi.unstubAllGlobals();
  });

  it('shows no moderation queue switch to other users and never sends it', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({
      data: makeAuthContext({ projects: [{ id: 7, name: 'Sonnenhof' }] }),
    });
    submitAuthorizeDecisionMock.mockResolvedValue({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc' },
    });
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });

    renderAuthorizePage();

    expect(await screen.findByRole('checkbox', { name: 'Sonnenhof' })).toBeChecked();
    expect(screen.queryByRole('switch', { name: MODERATION_SWITCH })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: SUGGEST_SWITCH })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    await waitFor(() => expect(submitAuthorizeDecisionMock).toHaveBeenCalled());
    expect(submitAuthorizeDecisionMock.mock.calls[0][0].library_moderation_read).toBeUndefined();
    expect(submitAuthorizeDecisionMock.mock.calls[0][0].library_moderation_suggest).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('keeps the permission of an unselected project disabled', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({ data: makeAuthContext() });

    renderAuthorizePage();

    const permission = await screen.findByRole('combobox', { name: 'Berechtigungen für Sonnenhof' });
    expect(permission).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Sonnenhof' }));
    expect(permission).not.toHaveAttribute('aria-disabled');
  });
});
