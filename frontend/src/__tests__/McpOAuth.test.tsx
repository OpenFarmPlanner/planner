import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import AccountSettingsMcpConnectionsCard from '../pages/accountSettingsMcpConnectionsCard';
import McpOAuthAuthorizePage from '../pages/McpOAuthAuthorizePage';
import type { McpOAuthAuthorizeContext, McpOAuthConnection } from '../api/types';

const listConnectionsMock = vi.fn();
const revokeConnectionMock = vi.fn();
const getAuthorizeContextMock = vi.fn();
const submitAuthorizeDecisionMock = vi.fn();

vi.mock('../api/api', () => ({
  mcpOAuthAPI: {
    listConnections: () => listConnectionsMock(),
    revokeConnection: (id: number) => revokeConnectionMock(id),
    getAuthorizeContext: (params: URLSearchParams) => getAuthorizeContextMock(params),
    submitAuthorizeDecision: (payload: unknown) => submitAuthorizeDecisionMock(payload),
  },
}));

function makeConnection(overrides: Partial<McpOAuthConnection> = {}): McpOAuthConnection {
  return {
    id: 1,
    client_id: 'ofp_mcp_cli_test',
    client_name: 'Claude',
    client_uri: 'https://claude.ai',
    project: 7,
    project_name: 'Sonnenhof',
    scope: 'write',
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
    ...overrides,
  };
}

describe('AccountSettingsMcpConnectionsCard', () => {
  beforeEach(() => {
    listConnectionsMock.mockReset();
    revokeConnectionMock.mockReset();
  });

  it('lists active MCP connections and revokes on button click', async () => {
    const active = makeConnection();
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
    expect(screen.getByRole('button', { name: /Widerrufene Verbindungen anzeigen \(1\)/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Anleitung im Handbuch' })).toHaveAttribute(
      'href',
      '/handbuch/ki-assistenten',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Widerrufen' }));

    await waitFor(() => expect(revokeConnectionMock).toHaveBeenCalledWith(1));
    expect(await screen.findByText(/Claude.*Sonnenhof.*widerrufen/i)).toBeInTheDocument();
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

  it('preselects read access even when the client requests every scope', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({
      data: makeAuthContext({
        requested_scope: 'delete',
        allowed_scopes: ['read', 'write', 'delete'],
      }),
    });
    submitAuthorizeDecisionMock.mockResolvedValue({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc' },
    });
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() });

    renderAuthorizePage();

    expect(await screen.findByRole('combobox', { name: 'Berechtigungen' })).toHaveTextContent('Lesen');
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));
    await waitFor(() =>
      expect(submitAuthorizeDecisionMock).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'approve', granted_scope: 'read' }),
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

  it('renders client info, data transfer notice, and submits approval with selected project', async () => {
    getAuthorizeContextMock.mockResolvedValueOnce({ data: makeAuthContext() });
    submitAuthorizeDecisionMock.mockResolvedValueOnce({
      data: { redirect_url: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=state-xyz' },
    });
    const assignMock = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign: assignMock });

    render(
      <MemoryRouter
        initialEntries={[
          '/app/mcp/authorize?client_id=ofp_mcp_cli_test&response_type=code&code_challenge=abc&code_challenge_method=S256&scope=write&state=state-xyz',
        ]}
      >
        <Routes>
          <Route path="/app/mcp/authorize" element={<McpOAuthAuthorizePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Claude \(claude\.ai\)/)).toBeInTheDocument();
    expect(screen.getByText(/externen KI-Client übertragen/i)).toBeInTheDocument();
    expect(screen.queryByText(/auf diesem Gerät/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('combobox', { name: 'Berechtigungen' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Lesen und schreiben' }));
    await userEvent.click(screen.getByRole('button', { name: 'Zugriff erlauben' }));

    await waitFor(() =>
      expect(submitAuthorizeDecisionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          client_id: 'ofp_mcp_cli_test',
          decision: 'approve',
          project_id: 7,
          granted_scope: 'write',
        }),
      ),
    );
    expect(assignMock).toHaveBeenCalledWith(
      'https://claude.ai/api/mcp/auth_callback?code=abc&state=state-xyz',
    );
    vi.unstubAllGlobals();
  });
});
