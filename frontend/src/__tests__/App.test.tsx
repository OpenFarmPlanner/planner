import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { AuthApiError } from '../auth/authApi';
import { resolveRouterBasename } from '../routerBasename';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import translations from '@/test-utils/translations';
import type { AuthUser } from '../auth/types';
import i18n from '../i18n/config';
import { resetEnglishVariant, setEnglishVariant } from '../i18n/englishVariant';
import theme from '../theme';

const originalMatchMedia = window.matchMedia;
const originalLocation = window.location;

function createGuestDemoUser(): AuthUser {
  return {
    id: 99,
    email: 'guest-demo@example.com',
    display_name: 'Demo',
    display_label: 'Demo',
    public_display_name: 'Demo',
    is_active: true,
    default_project_id: 9,
    last_project_id: 9,
    resolved_project_id: 9,
    needs_project_selection: false,
    memberships: [{ project_id: 9, project_name: 'Solawi Sonnenacker', role: 'admin', is_demo_project: true }],
    account_pending_deletion: false,
    scheduled_deletion_at: null,
    pending_consents: [],
    public_library_terms_accepted: false,
    is_guest_demo: true,
    guest_demo_session_id: 123,
  };
}

function createAuthenticatedUser(
  memberships: AuthUser['memberships'] = [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
  resolvedProjectId = memberships[0]?.project_id ?? null,
): AuthUser {
  return {
    id: 1,
    email: 'demo@example.com',
    display_name: 'Demo',
    display_label: 'Demo',
    public_display_name: 'Demo',
    is_active: true,
    default_project_id: resolvedProjectId,
    last_project_id: resolvedProjectId,
    resolved_project_id: resolvedProjectId,
    needs_project_selection: false,
    memberships,
    account_pending_deletion: false,
    scheduled_deletion_at: null,
    pending_consents: [],
    public_library_terms_accepted: false,
    is_guest_demo: false,
    guest_demo_session_id: null,
  };
}

function mockDesktopViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockMobileTopbarViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width') || query.includes('down'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function stubWindowLocation(): {
  replace: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  assign: ReturnType<typeof vi.fn>;
  setHref: ReturnType<typeof vi.fn>;
} {
  const replace = vi.fn();
  const reload = vi.fn();
  const assign = vi.fn();
  const setHref = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      get href() { return originalLocation.href; },
      set href(value: string) { setHref(value); },
      get origin() { return originalLocation.origin; },
      get protocol() { return originalLocation.protocol; },
      get host() { return originalLocation.host; },
      get hostname() { return originalLocation.hostname; },
      get port() { return originalLocation.port; },
      get pathname() { return originalLocation.pathname; },
      get search() { return originalLocation.search; },
      get hash() { return originalLocation.hash; },
      assign,
      replace,
      reload,
      toString: () => originalLocation.toString(),
    },
  });
  return { replace, reload, assign, setHref };
}

const authState = {
  user: null as AuthUser | null,
  isLoading: false,
  activeProjectId: null as number | null,
  login: vi.fn(async () => (({}) as AuthUser)),
  logout: vi.fn(async () => {}),
  register: vi.fn(async () => ({ detail: 'ok' })),
  activate: vi.fn(async () => {}),
  resendActivation: vi.fn(async () => ({ detail: 'ok' })),
  requestPasswordReset: vi.fn(async () => undefined),
  confirmPasswordReset: vi.fn(async () => undefined),
  requestAccountDeletion: vi.fn(async () => ({ detail: 'ok', scheduled_deletion_at: new Date().toISOString() })),
  restoreAccount: vi.fn(async () => (({}) as AuthUser)),
  switchActiveProject: vi.fn(async () => {}),
  startGuestDemo: vi.fn(async () => createGuestDemoUser()),
  endGuestDemo: vi.fn(async () => {}),
};

