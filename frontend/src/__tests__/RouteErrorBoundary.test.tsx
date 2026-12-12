import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RouteErrorBoundary from '../components/runtime/RouteErrorBoundary';
import { watchPageUnload } from '../runtime/chunkLoadErrors';

const reloadPage = vi.hoisted(() => vi.fn());

vi.mock('../runtime/chunkLoadErrors', async () => {
  const actual = await vi.importActual<typeof import('../runtime/chunkLoadErrors')>(
    '../runtime/chunkLoadErrors',
  );
  return { ...actual, reloadPage };
});

function renderBoundary(error: unknown, path = '/app/crop-library') {
  const loader = () => { throw error; };
  const router = createMemoryRouter(
    [{
      path: '/',
      errorElement: <RouteErrorBoundary />,
      children: [
        { path: 'app/crop-library', handle: { incidentArea: 'library' }, loader },
        { path: 'app/planting-plans/:id', handle: { incidentArea: 'planting_plans' }, loader },
        { path: '*', loader },
      ],
    }],
    { initialEntries: [path] },
  );

  return render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}

describe('RouteErrorBoundary', () => {
  beforeEach(() => {
    sessionStorage.clear();
    reloadPage.mockClear();
  });

  const capture = () => vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  afterEach(() => vi.restoreAllMocks());

  it('reloads once when a lazy route chunk fails to load', async () => {
    const post = capture();
    renderBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

    await vi.waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Seite neu laden' })).not.toBeInTheDocument();
  });

  it('does not reload a page the user is leaving', async () => {
    const stopWatching = watchPageUnload();
    try {
      window.dispatchEvent(new Event('beforeunload'));
      renderBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(reloadPage).not.toHaveBeenCalled();
    } finally {
      window.dispatchEvent(new Event('pageshow'));
      stopWatching();
    }
  });

  it('offers a manual reload once the automatic retry is used up, without an interim blank state', async () => {
    const post = capture();
    sessionStorage.setItem('openFarmPlanner.routeLoadRetry./app/crop-library', String(Date.now()));

    renderBoundary(new TypeError('Failed to fetch dynamically imported module: /src/crop-library/pages/PublicCropLibraryPage.tsx'));

    // The boundary seeds `isReloading` from a read-only peek, so the very first
    // committed render already shows the fallback instead of a blank screen.
    expect(await screen.findByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(screen.getByText('Die Anwendung konnte nicht automatisch aktualisiert werden. Bitte lade die Seite neu.')).toBeInTheDocument();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const report = JSON.parse(String(post.mock.calls[0][1]?.body));
    expect(report.category).toBe('chunk_recovery');
    expect(report).not.toHaveProperty('area');
    expect(report).not.toHaveProperty('client_release');
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it('embeds the checked-out release or falls back to unknown in a frontend-only build', () => {
    const versionFile = path.resolve(__dirname, '../../../backend/config/version.py');
    if (existsSync(versionFile)) {
      expect(import.meta.env.CLIENT_RELEASE).toMatch(/^\d+\.\d+\.\d+$/);
      expect(readFileSync(versionFile, 'utf8')).toContain(`VERSION = "${import.meta.env.CLIENT_RELEASE}"`);
    } else {
      expect(import.meta.env.CLIENT_RELEASE).toBe('unknown');
    }
  });

  it.each([
    ['/app/crop-library', 'library'],
    ['/app/planting-plans/private-id?key=private-value#private-anchor', 'planting_plans'],
    ['/app/not-registered/private-id', 'unknown'],
  ])('shows recovery and sends only bounded diagnostics for %s', async (path, area) => {
    const post = capture();
    renderBoundary(new Error('private exception'), path);

    expect(await screen.findByText('Die Seite konnte nicht automatisch wiederhergestellt werden. Bitte lade die Seite neu.')).toBeInTheDocument();
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category: 'route_render', operation: 'app_runtime', field: 'unknown', code: 'unknown',
      status: 0, locale: 'de', area, client_release: import.meta.env.CLIENT_RELEASE,
    });
    expect(reloadPage).not.toHaveBeenCalled();
  });
});
