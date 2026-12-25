import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  Link,
  Outlet,
  RouterProvider,
  createMemoryRouter,
  useOutletContext,
} from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RouteErrorBoundary from '../components/runtime/RouteErrorBoundary';
import { switchLanguage } from '../i18n/config';
import { setCurrentRoute } from '../i18n/routeLanguage';
import { watchPageUnload } from '../runtime/chunkLoadErrors';

const reloadPage = vi.hoisted(() => vi.fn());

vi.mock('../runtime/chunkLoadErrors', async () => {
  const actual = await vi.importActual<typeof import('../runtime/chunkLoadErrors')>(
    '../runtime/chunkLoadErrors',
  );
  return { ...actual, reloadPage };
});

interface TestShellContext {
  activeProjectName: string;
}

function renderOuterBoundary(
  error: unknown,
  initialPath = '/app/crop-library',
  basename?: string,
) {
  const loader = () => { throw error; };
  const router = createMemoryRouter(
    [{
      path: '/',
      errorElement: <RouteErrorBoundary />,
      children: [
        { path: 'ueber', handle: { incidentArea: 'public' }, loader },
        { path: 'en/about', handle: { incidentArea: 'public' }, loader },
        { path: 'demo', handle: { incidentArea: 'public' }, loader },
        { path: 'login', handle: { incidentArea: 'auth' }, loader },
        { path: 'app', handle: { incidentArea: 'dashboard' }, loader },
        { path: 'app/dashboard', handle: { incidentArea: 'dashboard' }, loader },
        { path: 'app/crop-library', handle: { incidentArea: 'library' }, loader },
        { path: 'app/planting-plans/:id', handle: { incidentArea: 'planting_plans' }, loader },
        { path: '*', loader },
      ],
    }],
    { initialEntries: [initialPath], basename },
  );

  return render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}

function FakeAppShell() {
  return (
    <div>
      <header>App Topbar</header>
      <nav aria-label="Hauptnavigation">
        <Link to="/app/dashboard">Übersicht</Link>
        <Link to="/app/crops">Kulturen</Link>
      </nav>
      <main>
        <Outlet context={{ activeProjectName: 'Hof Nord' } satisfies TestShellContext} />
      </main>
    </div>
  );
}

function ContextForwardingOutlet() {
  const ctx = useOutletContext<TestShellContext>();
  return <Outlet context={ctx} />;
}

function HealthyDashboardPage() {
  const ctx = useOutletContext<TestShellContext>();
  return <div>Dashboard für {ctx.activeProjectName}</div>;
}

function ThrowingPage({ error }: { error: unknown }): null {
  throw error;
}

function renderNestedContentBoundary(
  error: unknown,
  initialPath = '/app/crop-library?view=contributions&contributionId=22',
  options?: { secondRouteError?: unknown },
) {
  const router = createMemoryRouter(
    [{
      path: '/',
      errorElement: <RouteErrorBoundary />,
      children: [{
        path: 'app',
        element: <FakeAppShell />,
        children: [{
          element: <ContextForwardingOutlet />,
          errorElement: <RouteErrorBoundary surface="content" />,
          children: [
            { path: 'dashboard', handle: { incidentArea: 'dashboard' }, element: <HealthyDashboardPage /> },
            {
              path: 'crop-library',
              handle: { incidentArea: 'library' },
              element: <ThrowingPage error={error} />,
            },
            {
              path: 'crops',
              handle: { incidentArea: 'crops' },
              element: options?.secondRouteError
                ? <ThrowingPage error={options.secondRouteError} />
                : <div>Kulturen</div>,
            },
            {
              path: 'planting-plans/:id',
              handle: { incidentArea: 'planting_plans' },
              loader: () => { throw error; },
            },
            { path: '*', loader: () => { throw error; } },
          ],
        }],
      }],
    }],
    { initialEntries: [initialPath] },
  );

  return render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}

