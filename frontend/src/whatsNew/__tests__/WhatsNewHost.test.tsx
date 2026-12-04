import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import { WhatsNewContext, type WhatsNewContextValue } from '../whatsNewContext';
import { OPENING_SETTLE_MS, WhatsNewHost } from '../WhatsNewHost';
import type { WhatsNewEntry, WhatsNewPublication, WhatsNewRelease, WhatsNewStatus } from '../types';

const { readFeedMock } = vi.hoisted(() => ({ readFeedMock: vi.fn() }));
vi.mock('../whatsNewApi', () => ({ readWhatsNewFeed: readFeedMock }));

const status: WhatsNewStatus = { account: 3, published: true, auto_show: true, unread: 4, summary_due: true };
// Midday UTC, so the calendar day is the same in every test time zone.
const release180: WhatsNewPublication = { id: 11, version: '1.8.0', date: '2026-12-01T12:00:00+00:00' };
const release190: WhatsNewPublication = { id: 12, version: '1.9.0', date: '2026-12-04T12:00:00+00:00' };
const entry = (id: string, overrides: Partial<WhatsNewEntry> = {}): WhatsNewEntry => ({
  id, release: release180.id, category: 'new', highlight: true, link: '/app/crops', available: true, unread: true,
  text: { de: { summary: `Neu: ${id} <b>bleibt Text</b>`, details: 'Erster Absatz\n\nZweiter Absatz' },
    en: { summary: `New: ${id}`, details: null } },
  ...overrides,
});

function context(overrides: Partial<WhatsNewContextValue> = {}): WhatsNewContextValue {
  let checked = false;
  return {
    account: 3, status, openingStatus: status, historyOpen: false,
    openHistory: vi.fn(), closeHistory: vi.fn(), refresh: vi.fn(), markSeen: vi.fn().mockResolvedValue(undefined),
    setAutoShow: vi.fn(),
    claimSummary: vi.fn().mockResolvedValue({
      shown: true, entries: [entry('a'), entry('b')], releases: [release180], status,
    }),
    takeOpeningCheck: () => (checked ? false : (checked = true)),
    ...overrides,
  };
}

function renderHost(value: WhatsNewContextValue, autoOpenAllowed = true) {
  return render(
    <MemoryRouter>
      <WhatsNewContext.Provider value={value}>
        <WhatsNewHost autoOpenAllowed={autoOpenAllowed} />
      </WhatsNewContext.Provider>
    </MemoryRouter>,
  );
}

async function openOverview(value: WhatsNewContextValue) {
  renderHost(value);
  await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
  return screen.findByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
}

function renderHistory(releases: WhatsNewRelease[]) {
  readFeedMock.mockResolvedValue({ ...status, language: 'de', releases });
  const value = context({ historyOpen: true, openingStatus: { ...status, summary_due: false } });
  renderHost(value);
  return value;
}