const projectApiMocks = vi.hoisted(() => ({
  create: vi.fn(async () => ({
    data: {
      id: 2,
      name: 'Beta',
      slug: 'beta',
      description: '',
      is_active: true,
      deleted_at: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  })),
  createDemo: vi.fn(async () => ({
    data: {
      id: 9,
      name: 'Solawi Sonnenacker',
      slug: 'solawi-sonnenacker',
      description: '',
      is_active: true,
      deleted_at: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  })),
  listDeleted: vi.fn(async () => ({ data: [] })),
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    projectAPI: {
      ...actual.projectAPI,
      create: projectApiMocks.create,
      createDemo: projectApiMocks.createDemo,
      listDeleted: projectApiMocks.listDeleted,
    },
  };
});

vi.mock('../commands/useCommandContext', () => ({
  useCommandContext: () => ({
    openPalette: vi.fn(),
    closePalette: vi.fn(),
    registerCommands: vi.fn(() => () => {}),
    registerCreateActions: vi.fn(() => () => {}),
    setContextTag: vi.fn(),
    currentContextTags: ['global'],
    activeCreateActions: [],
    runPrimaryCreateAction: vi.fn(),
  }),
  useCommandContextTag: vi.fn(),
  useRegisterCommands: vi.fn(),
  useRegisterCreateActions: vi.fn(),
}));

describe('App', () => {
  beforeEach(async () => {
    vi.useRealTimers();
    authState.user = null;
    authState.isLoading = false;
    authState.activeProjectId = null;
    authState.switchActiveProject.mockClear();
    authState.startGuestDemo.mockClear();
    authState.endGuestDemo.mockClear();
    authState.logout.mockClear();
    authState.startGuestDemo.mockResolvedValue(createGuestDemoUser());
    projectApiMocks.create.mockClear();
    projectApiMocks.createDemo.mockClear();
    projectApiMocks.listDeleted.mockClear();
    projectApiMocks.listDeleted.mockResolvedValue({ data: [] });
    projectApiMocks.createDemo.mockResolvedValue({
      data: {
        id: 9,
        name: 'Solawi Sonnenacker',
        slug: 'solawi-sonnenacker',
        description: '',
        is_active: true,
        deleted_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    });
    await i18n.changeLanguage('de');
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: originalMatchMedia,
    });
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('renders public home page on root path', async () => {
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByText('OpenFarmPlanner')).toBeInTheDocument();
    // "Anmelden" appears both in the sticky topbar and in the hero actions.
    expect(screen.getAllByRole('link', { name: 'Anmelden' })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Impressum' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toBeInTheDocument();
  });

  it('renders the home page content on the very first synchronous pass, not behind a lazy Suspense fallback', () => {
    // Regression guard for the landing-page LCP fix: `/` must never render
    // as a blank Suspense fallback, since that would wipe the build-time
    // prerendered hero image out of the DOM until a lazy chunk round-trips.
    // See docs/seo-and-indexing.md.
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(screen.getByText('OpenFarmPlanner')).toBeInTheDocument();
  });

  it('starts the public guest demo from the landing page', async () => {
    const user = userEvent.setup();

    authState.startGuestDemo.mockImplementationOnce(async () => {
      const demoUser = createGuestDemoUser();
      authState.user = demoUser;
      authState.activeProjectId = demoUser.resolved_project_id;
      return demoUser;
    });

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await user.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    await waitFor(() => {
      expect(authState.startGuestDemo).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/app/fields-beds');
    });
  });

  it('renders the shareable demo link without starting a session automatically', async () => {
    window.history.pushState({}, '', '/demo');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Demo ausprobieren' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Demo jetzt starten' })).toBeInTheDocument();
    expect(authState.startGuestDemo).not.toHaveBeenCalled();
  });

  it('starts the public guest demo from the shareable demo link', async () => {
    const user = userEvent.setup();
    window.history.pushState({}, '', '/demo');

    authState.startGuestDemo.mockImplementationOnce(async () => {
      const demoUser = createGuestDemoUser();
      authState.user = demoUser;
      authState.activeProjectId = demoUser.resolved_project_id;
      return demoUser;
    });

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await user.click(await screen.findByRole('button', { name: 'Demo jetzt starten' }));

    await waitFor(() => {
      expect(authState.startGuestDemo).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/app/fields-beds');
    });
  });

  it('prevents duplicate public guest demo requests while one is running', async () => {
    let resolveRequest: (value: AuthUser) => void = () => {};
    authState.startGuestDemo.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRequest = resolve;
    }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    const button = await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(authState.startGuestDemo).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(button).toBeDisabled();
    });

    act(() => {
      const demoUser = createGuestDemoUser();
      authState.user = demoUser;
      authState.activeProjectId = demoUser.resolved_project_id;
      resolveRequest(demoUser);
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe('/app/fields-beds');
    });
  });

  it('shows a rate-limit message and re-enables the demo button after the retry window', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('Request was throttled.', {
      status: 429,
      retryAfterSeconds: 1,
      payload: { retry_after: 1 },
    }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    const heroDemoButton = await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' });
    // The hero pill shows the short label; the full meaning is its accessible name.
    expect(heroDemoButton).toHaveTextContent(/^Demo$/);
    fireEvent.click(heroDemoButton);

    expect(await screen.findByText(
      'Die Demo wurde vor Kurzem bereits gestartet. Bitte versuche es in weniger als einer Minute erneut.',
    )).toBeInTheDocument();
    // The hero CTA and the closing-section CTA share the same demo-start
    // state, so the rate-limit label shows on both buttons.
    for (const button of screen.getAllByRole('button', { name: 'Demo wieder verfügbar in < 1 Min.' })) {
      expect(button).toBeDisabled();
    }

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Demo ohne Registrierung ansehen' })).not.toBeDisabled();
    }, { timeout: 2500 });
  });

  it('uses a less-than-one-minute rate-limit message for short retry windows', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('Request was throttled.', {
      status: 429,
      retryAfterSeconds: 30,
      payload: { retry_after: 30 },
    }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText(
      'Die Demo wurde vor Kurzem bereits gestartet. Bitte versuche es in weniger als einer Minute erneut.',
    )).toBeInTheDocument();
    // The hero CTA and the closing-section CTA share the same demo-start
    // state, so the rate-limit label shows on both buttons.
    for (const button of screen.getAllByRole('button', { name: 'Demo wieder verfügbar in < 1 Min.' })) {
      expect(button).toBeDisabled();
    }
  });

  it('shows a generic rate-limit message when retry duration is missing or invalid', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('Request was throttled.', {
      status: 429,
      payload: { retry_after: 'later' },
    }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText(
      'Die Demo wurde vor Kurzem bereits gestartet. Bitte versuche es später erneut.',
    )).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Demo ohne Registrierung ansehen' })).not.toBeDisabled();
  });

  it('shows a network-specific error when the public guest demo is unreachable', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('network', { isNetworkError: true }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText(
      'Die Demo ist derzeit nicht erreichbar. Bitte prüfe deine Internetverbindung und versuche es später erneut.',
    )).toBeInTheDocument();
  });

  it('shows a server-specific error when the public guest demo fails on the backend', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('server', { status: 500 }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText(
      'Die Demo konnte wegen eines Serverfehlers nicht gestartet werden. Bitte versuche es später erneut.',
    )).toBeInTheDocument();
  });

  it('shows an unexpected-response error when the public guest demo response cannot be read', async () => {
    authState.startGuestDemo.mockRejectedValueOnce(new AuthApiError('unexpected', {
      status: 200,
      code: 'unexpected_response',
    }));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText(
      'Die Demo konnte nicht gestartet werden, weil die Serverantwort unerwartet war. Bitte versuche es erneut.',
    )).toBeInTheDocument();
  });

  it('shows an error when the public guest demo cannot be started', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    authState.startGuestDemo.mockRejectedValueOnce(new Error('boom'));

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await user.click(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' }));

    expect(await screen.findByText('Demo konnte nicht gestartet werden. Bitte versuche es erneut.')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    consoleErrorSpy.mockRestore();
  });

  it('renders imprint route', async () => {
    window.history.pushState({}, '', '/impressum');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Impressum' })).toBeInTheDocument();
  });

  it('renders privacy route', async () => {
    window.history.pushState({}, '', '/datenschutz');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Datenschutzerklärung' })).toBeInTheDocument();
  });

  it('renders navigation for authenticated users in /app', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = null;
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    // Without any project, project-dependent nav items stay visible for
    // onboarding but are disabled — not real navigable links — until a
    // project exists. See "disables project-dependent navigation..." below
    // for the full disabled-state assertions.
    expect(await screen.findByText('Anbauflächen')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: translations.navigation.locations })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zur Übersicht' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Zur Übersicht' }).length).toBeGreaterThan(0);
    expect(screen.getByText(translations.navigation.crops)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: translations.navigation.plantingPlans })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aktives Projekt wechseln' })).toBeInTheDocument();
  });

  it('disables project-dependent navigation but keeps it visible when the user has no project (onboarding)', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = null;
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    // Still visible, so new users can see what OpenFarmPlanner offers...
    const cropLabel = await screen.findByText(translations.navigation.crops);
    expect(cropLabel).toBeInTheDocument();
    // ...but not a navigable link, and exposed as disabled for assistive tech.
    // (The interactive sidebar row itself — including its hover tooltip and
    // click/keyboard guards — is exercised directly against real pointer/
    // keyboard events in NavListItem.test.tsx; this only has to confirm the
    // wiring from RootLayout produces a disabled, non-link entry.)
    expect(screen.queryByRole('link', { name: translations.navigation.crops })).not.toBeInTheDocument();
    const disabledCropControl = cropLabel.closest('[aria-disabled]');
    expect(disabledCropControl).toHaveAttribute('aria-disabled', 'true');
  });

  it('links logo to dashboard when an active project is selected', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/locations');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    const logoLinks = await screen.findAllByRole('link', { name: 'Zur Übersicht' });
    expect(logoLinks[0]).toHaveAttribute('href', '/app/dashboard');
  });

  it('shows account settings and project settings in three-dot menu on desktop', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    window.history.pushState({}, '', '/app');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByLabelText('Mehr'));
    expect(await screen.findByText('Kontoeinstellungen')).toBeInTheDocument();
    expect(screen.getByText('Projekteinstellungen')).toBeInTheDocument();
  });

  it.each([
    ['/app/project-settings', 'Projekteinstellungen'],
    ['/app/project-selection', 'Projektauswahl'],
    ['/app/public-library-moderation', 'Kulturbibliothek moderieren'],
  ])('shows the app-route title in the topbar for %s', async (path, title) => {
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', path);

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
  });

  it.each([
    ['/app/planting-plans/5', 'de', 'Anbaupläne'],
    ['/app/anbauplaene/5', 'de', 'Anbaupläne'],
    ['/app/planting-plans/5', 'en', 'Planting plans'],
  ])('keeps the Planting plans title, sidebar entry and tab title on the detail route %s (%s)', async (path, language, title) => {
    await i18n.changeLanguage(language);
    mockDesktopViewport();
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', path);

    // The desktop sidebar reads the app theme's surface palette.
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe(`${title} – OpenFarmPlanner`));
    const sidebar = screen.getByRole('complementary');
    const activeEntries = within(sidebar).getAllByRole('link').filter((link) => link.classList.contains('Mui-selected'));
    expect(activeEntries.map((link) => link.getAttribute('href'))).toEqual(['/app/planting-plans']);
  });

  it('redirects the deprecated /app/cultures route to /app/crops', async () => {
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/cultures');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await screen.findByRole('heading', { level: 1, name: 'Meine Kulturen' });
    expect(window.location.pathname).toBe('/app/crops');
  });

  it('keeps the selection when redirecting a bookmarked /app/cultures?cultureId= link', async () => {
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/cultures?cultureId=1&tab=details');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await screen.findByRole('heading', { level: 1, name: 'Meine Kulturen' });
    expect(window.location.pathname).toBe('/app/crops');
    expect(window.location.search).toContain('cultureId=1');
    expect(window.location.search).toContain('tab=details');
  });

  it('does not duplicate the project settings page title inside the page content', async () => {
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/project-settings');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await screen.findByRole('heading', { level: 1, name: 'Projekteinstellungen' });
    expect(screen.getAllByRole('heading', { name: 'Projekteinstellungen' })).toHaveLength(1);
  });

  it('keeps the project settings title in the mobile topbar without duplicating it in content', async () => {
    mockMobileTopbarViewport();
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/project-settings');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await screen.findByRole('heading', { level: 1, name: 'Projekteinstellungen' });
    expect(screen.getAllByRole('heading', { name: 'Projekteinstellungen' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Menü öffnen' })).toBeInTheDocument();
  });

  // Regression coverage for a routing bug: a user with zero projects who
  // opened a project-independent page (e.g. account settings) from the
  // global menu was bounced straight back to "Erstes Projekt starten" —
  // caused by a useEffect-based redirect that fired on every pathname
  // change and only special-cased `/app/project-selection`. The redirect is
  // now a render-time guard driven by the central
  // PROJECT_INDEPENDENT_APP_ROUTES list in mainNavigation.ts.
  describe('project-selection redirect guard (no-project onboarding)', () => {
    function zeroProjectUser(): AuthUser {
      return {
        id: 1,
        email: 'demo@example.com',
        display_name: 'Demo',
        display_label: 'Demo',
        is_active: true,
        default_project_id: null,
        last_project_id: null,
        resolved_project_id: null,
        needs_project_selection: false,
        memberships: [],
        account_pending_deletion: false,
        scheduled_deletion_at: null,
        pending_consents: [],
      };
    }

    it('1) opens account settings from the menu and stays there instead of bouncing back to onboarding', async () => {
      authState.user = zeroProjectUser();
      window.history.pushState({}, '', '/app/project-selection');

      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
      expect(await screen.findByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();

      fireEvent.click(await screen.findByLabelText('Mehr'));
      fireEvent.click(await screen.findByText('Kontoeinstellungen'));

      // AccountSettingsPage is a larger lazy chunk (profile/social/data-export
      // cards); give it enough room when this file runs under the full suite.
      expect(await screen.findByRole('heading', { name: 'Kontoeinstellungen' }, { timeout: 15000 })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/account-settings');

      // It must not bounce back after the initial navigation settles.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(window.location.pathname).toBe('/app/account-settings');
      expect(screen.getByRole('heading', { name: 'Kontoeinstellungen' })).toBeInTheDocument();
    });

    it('2) keeps rendering the other project-independent route (project-selection) without looping', async () => {
      authState.user = zeroProjectUser();
      window.history.pushState({}, '', '/app/project-selection');

      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      expect(await screen.findByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(window.location.pathname).toBe('/app/project-selection');
      expect(screen.getByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();
    });

    it('3) still redirects project-scoped routes to project-selection for users without a project', async () => {
      authState.user = zeroProjectUser();
      window.history.pushState({}, '', '/app/fields-beds');

      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      expect(await screen.findByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/project-selection');
    });

    it('4) renders a project-independent route correctly on a direct/cold URL load', async () => {
      authState.user = zeroProjectUser();
      window.history.pushState({}, '', '/app/account-settings');

      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      expect(await screen.findByRole('heading', { name: 'Kontoeinstellungen' }, { timeout: 5000 })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/account-settings');
    });

    it('5) leaves routing for users with an active project unaffected', async () => {
      authState.user = {
        id: 1,
        email: 'demo@example.com',
        display_name: 'Demo',
        display_label: 'Demo',
        is_active: true,
        default_project_id: 1,
        last_project_id: 1,
        resolved_project_id: 1,
        needs_project_selection: false,
        memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
        account_pending_deletion: false,
        scheduled_deletion_at: null,
        pending_consents: [],
      };
      authState.activeProjectId = 1;
      window.history.pushState({}, '', '/app/account-settings');

      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      expect(await screen.findByRole('heading', { name: 'Kontoeinstellungen' }, { timeout: 5000 })).toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/account-settings');
    });
  });

  it('returns guest demo sessions to the public landing page when leaving the demo', async () => {
    authState.user = createGuestDemoUser();
    authState.activeProjectId = 9;
    window.history.pushState({}, '', '/app/fields-beds');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByLabelText('Mehr'));
    expect(await screen.findByText('Demo verlassen')).toBeInTheDocument();
    expect(screen.queryByText(/Abmelden/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Demo verlassen'));

    await waitFor(() => {
      expect(authState.endGuestDemo).toHaveBeenCalledTimes(1);
      expect(authState.logout).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe('/');
    });
    expect(await screen.findByRole('button', { name: 'Demo ohne Registrierung ansehen' })).toBeInTheDocument();
    // "Anmelden" appears both in the sticky topbar and in the hero actions.
    expect(screen.getAllByRole('link', { name: 'Anmelden' })).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Registrieren' })).toBeInTheDocument();
  });

  it('does not show "Demo verlassen" for authenticated users on their personal demo project', async () => {
    authState.user = createAuthenticatedUser([
      { project_id: 9, project_name: 'Solawi Sonnenacker', role: 'admin', is_demo_project: true },
      { project_id: 1, project_name: 'Alpha', role: 'admin', is_demo_project: false },
    ], 9);
    authState.activeProjectId = 9;
    window.history.pushState({}, '', '/app/fields-beds');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByLabelText('Mehr'));
    expect(await screen.findByText(/Abmelden/)).toBeInTheDocument();
    expect(screen.queryByText('Demo verlassen')).not.toBeInTheDocument();
  });

  it('only signs out authenticated users through the explicit logout action', async () => {
    authState.user = createAuthenticatedUser();
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/dashboard');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByLabelText('Mehr'));
    expect(screen.queryByText('Demo verlassen')).not.toBeInTheDocument();
    fireEvent.click(await screen.findByText(/Abmelden/));

    await waitFor(() => {
      expect(authState.logout).toHaveBeenCalledTimes(1);
      expect(authState.endGuestDemo).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe('/login');
    });
  });



  it('shows project actions in project switcher menu', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    expect(await screen.findByText('Projekteinstellungen')).toBeInTheDocument();
    expect(screen.queryByText('Mitglieder verwalten')).not.toBeInTheDocument();
    expect(await screen.findByText('Neues Projekt')).toBeInTheDocument();
    expect(screen.getByText('Demo-Projekt laden')).toBeInTheDocument();
    expect(screen.queryByText('Einführung erneut starten')).not.toBeInTheDocument();
    expect(screen.queryByText(/Papierkorb/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Neues Projekt'));
    expect(await screen.findByRole('heading', { name: 'Projekt anlegen' })).toBeInTheDocument();
  });

  it('stays on the current page when switching the active project from the project switcher menu', async () => {
    const locationStub = stubWindowLocation();
    authState.user = createAuthenticatedUser([
      { project_id: 1, project_name: 'Alpha', role: 'admin' },
      { project_id: 2, project_name: 'Beta', role: 'admin' },
    ], 1);
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Beta'));

    await waitFor(() => {
      expect(authState.switchActiveProject).toHaveBeenCalledWith(2);
      expect(locationStub.reload).toHaveBeenCalledTimes(1);
    });
    expect(locationStub.replace).not.toHaveBeenCalled();
    expect(locationStub.setHref).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/app/anbauplaene');
  });

  it('opens the project trash from the project switcher when deleted projects exist', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    projectApiMocks.listDeleted.mockResolvedValue({
      data: [{
        id: 7,
        name: 'Gelöscht',
        slug: 'geloescht',
        description: '',
        is_active: false,
        deleted_at: '2026-01-01T00:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }],
    });
    window.history.pushState({}, '', '/app/dashboard');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Papierkorb (1)'));

    expect(await screen.findByRole('heading', { name: 'Papierkorb' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/project-selection');
    expect(window.location.search).toBe('?trash=1');
  });

  it('loads the demo project directly from the project switcher menu', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/dashboard');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Demo-Projekt laden'));

    await waitFor(() => {
      expect(projectApiMocks.createDemo).toHaveBeenCalledTimes(1);
      expect(authState.switchActiveProject).toHaveBeenCalledWith(9);
    });
  });

  it('opens project settings from the project switcher menu', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Projekteinstellungen'));

    expect(window.location.pathname).toBe('/app/project-settings');
  });

  it('opens the create-project dialog from the project switcher for users without projects', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = null;
    window.history.pushState({}, '', '/app/fields-beds');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Neues Projekt'));
    expect(await screen.findByRole('heading', { name: 'Projekt anlegen' })).toBeInTheDocument();
  });

  it('creates a project from the dialog with only a project name', async () => {
    const locationStub = stubWindowLocation();
    const user = userEvent.setup();
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/dashboard');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Neues Projekt'));

    const projectNameInput = await screen.findByRole('textbox', { name: 'Projektname' });
    await waitFor(() => expect(projectNameInput).toHaveFocus());
    expect(screen.queryByRole('textbox', { name: 'Beschreibung' })).not.toBeInTheDocument();

    await user.type(projectNameInput, 'Beta{Enter}');

    await waitFor(() => {
      expect(projectApiMocks.create).toHaveBeenCalledWith({
        name: 'Beta',
        description: '',
      });
      expect(authState.switchActiveProject).toHaveBeenCalledWith(2);
      expect(locationStub.reload).toHaveBeenCalledTimes(1);
    });
    expect(locationStub.replace).not.toHaveBeenCalled();
    expect(locationStub.setHref).not.toHaveBeenCalled();
  });

  it.each([
    ['desktop', mockDesktopViewport],
    ['mobile', mockMobileTopbarViewport],
  ] as const)('replaces project selection with the new project overview when creating the first empty project (%s)', async (_viewport, setViewport) => {
    setViewport();
    const locationStub = stubWindowLocation();
    const user = userEvent.setup();
    let pathnameDuringSwitch: string | null = null;
    authState.user = createAuthenticatedUser([], null);
    authState.activeProjectId = null;
    authState.switchActiveProject.mockImplementationOnce(async () => {
      pathnameDuringSwitch = window.location.pathname;
    });
    window.history.pushState({}, '', '/app/project-selection');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Leeres Projekt anlegen' }));
    const projectNameInput = await screen.findByRole('textbox', { name: 'Projektname' });
    await user.type(projectNameInput, 'Erster Hof{Enter}');

    await waitFor(() => {
      expect(projectApiMocks.create).toHaveBeenCalledWith({
        name: 'Erster Hof',
        description: '',
      });
      expect(authState.switchActiveProject).toHaveBeenCalledWith(2);
      expect(locationStub.replace).toHaveBeenCalledWith('/app/dashboard');
    });
    expect(pathnameDuringSwitch).toBe('/app/project-selection');
    expect(locationStub.reload).not.toHaveBeenCalled();
    expect(locationStub.setHref).not.toHaveBeenCalled();
  });

  it('opens the new project overview when creating another project from the project selection page', async () => {
    const locationStub = stubWindowLocation();
    const user = userEvent.setup();
    let pathnameDuringSwitch: string | null = null;
    authState.user = createAuthenticatedUser([{ project_id: 1, project_name: 'Alpha', role: 'admin' }], 1);
    authState.activeProjectId = 1;
    authState.switchActiveProject.mockImplementationOnce(async () => {
      pathnameDuringSwitch = window.location.pathname;
    });
    window.history.pushState({}, '', '/app/project-selection');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Projekt wechseln' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Neues Projekt' }));
    const projectNameInput = await screen.findByRole('textbox', { name: 'Projektname' });
    await user.type(projectNameInput, 'Beta{Enter}');

    await waitFor(() => {
      expect(authState.switchActiveProject).toHaveBeenCalledWith(2);
      expect(locationStub.replace).toHaveBeenCalledWith('/app/dashboard');
    });
    expect(pathnameDuringSwitch).toBe('/app/project-selection');
    expect(locationStub.reload).not.toHaveBeenCalled();
    expect(locationStub.setHref).not.toHaveBeenCalled();
  });

  it('replaces the current project page with the new project overview when creating a project from the project menu', async () => {
    const locationStub = stubWindowLocation();
    const user = userEvent.setup();
    let pathnameDuringSwitch: string | null = null;
    authState.user = createAuthenticatedUser([{ project_id: 1, project_name: 'Alpha', role: 'admin' }], 1);
    authState.activeProjectId = 1;
    authState.switchActiveProject.mockImplementationOnce(async () => {
      pathnameDuringSwitch = window.location.pathname;
    });
    window.history.pushState({}, '', '/app/anbauplaene');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Aktives Projekt wechseln' }));
    fireEvent.click(await screen.findByText('Neues Projekt'));
    const projectNameInput = await screen.findByRole('textbox', { name: 'Projektname' });
    await user.type(projectNameInput, 'Beta{Enter}');

    await waitFor(() => {
      expect(authState.switchActiveProject).toHaveBeenCalledWith(2);
      expect(locationStub.replace).toHaveBeenCalledWith('/app/dashboard');
    });
    expect(pathnameDuringSwitch).toBe('/app/anbauplaene');
    expect(locationStub.reload).not.toHaveBeenCalled();
    expect(locationStub.setHref).not.toHaveBeenCalled();
  });

  it('closes the create dialog if switching to the newly created project fails', async () => {
    const locationStub = stubWindowLocation();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    authState.user = createAuthenticatedUser([], null);
    authState.activeProjectId = null;
    authState.switchActiveProject.mockRejectedValueOnce(new Error('switch failed'));
    window.history.pushState({}, '', '/app/project-selection');

    try {
      render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      fireEvent.click(await screen.findByRole('button', { name: 'Leeres Projekt anlegen' }));
      const projectNameInput = await screen.findByRole('textbox', { name: 'Projektname' });
      await user.type(projectNameInput, 'Beta{Enter}');

      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: 'Projekt anlegen' })).not.toBeInTheDocument();
      });
      expect(locationStub.replace).not.toHaveBeenCalled();
      expect(locationStub.reload).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it.each([
    ['en', 'en-US', { unit_system: 'us_customary' }],
    ['en', 'en-GB', {}],
    // The variant can stay behind when the language changes; only English reads it.
    ['de', 'en-US', {}],
  ] as const)('creates a project in the units of the interface (%s, %s)', async (language, variant, units) => {
    const user = userEvent.setup();
    authState.user = createAuthenticatedUser([{ project_id: 1, project_name: 'Alpha', role: 'admin' }], 1);
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/dashboard');
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    await screen.findByRole('button', { name: 'Aktives Projekt wechseln' });
    await act(async () => { await i18n.changeLanguage(language); setEnglishVariant(variant); });
    try {
      fireEvent.click(screen.getByRole('button', { name: i18n.t('navigation:projectSwitcher.ariaLabel') }));
      fireEvent.click(await screen.findByText(i18n.t('navigation:projectSwitcher.newProjectAction')));
      await user.type(await screen.findByRole('textbox', { name: i18n.t('navigation:projectSwitcher.createNameLabel') }), 'Beta{Enter}');
      await waitFor(() => expect(projectApiMocks.create).toHaveBeenCalledWith({ name: 'Beta', description: '', ...units }));
    } finally {
      await act(async () => { resetEnglishVariant(); await i18n.changeLanguage('de'); });
    }
  });

  it('automatically opens onboarding for users without projects', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = null;
    window.history.pushState({}, '', '/app/crops');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/project-selection');
    expect(screen.queryByText('Fehler beim Laden der Kulturen')).not.toBeInTheDocument();
  });

  it('opens onboarding instead of supplier creation from query intent for users without projects', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: null,
      last_project_id: null,
      resolved_project_id: null,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = null;
    window.history.pushState({}, '', '/app/suppliers?create=1');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByRole('heading', { name: 'Erstes Projekt starten' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Lieferant anlegen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
  });

  it('navigates from split/detail pages through the sidebar without URL and content diverging', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;

    for (const { initialPath, previousHeading } of [
      { initialPath: '/app/crops', previousHeading: 'Kulturbibliothek' },
      { initialPath: '/app/planting-plans', previousHeading: 'Anbaupläne' },
    ]) {
      if (initialPath === '/app/crops') {
        localStorage.setItem('selectedCropId', '1');
      }
      window.history.pushState({}, '', initialPath);
      const { unmount } = render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

      await screen.findByText('Anbauflächen');
      const fieldsBedsLink = screen
        .getAllByRole('link', { name: 'Anbauflächen' })
        .find((link) => link.getAttribute('href') === '/app/fields-beds');
      expect(fieldsBedsLink).toBeDefined();
      if (!fieldsBedsLink) {
        throw new Error('Fields and beds sidebar link was not found');
      }
      fireEvent.click(fieldsBedsLink);

      await waitFor(() => {
        expect(window.location.pathname).toBe('/app/fields-beds');
      }, { timeout: 3000 });
      expect(await screen.findByRole('heading', { name: 'Anbauflächen' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: previousHeading })).not.toBeInTheDocument();

      unmount();
      localStorage.clear();
    }
  });


  it('resolves basename only when current path matches configured base', () => {
    expect(resolveRouterBasename('/openfarmplanner', '/openfarmplanner/invite/abc')).toBe('/openfarmplanner');
    expect(resolveRouterBasename('/openfarmplanner', '/invite/abc')).toBe('');
  });

  it('redirects unauthenticated users from /app to login', async () => {
    window.history.pushState({}, '', '/app');
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);
    expect(await screen.findByRole('heading', { name: 'Anmelden' })).toBeInTheDocument();
  });

  it('redirects authenticated users from unknown /app/* routes to dashboard (BUG-M01 regression guard)', async () => {
    authState.user = {
      id: 1,
      email: 'demo@example.com',
      display_name: 'Demo',
      display_label: 'Demo',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [{ project_id: 1, project_name: 'Alpha', role: 'admin' }],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
      pending_consents: [],
    };
    authState.activeProjectId = 1;
    window.history.pushState({}, '', '/app/this-does-not-exist');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await screen.findByText('Anbauflächen');
    // The redirect is part of the routed page, which RootLayout only mounts
    // once the project's season load has settled.
    await waitFor(() => expect(window.location.pathname).toBe('/app/dashboard'));
  });

  it('redirects unknown top-level routes to home', async () => {
    window.history.pushState({}, '', '/this-page-does-not-exist');

    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    expect(await screen.findByText('OpenFarmPlanner')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });
});