describe('RouteErrorBoundary', () => {
  beforeEach(async () => {
    sessionStorage.clear();
    reloadPage.mockClear();
    setCurrentRoute(null);
    await switchLanguage('de');
  });

  const capture = () => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    setCurrentRoute(null);
    await switchLanguage('de');
  });

  it('reloads once when a lazy route chunk fails to load (outer boundary)', async () => {
    const post = capture();
    renderOuterBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Seite neu laden' })).not.toBeInTheDocument();
  });

  it('reloads once when a lazy route chunk fails to load (content boundary)', async () => {
    const post = capture();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderNestedContentBoundary(
      new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'),
    );

    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByText('App Topbar')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Seite neu laden' })).not.toBeInTheDocument();
  });

  it('does not reload a page the user is leaving', async () => {
    const stopWatching = watchPageUnload();
    try {
      window.dispatchEvent(new Event('beforeunload'));
      renderOuterBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(reloadPage).not.toHaveBeenCalled();
    } finally {
      window.dispatchEvent(new Event('pageshow'));
      stopWatching();
    }
  });

  it('offers a manual reload once the automatic retry is used up, without an interim blank state (outer boundary)', async () => {
    const post = capture();
    sessionStorage.setItem('openFarmPlanner.routeLoadRetry./app/crop-library', String(Date.now()));

    renderOuterBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

    // The boundary seeds `isReloading` from a read-only peek, so the very first
    // committed render already shows the fallback instead of a blank screen.
    expect(await screen.findByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(screen.getByText('Die Anwendung konnte nicht automatisch aktualisiert werden. Bitte lade die Seite neu.')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const report = JSON.parse(String(post.mock.calls[0][1]?.body));
    expect(report.category).toBe('chunk_recovery');
    expect(report).not.toHaveProperty('area');
    expect(report).not.toHaveProperty('client_release');
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('keeps the app shell visible for an exhausted chunk error in the content boundary', async () => {
    const post = capture();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deepLink = '/app/crop-library?view=contributions&contributionId=22';
    sessionStorage.setItem(`openFarmPlanner.routeLoadRetry.${deepLink}`, String(Date.now()));

    renderNestedContentBoundary(
      new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'),
      deepLink,
    );

    expect(await screen.findByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(screen.getByText('Die Anwendung konnte nicht automatisch aktualisiert werden. Bitte lade die Seite neu.')).toBeInTheDocument();
    expect(screen.getByText('App Topbar')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Übersicht' })).toBeInTheDocument();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body)).category).toBe('chunk_recovery');
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('embeds the checked-out release or falls back to unknown in a frontend-only build', () => {
    const repoRoot = __dirname.replace(/\/frontend(?:\/\.stryker-tmp\/sandbox-[^/]+)?\/src\/__tests__$/, '');
    const versionFile = path.resolve(repoRoot, 'backend/config/version.py');
    if (existsSync(versionFile)) {
      expect(import.meta.env.CLIENT_RELEASE).toMatch(/^\d+\.\d+\.\d+$/);
      expect(readFileSync(versionFile, 'utf8')).toContain(`VERSION = "${import.meta.env.CLIENT_RELEASE}"`);
    } else {
      expect(import.meta.env.CLIENT_RELEASE).toBe('unknown');
    }
  });

  it('keeps the app shell usable on a deep-link render crash and recovers via menu navigation without reload', async () => {
    const post = capture();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderNestedContentBoundary(
      new Error('private contribution crash'),
      '/app/crop-library?view=contributions&contributionId=22',
    );

    expect(
      await screen.findByText(
        'Dieser Bereich konnte nicht angezeigt werden. Bitte lade die Seite neu oder wähle im Menü einen anderen Bereich.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('App Topbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Zur Übersicht' })).not.toBeInTheDocument();

    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category: 'route_render', operation: 'app_runtime', field: 'unknown', code: 'unknown',
      status: 0, locale: 'de', area: 'library', client_release: import.meta.env.CLIENT_RELEASE,
      error_class: 'Error',
    });

    fireEvent.click(screen.getByRole('link', { name: 'Übersicht' }));

    expect(await screen.findByText('Dashboard für Hof Nord')).toBeInTheDocument();
    expect(
      screen.queryByText(
        'Dieser Bereich konnte nicht angezeigt werden. Bitte lade die Seite neu oder wähle im Menü einen anderen Bereich.',
      ),
    ).not.toBeInTheDocument();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('reports a second failing route when navigating from one crashed section to another', async () => {
    const post = capture();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderNestedContentBoundary(
      new Error('first crash'),
      '/app/crop-library',
      { secondRouteError: new Error('second crash') },
    );

    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body)).area).toBe('library');

    fireEvent.click(screen.getByRole('link', { name: 'Kulturen' }));

    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(post.mock.calls[1][1]?.body)).area).toBe('crops');
  });

  it.each([
    ['/app/crop-library', 'library'],
    ['/app/planting-plans/private-id?key=private-value#private-anchor', 'planting_plans'],
    ['/app/not-registered/private-id', 'unknown'],
  ])('shows outer recovery with dashboard escape and bounded diagnostics for %s', async (targetPath, area) => {
    const post = capture();
    renderOuterBoundary(new Error('private exception'), targetPath);

    expect(await screen.findByText('Die Seite konnte nicht angezeigt werden.')).toBeInTheDocument();
    expect(screen.queryByText(/wiederhergestellt/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zur Übersicht' })).toHaveAttribute('href', '/app/dashboard');
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category: 'route_render', operation: 'app_runtime', field: 'unknown', code: 'unknown',
      status: 0, locale: 'de', area, client_release: import.meta.env.CLIENT_RELEASE,
      error_class: 'Error',
    });
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it.each([
    ['/app/planting-plans/private-id?key=private-value#private-anchor', 'planting_plans'],
    ['/app/not-registered/private-id', 'unknown'],
  ])('sends only bounded diagnostics from the content boundary for %s', async (targetPath, area) => {
    const post = capture();
    renderNestedContentBoundary(new Error('private exception'), targetPath);

    expect(
      await screen.findByText(
        'Dieser Bereich konnte nicht angezeigt werden. Bitte lade die Seite neu oder wähle im Menü einen anderen Bereich.',
      ),
    ).toBeInTheDocument();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category: 'route_render', operation: 'app_runtime', field: 'unknown', code: 'unknown',
      status: 0, locale: 'de', area, client_release: import.meta.env.CLIENT_RELEASE,
      error_class: 'Error',
    });
  });

  it.each(['/app/dashboard', '/app/dashboard/', '/app'])(
    'hides the dashboard escape link when the outer fallback fires on %s',
    async (dashboardPath) => {
      capture();
      renderOuterBoundary(new Error('dashboard layout crash'), dashboardPath);

      expect(await screen.findByText('Die Seite konnte nicht angezeigt werden.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Zur Übersicht' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Zur Startseite' })).not.toBeInTheDocument();
    },
  );

  it.each(['/ueber', '/login', '/demo'])(
    'offers the localized German home link when the outer fallback fires on %s',
    async (publicPath) => {
      capture();
      renderOuterBoundary(new Error('public crash'), publicPath);

      expect(await screen.findByText('Die Seite konnte nicht angezeigt werden.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
      expect(screen.queryByRole('link', { name: 'Zur Übersicht' })).not.toBeInTheDocument();
    },
  );

  it('links to the English public home page when an English public page fails', async () => {
    capture();
    renderOuterBoundary(new Error('english public crash'), '/en/about');

    expect(await screen.findByText('The page could not be displayed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/en');
  });

  it('links to the current UI language home page on auth routes outside /app', async () => {
    capture();
    await switchLanguage('en');
    renderOuterBoundary(new Error('login crash'), '/login');

    expect(await screen.findByText('The page could not be displayed.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/en');
  });

  it('respects a configured router basename on the secondary escape link', async () => {
    capture();
    renderOuterBoundary(new Error('app crash'), '/OpenFarmPlanner/app/crop-library', '/OpenFarmPlanner');

    expect(await screen.findByRole('link', { name: 'Zur Übersicht' })).toHaveAttribute(
      'href',
      '/OpenFarmPlanner/app/dashboard',
    );
  });
});
