import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n/config';
import { WhatsNewContext, type WhatsNewContextValue } from '../whatsNewContext';
import { OPENING_SETTLE_MS, WhatsNewHost } from '../WhatsNewHost';
import type { WhatsNewEntry, WhatsNewStatus } from '../types';

const { readFeedMock } = vi.hoisted(() => ({ readFeedMock: vi.fn() }));
vi.mock('../whatsNewApi', () => ({ readWhatsNewFeed: readFeedMock }));

const status: WhatsNewStatus = { account: 3, published: true, auto_show: true, unread: 4, summary_due: true };
const entry = (id: string, overrides: Partial<WhatsNewEntry> = {}): WhatsNewEntry => ({
  id, category: 'new', highlight: true, link: '/app/crops', available: true, unread: true,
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
    claimSummary: vi.fn().mockResolvedValue({ shown: true, entries: [entry('a'), entry('b')], status }),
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

describe('WhatsNewHost', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows one overview at a safe opening and leads to the history', async () => {
    const value = context();
    renderHost(value);
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
    expect(await screen.findByRole('dialog', { name: 'Was ist neu?' })).toBeInTheDocument();
    expect(screen.getByText('Neu: a <b>bleibt Text</b>')).toBeInTheDocument();
    expect(value.claimSummary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Mehr lesen' }));
    expect(value.openHistory).toHaveBeenCalled();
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

  it('renders the dated history grouped by category and acknowledges only that snapshot', async () => {
    vi.useRealTimers();
    readFeedMock.mockResolvedValue({
      ...status, language: 'de', releases: [{
        date: '2026-12-01T08:00:00+00:00',
        entries: [entry('a'), entry('fix', { category: 'fixed', highlight: false, unread: false, available: false })],
      }],
    });
    const value = context({ historyOpen: true, openingStatus: { ...status, summary_due: false } });
    renderHost(value);
    expect(await screen.findByText('Neu: a <b>bleibt Text</b>')).toBeInTheDocument();
    expect(screen.getByText('Behoben')).toBeInTheDocument();
    expect(screen.getByText('Nicht mehr verfügbar')).toBeInTheDocument();
    expect(screen.getByText('Ungelesen')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /2026/ })).toBeInTheDocument();
    await waitFor(() => expect(value.markSeen).toHaveBeenCalledWith(['a']));
    expect(readFeedMock).toHaveBeenCalledWith(3, 'de');
  });
});