describe('WhatsNewHost', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(async () => {
    vi.useRealTimers();
    await i18n.changeLanguage('de');
  });

  it('shows one overview at a safe opening, names the update and leads to the history', async () => {
    const value = context();
    const dialog = await openOverview(value);
    expect(dialog).toHaveAccessibleDescription('Version 1.8.0 · 1. Dezember 2026');
    expect(within(dialog).getByText('Version 1.8.0 · 1. Dezember 2026')).toBeInTheDocument();
    // A single update needs no per-highlight attribution.
    expect(within(dialog).queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    expect(screen.getByText('Neu: a <b>bleibt Text</b>')).toBeInTheDocument();
    expect(value.claimSummary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mehr lesen' }));
    expect(value.openHistory).toHaveBeenCalled();
  });

  it('attributes highlights of several updates to their own version and date', async () => {
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true,
        entries: [entry('b', { release: release190.id }), entry('a'), entry('c', { category: 'improved' })],
        releases: [release190, release180],
        status,
      }),
    }));
    expect(dialog).toHaveAccessibleDescription('Versionen 1.8.0 und 1.9.0 · 1.–4. Dezember 2026');
    const newest = within(dialog).getByRole('region', { name: 'Version 1.9.0 · 4. Dezember 2026' });
    const earlier = within(dialog).getByRole('region', { name: 'Version 1.8.0 · 1. Dezember 2026' });
    expect(within(newest).getAllByRole('listitem')).toHaveLength(1);
    expect(within(newest).getByText('Neu: b <b>bleibt Text</b>')).toBeInTheDocument();
    expect(within(earlier).getAllByRole('listitem')).toHaveLength(2);
    expect(within(earlier).getByText('Verbessert')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([
      'Version 1.9.0 · 4. Dezember 2026', 'Version 1.8.0 · 1. Dezember 2026',
    ]);
  });

  it('keeps the open overview when the language changes and formats it anew', async () => {
    const value = context();
    await openOverview(value);
    await act(async () => { await i18n.changeLanguage('en'); });
    const dialog = screen.getByRole('dialog', { name: 'OpenFarmPlanner has been updated' });
    expect(dialog).toHaveAccessibleDescription('Version 1.8.0 · December 1, 2026');
    expect(within(dialog).getByText('New: a')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS * 2); });
    expect(value.claimSummary).toHaveBeenCalledTimes(1);
  });

  it('closes with Escape', async () => {
    const dialog = await openOverview(context());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('defers instead of interrupting another dialog, and never claims later in the session', async () => {
    const value = context();
    const blocker = document.createElement('div');
    blocker.setAttribute('role', 'dialog');
    document.body.appendChild(blocker);
    const view = renderHost(value);
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS * 2); });
    expect(value.claimSummary).not.toHaveBeenCalled();
    blocker.remove();
    view.rerender(
      <MemoryRouter>
        <WhatsNewContext.Provider value={{ ...value, status: { ...status, unread: 5 } }}>
          <WhatsNewHost autoOpenAllowed />
        </WhatsNewContext.Provider>
      </MemoryRouter>,
    );
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS * 2); });
    expect(value.claimSummary).not.toHaveBeenCalled();
  });

  it('does not claim when nothing is due or the workspace is not open', async () => {
    const notDue = context({ openingStatus: { ...status, summary_due: false } });
    renderHost(notDue);
    const onboarding = context();
    renderHost(onboarding, false);
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS * 2); });
    expect(notDue.claimSummary).not.toHaveBeenCalled();
    expect(onboarding.claimSummary).not.toHaveBeenCalled();
  });

  it('renders the history per publication grouped by category and acknowledges only that snapshot', async () => {
    vi.useRealTimers();
    const value = renderHistory([{
      ...release180,
      entries: [entry('a'), entry('fix', { category: 'fixed', highlight: false, unread: false, available: false })],
    }]);
    expect(await screen.findByText('Neu: a <b>bleibt Text</b>')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Was ist neu?' })).toBeInTheDocument();
    expect(screen.getByText('Behoben')).toBeInTheDocument();
    expect(screen.getByText('Nicht mehr verfügbar')).toBeInTheDocument();
    expect(screen.getByText('Ungelesen')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Version 1.8.0 · 1. Dezember 2026' })).toBeInTheDocument();
    await waitFor(() => expect(value.markSeen).toHaveBeenCalledWith(['a']));
    expect(readFeedMock).toHaveBeenCalledWith(3, 'de');
  });

  it('keeps same-version publications of one day apart and follows the language', async () => {
    vi.useRealTimers();
    const consoleError = vi.spyOn(console, 'error');
    const hotfix: WhatsNewPublication = { id: 13, version: '1.8.0', date: '2026-12-01T13:30:00+00:00' };
    renderHistory([
      { ...hotfix, entries: [entry('hotfix', { release: hotfix.id, category: 'fixed' })] },
      { ...release180, entries: [entry('a')] },
    ]);
    await screen.findByText('Neu: a <b>bleibt Text</b>');
    const headings = screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent ?? '');
    expect(headings).toHaveLength(2);
    expect(new Set(headings).size).toBe(2);
    headings.forEach(heading => expect(heading).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}$/));
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key');

    readFeedMock.mockResolvedValue({
      ...status, language: 'en', releases: [{ ...release190, entries: [entry('b', { release: release190.id })] }],
    });
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(await screen.findByRole('region', { name: 'Version 1.9.0 · December 4, 2026' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: "What's new?" })).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
