import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GlobalRuntimeErrorHandler from '../components/runtime/GlobalRuntimeErrorHandler';
import { reportRuntimeIncident } from '../runtime/runtimeIncidents';

const owned = new URL('/assets/app-abc123.js', window.location.origin).href;
function errorAt(site: string) {
  const error = new Error('private exception');
  error.stack = `Error: private exception\n    at render (${site}:12:5)`;
  return error;
}

function rejection(reason: unknown) {
  return Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason });
}

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  window.dispatchEvent(new Event('pageshow'));
});

describe('global runtime incidents', () => {
  it.each(['application_error', 'application_rejection'])('offers recovery after an owned %s with only finite metadata', async category => {
    const post = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('report failed'));
    render(<GlobalRuntimeErrorHandler>Original</GlobalRuntimeErrorHandler>);
    const error = errorAt(owned);
    act(() => window.dispatchEvent(category === 'application_error'
      ? new ErrorEvent('error', { filename: owned, error }) : rejection(error)));
    expect(await screen.findByRole('button', { name: 'Seite neu laden' })).toBeVisible();
    // React/router can observe the same exception through another boundary.
    reportRuntimeIncident(error, 'route_render');
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category, operation: 'app_runtime', field: 'unknown', code: 'unknown', status: 0, locale: 'de',
    });
    // `no-referrer` makes Firefox and WebKit send `Origin: null`, which the session CSRF check rejects.
    const init = post.mock.calls[0][1];
    expect(init).toMatchObject({ mode: 'same-origin', credentials: 'same-origin', referrerPolicy: 'strict-origin' });
    expect(Object.keys(init?.headers ?? {})).not.toContain('X-Project-Id');
  });

  it('discards an unregistered route area and deduplicates the error across handlers', () => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const error = errorAt(owned);
    reportRuntimeIncident(error, 'route_render', undefined, '/private/123?secret');
    reportRuntimeIncident(error, 'route_render', undefined, 'calendar');
    reportRuntimeIncident(error, 'application_error', owned);
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({
      category: 'route_render', operation: 'app_runtime', field: 'unknown', code: 'unknown',
      status: 0, locale: 'de', area: 'unknown', client_release: import.meta.env.CLIENT_RELEASE,
      error_class: 'Error',
    });
  });

  it.each([
    [new DOMException('private text', 'NotFoundError'), 'NotFoundError'],
    [new TypeError('private text'), 'TypeError'],
    [new Error('private text'), 'Error'],
    [Object.assign(new Error('private text'), { name: 'private name' }), 'other'],
    ['private text', 'other'],
  ])('reports only an allowlisted error class with a route failure', (error, errorClass) => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    reportRuntimeIncident(error, 'route_render', undefined, 'areas');
    const body = String(post.mock.calls[0][1]?.body);
    expect(JSON.parse(body)).toMatchObject({ error_class: errorClass });
    expect(body).not.toContain('private');
  });

  it('ignores external origins, extensions, HTTP failures, offline and canceled requests', () => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    render(<GlobalRuntimeErrorHandler>Original</GlobalRuntimeErrorHandler>);
    const errors = [errorAt('https://cdn.example.test/script.js'), errorAt(new URL('/assets/react-abc.js', window.location.origin).href), errorAt('chrome-extension://abc/script.js'),
      { isAxiosError: true, response: { status: 500 } }, new DOMException('private', 'AbortError'),
      Object.assign(errorAt(owned), { message: 'Failed to fetch' })];
    for (const error of errors) act(() => window.dispatchEvent(rejection(error)));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => window.dispatchEvent(rejection(errorAt(owned))));
    expect(screen.getByText('Original')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('discards unload failures when a cached document comes back', () => {
    vi.useFakeTimers();
    try {
      const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
      render(<GlobalRuntimeErrorHandler>Original</GlobalRuntimeErrorHandler>);
      window.dispatchEvent(new Event('beforeunload'));
      act(() => window.dispatchEvent(rejection(errorAt(owned))));
      window.dispatchEvent(new Event('pagehide'));
      act(() => window.dispatchEvent(rejection(errorAt(owned))));
      window.dispatchEvent(new Event('pageshow'));
      act(() => vi.advanceTimersByTime(11_000));
      expect(post).not.toHaveBeenCalled();
      expect(screen.getByText('Original')).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('defers a global failure on an unloading document', () => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    render(<GlobalRuntimeErrorHandler>Original</GlobalRuntimeErrorHandler>);
    window.dispatchEvent(new Event('beforeunload'));
    act(() => window.dispatchEvent(rejection(errorAt(owned))));
    expect(screen.getByText('Original')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });
});
