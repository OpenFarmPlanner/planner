import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Button, ThemeProvider } from '@mui/material';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '../auth/authApi';
import { AppTooltip } from '../components/AppTooltip';
import { HighlightedText } from '../components/HighlightedText';
import DemoPage from '../pages/public/DemoPage';
import HomePage from '../pages/public/HomePage';
import { SearchHighlightedText } from '../search/SearchHighlightedText';
import theme from '../theme';
import { translatePage } from '../test-utils/translatePage';

const { startGuestDemo } = vi.hoisted(() => ({ startGuestDemo: vi.fn() }));

vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ startGuestDemo }) }));

describe('shared components on a page translated by the browser (#2921)', () => {
  it.each([
    ['SearchHighlightedText', (text: string) => <SearchHighlightedText text={text} />],
    ['HighlightedText', (text: string) => <HighlightedText text={text} query="" />],
  ])('lets %s be swapped for an editor', (_name, renderText) => {
    const view = render(<div>{renderText('Pflanzung')}<i /></div>);
    translatePage();

    view.rerender(<div><input aria-label="editor" /><i /></div>);

    expect(screen.getByRole('textbox', { name: 'editor' })).toBeInTheDocument();
    expect(screen.queryByText('Pflanzung')).not.toBeInTheDocument();
  });

  it('closes a tooltip whose reason goes away', () => {
    const tooltip = (title: string) => (
      <AppTooltip open title={title}><button type="button">Speichern</button></AppTooltip>
    );
    const view = render(tooltip('Wird verarbeitet'));
    translatePage();

    view.rerender(tooltip(''));

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it.each([
    ['SearchHighlightedText', (query: string) => <SearchHighlightedText text="Kohlrabi Rot" terms={[query]} />],
    ['HighlightedText', (query: string) => <HighlightedText text="Kohlrabi Rot" query={query} />],
  ])('lets the matches of %s change', (_name, renderText) => {
    // 'rot' first: the text before the match then exists when the page is translated.
    const view = render(<div>{renderText('rot')}</div>);
    translatePage();

    view.rerender(<div>{renderText('kohl')}</div>);

    expect(view.container.querySelector('mark')).toHaveTextContent('Kohl');
    view.rerender(<div>{renderText('rabi')}</div>);
    expect(view.container.querySelector('mark')).toHaveTextContent('rabi');
  });

  it('keeps translating text mounted later until stopped', async () => {
    const view = render(<div />);
    const stop = translatePage({ observe: true });

    view.rerender(<div><p>Später</p></div>);
    await waitFor(() => expect(view.container.querySelector('p font')).toHaveTextContent('Später'));

    stop();
    view.rerender(<div><p>Später</p><span>Danach</span></div>);
    await Promise.resolve();
    expect(view.container.querySelector('span font')).toBeNull();
  });

  it.each([
    ['without an icon', undefined],
    ['with an icon', <i />],
  ])('shows and removes the saving spinner of a button %s (#2946)', (_name, startIcon) => {
    const button = (loading: boolean) => (
      <ThemeProvider theme={theme}>
        <Button startIcon={startIcon} loading={loading} loadingPosition="start">Speichern</Button>
      </ThemeProvider>
    );
    const view = render(button(false));
    translatePage();

    view.rerender(button(true));
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeDisabled();

    view.rerender(button(false));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  });

  it('keeps text next to a search hit intact when the hit appears', () => {
    const line = (query: string) => (
      <div><SearchHighlightedText text="25.4.2026" terms={query ? [query] : []} />{' · '}</div>
    );
    const view = render(line(''));
    translatePage();

    view.rerender(line('25.4'));

    expect(view.container.querySelector('mark')).toHaveTextContent('25.4');
  });
});

describe('demo buttons on a page translated by the browser (#2909)', () => {
  let stopTranslating = () => {};
  beforeEach(() => {
    startGuestDemo.mockReset();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    stopTranslating();
    vi.useRealTimers();
  });

  const buttons = [
    ['home hero', <HomePage />, 'Demo ohne Registrierung ansehen'],
    ['home closing section', <HomePage />, 'Demo starten'],
    ['demo page', <DemoPage />, 'Demo jetzt starten'],
  ] as const;

  const clickOnTranslatedPage = (page: React.ReactElement, name: string): HTMLElement => {
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={page} />
          <Route path="/app/fields-beds" element={<p>App</p>} />
        </Routes>
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name });
    stopTranslating = translatePage({ observe: true });
    fireEvent.click(button);
    return button;
  };

  it.each(buttons)('shows the loading state and starts the demo: %s', async (_label, page, name) => {
    let finish = () => {};
    startGuestDemo.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));

    const button = clickOnTranslatedPage(page, name);

    expect(button).toHaveTextContent('Demo wird gestartet…');
    expect(button).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByText('App')).toBeInTheDocument();
  });

  it.each(buttons)('counts down while a retry is blocked: %s', async (_label, page, name) => {
    startGuestDemo.mockRejectedValue(
      new AuthApiError('Too many requests', { status: 429, retryAfterSeconds: 120 }),
    );

    const button = clickOnTranslatedPage(page, name);

    await waitFor(() => expect(button).toHaveTextContent('Demo wieder verfügbar in 2 Min.'));
    expect(screen.getByRole('alert')).toHaveTextContent('in etwa 2 Minuten');
    await act(async () => {}); // lets the countdown effect start its interval
    act(() => { vi.advanceTimersByTime(61_000); });
    expect(button).toHaveTextContent('Demo wieder verfügbar in < 1 Min.');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(button).toBeEnabled();
    expect(button).not.toHaveTextContent('verfügbar');
  });

  it.each(buttons)('shows a start error and allows a retry: %s', async (_label, page, name) => {
    startGuestDemo.mockRejectedValue(new AuthApiError('Server error', { status: 500 }));

    const button = clickOnTranslatedPage(page, name);

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('wegen eines Serverfehlers'));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(startGuestDemo).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(button).toBeEnabled());
  });
});
