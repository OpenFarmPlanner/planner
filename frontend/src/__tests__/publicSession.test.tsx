import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { resetPublicSessionCache } from '../auth/usePublicSession';
import LanguageSynchronizer from '../i18n/LanguageSynchronizer';
import HomePage from '../pages/public/HomePage';

const account = {
  authenticated: true as const,
  id: 7,
  email: 'gardener@example.org',
  display_label: 'Gardener Example',
  ui_language: 'fr',
  resolved_project_id: 12,
  memberships: [{ project_id: 12, project_name: 'Farm', role: 'admin' }],
  pending_consents: [],
  is_guest_demo: false,
  guest_demo_session_id: null,
};

const json = (body: unknown, status = 200): Response => (
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
);

/** Every request the page makes, as `METHOD path`. */
let requests: string[] = [];

function serveSession(me: () => Promise<Response>, logoutStatus = 200): void {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, window.location.origin).pathname.replace(/^\/api/, '');
    requests.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/auth/me/') return me();
    return json({ detail: 'ok' }, path === '/auth/logout/' ? logoutStatus : 200);
  }));
}

/** The real provider on a public URL, which skips its own session probe. */
function renderHomePage(): void {
  render(
    <MemoryRouter>
      <AuthProvider>
        <LanguageSynchronizer />
        <HomePage />
      </AuthProvider>
    </MemoryRouter>,
  );
}

const banner = (): HTMLElement => screen.getByRole('banner');

async function expectSignedOutLook(): Promise<void> {
  await waitFor(() => expect(requests).toContain('GET /auth/me/'));
  expect(within(banner()).getByRole('link', { name: 'Anmelden' })).toHaveAttribute('href', '/login');
  expect(screen.queryByRole('link', { name: 'Zur App' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Registrieren' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Demo ohne Registrierung ansehen' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Demo starten' })).toBeInTheDocument();
  expect(screen.queryByTestId('hero-height-keeper')).not.toBeInTheDocument();
}

beforeEach(() => {
  requests = [];
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPublicSessionCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('public page session (#2929)', () => {
  it('offers the app instead of sign-in, registration and demo to a signed-in visitor', async () => {
    serveSession(async () => json(account));
    renderHomePage();

    // Topbar, hero and closing section.
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Zur App' })).toHaveLength(3));
    for (const link of screen.getAllByRole('link', { name: 'Zur App' })) {
      expect(link).toHaveAttribute('href', '/login');
    }
    expect(screen.queryByRole('link', { name: 'Anmelden' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Registrieren' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Demo/ })).not.toBeInTheDocument();
    // The hero card holds no placeholder; its height is kept outside it.
    expect(within(screen.getByTestId('hero-card')).queryByText('Demo')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('hero-height-keeper')).toHaveLength(2);
  });

  it('only reads the session', async () => {
    window.localStorage.setItem('activeProjectId', '3');
    window.localStorage.setItem('guestMarker', 'kept');
    serveSession(async () => json(account));
    renderHomePage();
    await screen.findAllByRole('link', { name: 'Zur App' });

    expect(requests).toEqual(['GET /auth/me/']);
    expect({ ...window.localStorage }).toEqual({ activeProjectId: '3', guestMarker: 'kept' });
    expect(window.sessionStorage).toHaveLength(0);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the signed-out page to a signed-out visitor', async () => {
    serveSession(async () => json({ authenticated: false }));
    renderHomePage();
    await expectSignedOutLook();
  });

  it('counts a guest demo as signed out and leaves it running', async () => {
    serveSession(async () => json({ ...account, is_guest_demo: true, guest_demo_session_id: 4 }));
    renderHomePage();
    await expectSignedOutLook();
    expect(requests).toEqual(['GET /auth/me/']);
  });

  it.each([
    ['the server fails', async () => json({ detail: 'broken' }, 502)],
    ['the server is unreachable', async () => { throw new TypeError('Failed to fetch'); }],
  ])('stays signed out without a message when %s', async (_name, me) => {
    serveSession(me);
    renderHomePage();
    await expectSignedOutLook();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('names the account and signs out without leaving the page', async () => {
    const user = userEvent.setup();
    serveSession(async () => json(account));
    renderHomePage();

    await user.click(await screen.findByRole('button', { name: 'Account' }));
    const menu = screen.getByRole('menu');
    expect(menu).toHaveTextContent('Gardener Example');
    expect(within(menu).getByRole('menuitem', { name: 'Kontoeinstellungen' }))
      .toHaveAttribute('href', '/app/account-settings');
    await user.click(within(menu).getByRole('menuitem', { name: 'Abmelden' }));

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(requests).toContain('POST /auth/logout/');
    expect(within(banner()).getByRole('link', { name: 'Anmelden' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Registrieren' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Demo starten' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Zur App' })).not.toBeInTheDocument();
  });

  it('keeps the signed-in page and reports a failed sign-out', async () => {
    const user = userEvent.setup();
    serveSession(async () => json(account), 500);
    renderHomePage();

    await user.click(await screen.findByRole('button', { name: 'Account' }));
    await user.click(screen.getByRole('menuitem', { name: 'Abmelden' }));

    expect(await screen.findByText(/Abmeldung fehlgeschlagen/)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Abmelden' })).toBeInTheDocument();
  });
});
