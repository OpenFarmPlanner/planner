import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n/config';
import { WhatsNewContext, type WhatsNewContextValue } from '../whatsNewContext';
import { OPENING_SETTLE_MS, WhatsNewHost } from '../WhatsNewHost';
import type {
  WhatsNewArea, WhatsNewEntry, WhatsNewOverviewSummary, WhatsNewPublication, WhatsNewRelease, WhatsNewStatus,
} from '../types';

const { readFeedMock } = vi.hoisted(() => ({ readFeedMock: vi.fn() }));
vi.mock('../whatsNewApi', () => ({ readWhatsNewFeed: readFeedMock }));

const status: WhatsNewStatus = { account: 3, published: true, auto_show: true, unread: 0, summary_due: true };
// Midday UTC, so the calendar day is the same in every test time zone.
const release180: WhatsNewPublication = { id: 11, version: '1.8.0', date: '2026-12-01T12:00:00+00:00' };
const release190: WhatsNewPublication = { id: 12, version: '1.9.0', date: '2026-12-04T12:00:00+00:00' };
const entry = (id: string, overrides: Partial<WhatsNewEntry> = {}): WhatsNewEntry => ({
  id, release: release180.id, category: 'new', highlight: true, legal: null, link: '/app/crops', available: true,
  unread: true,
  text: { de: { summary: `Neu: ${id} <b>bleibt Text</b>`, details: 'Erster Absatz\n\nZweiter Absatz' },
    en: { summary: `New: ${id}`, details: null } },
  ...overrides,
});

const area = (de: string, en: string): WhatsNewArea => ({
  de: { label: de, text: `${de}: neuer Satz <i>als Text</i>.` },
  en: { label: en, text: `${en}: new sentence.` },
});
const releaseSummary = (more: boolean): WhatsNewOverviewSummary => ({
  id: 'release-1-8-0',
  release: release180.id,
  more,
  areas: [area('Import und Export', 'Import and export'), area('Grafik', 'Graphics'), area('Hilfe', 'Help')],
});

function context(overrides: Partial<WhatsNewContextValue> = {}): WhatsNewContextValue {
  let checked = false;
  return {
    account: 3, status, openingStatus: status, historyOpen: false,
    openHistory: vi.fn(), closeHistory: vi.fn(), refresh: vi.fn(), markSeen: vi.fn().mockResolvedValue(undefined),
    setAutoShow: vi.fn(),
    claimSummary: vi.fn().mockResolvedValue({
      shown: true, legal: [], entries: [entry('a'), entry('b')], releases: [release180], status,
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
    // Zero additional unread entries keep the unnumbered Read more button.
    fireEvent.click(screen.getByRole('button', { name: 'Mehr lesen' }));
    expect(value.openHistory).toHaveBeenCalled();
  });

  it.each([
    ['de', 0, 'Mehr lesen'],
    ['de', 1, '1 weitere Neuerung ansehen'],
    ['de', 12, '12 weitere Neuerungen ansehen'],
    ['en', 0, 'Read more'],
    ['en', 1, 'See 1 more update'],
    ['en', 12, 'See 12 more updates'],
  ])('labels the overview history button in %s for %i additional unread entries', async (language, unread, expected) => {
    await i18n.changeLanguage(language);
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [],
        entries: [entry('a'), entry('b'), entry('c')],
        releases: [release180],
        status: { ...status, unread },
      }),
    });
    renderHost(value);
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
    const title = language === 'de' ? 'OpenFarmPlanner wurde aktualisiert' : 'OpenFarmPlanner has been updated';
    const dialog = await screen.findByRole('dialog', { name: title });
    const button = within(dialog).getByRole('button', { name: expected });
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    expect(value.openHistory).toHaveBeenCalledTimes(1);
  });

  it('attributes highlights of several updates to their own version and date', async () => {
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [],
        entries: [entry('b', { release: release190.id }), entry('a'), entry('c', { category: 'improved' })],
        releases: [release190, release180],
        status: { ...status, unread: 12 },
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
    expect(within(dialog).getByRole('button', { name: '12 weitere Neuerungen ansehen' })).toBeInTheDocument();
  });

  it('keeps the open overview when the language changes and formats it anew', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [],
        entries: [entry('a'), entry('b')],
        releases: [release180],
        status: { ...status, unread: 3 },
      }),
    });
    await openOverview(value);
    expect(screen.getByRole('button', { name: '3 weitere Neuerungen ansehen' })).toBeInTheDocument();
    await act(async () => { await i18n.changeLanguage('en'); });
    const dialog = screen.getByRole('dialog', { name: 'OpenFarmPlanner has been updated' });
    expect(dialog).toHaveAccessibleDescription('Version 1.8.0 · December 1, 2026');
    expect(within(dialog).getByText('New: a')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'See 3 more updates' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS * 2); });
    expect(value.claimSummary).toHaveBeenCalledTimes(1);
  });

  it('shows the release summary as a list of areas in stored order instead of single highlights', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [], entries: [], summaries: [releaseSummary(true)], releases: [release180], status: { ...status, unread: 40 },
      }),
    });
    const dialog = await openOverview(value);
    expect(dialog).toHaveAccessibleDescription('Version 1.8.0 · 1. Dezember 2026');
    const items = within(dialog).getAllByRole('listitem');
    expect(items.map(item => item.textContent)).toEqual([
      'Import und Export: Import und Export: neuer Satz <i>als Text</i>.',
      'Grafik: Grafik: neuer Satz <i>als Text</i>.',
      'Hilfe: Hilfe: neuer Satz <i>als Text</i>.',
    ]);
    expect(within(items[0]).getByText('Import und Export:').tagName).toBe('STRONG');
    expect(within(dialog).queryByText('Neu')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
    expect(within(dialog).getByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).toBeInTheDocument();
    // No count in the button, and it keeps the initial focus.
    const seeAll = within(dialog).getByRole('button', { name: 'Alle Änderungen ansehen' });
    expect(seeAll).toHaveFocus();
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(within(dialog).getAllByRole('listitem')[0]).toHaveTextContent('Import and export: Import and export: new sentence.');
    expect(within(dialog).getByText('Plus many smaller improvements and fixes.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'See all changes' }));
    expect(value.openHistory).toHaveBeenCalledTimes(1);
    expect(value.markSeen).not.toHaveBeenCalled();
  });

  it('shows one section per missed release, newest first, with its version and date and one closing sentence', async () => {
    const newer: WhatsNewOverviewSummary = {
      id: 'release-1-9-0', release: release190.id, more: false, areas: [area('Planung', 'Planning')],
    };
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [], entries: [], summaries: [newer, releaseSummary(true)],
        releases: [release190, release180], status: { ...status, unread: 9 },
      }),
    });
    const dialog = await openOverview(value);
    expect(dialog).toHaveAccessibleDescription('Versionen 1.8.0 und 1.9.0 · 1.–4. Dezember 2026');
    const headings = within(dialog).getAllByRole('heading', { level: 3 });
    expect(headings.map(heading => heading.textContent)).toEqual([
      'Version 1.9.0 · 4. Dezember 2026', 'Version 1.8.0 · 1. Dezember 2026',
    ]);
    const sections = within(dialog).getAllByRole('region');
    expect(within(sections[0]).getAllByRole('listitem')).toHaveLength(1);
    expect(within(sections[1]).getAllByRole('listitem')).toHaveLength(3);
    // One closing sentence for the whole overview, since the older release has uncovered entries.
    expect(within(dialog).getAllByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Alle Änderungen ansehen' })).toHaveFocus();
  });

  it('shows the highlights of a newer release without a summary beside the older due summary', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [], summaries: [releaseSummary(false)],
        entries: [entry('hotfix', { release: release190.id }), entry('hotfix-2', { release: release190.id })],
        releases: [release190, release180], status: { ...status, unread: 4 },
      }),
    });
    const dialog = await openOverview(value);
    const headings = within(dialog).getAllByRole('heading', { level: 3 });
    expect(headings.map(heading => heading.textContent)).toEqual([
      'Version 1.9.0 · 4. Dezember 2026', 'Version 1.8.0 · 1. Dezember 2026',
    ]);
    const sections = within(dialog).getAllByRole('region');
    expect(within(sections[0]).getAllByText(/^Neu: hotfix/)).toHaveLength(2);
    expect(within(sections[1]).getAllByRole('listitem')).toHaveLength(3);
    expect(within(dialog).getByRole('button', { name: 'Alle Änderungen ansehen' })).toHaveFocus();
  });

  it('keeps the legal block above several summaries', async () => {
    const newer: WhatsNewOverviewSummary = {
      id: 'release-1-9-0', release: release190.id, more: false, areas: [area('Planung', 'Planning')],
    };
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [], summaries: [newer, releaseSummary(false)],
        releases: [release190, release180], status: { ...status, unread: 5 },
        legal: [{ ...entry('privacy-b'), legal: 'privacy', link: null, category: 'improved' }],
      }),
    }));
    const lists = within(dialog).getAllByRole('list');
    expect(lists).toHaveLength(3);
    expect(within(lists[0]).getByText('Neu: privacy-b <b>bleibt Text</b>')).toBeInTheDocument();
    expect(within(dialog).queryByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).not.toBeInTheDocument();
  });

  it('omits the closing sentence when the summary covers every unread entry', async () => {
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, legal: [], entries: [], summaries: [releaseSummary(false)], releases: [release180], status: { ...status, unread: 3 },
      }),
    }));
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
    expect(within(dialog).queryByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Alle Änderungen ansehen' })).toBeInTheDocument();
  });

  const legalEntry = (id: string, legal: 'privacy' | 'terms', overrides: Partial<WhatsNewEntry> = {}) => entry(id, {
    category: 'improved', legal, link: null, unread: true,
    text: { de: { summary: `Rechtstext ${id}`, details: null }, en: { summary: `Legal text ${id}`, details: null } },
    ...overrides,
  });

  it('shows a privacy-only overview with the legal block, document links and no release line', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [], releases: [], status: { ...status, unread: 2 },
        legal: [legalEntry('privacy-b', 'privacy'), legalEntry('terms-a', 'terms')],
      }),
    });
    const dialog = await openOverview(value);
    expect(dialog).not.toHaveAccessibleDescription();
    const block = within(dialog).getByRole('region', { name: 'Rechtliche Änderungen' });
    expect(within(block).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual([
      'Datenschutzerklärung', 'Nutzungsbedingungen',
    ]);
    expect(within(block).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Rechtstext privacy-b', 'Rechtstext terms-a',
    ]);
    const privacy = within(block).getByRole('link', { name: 'Datenschutzerklärung lesen' });
    const terms = within(block).getByRole('link', { name: 'Nutzungsbedingungen lesen' });
    expect(privacy).toHaveAttribute('href', '/datenschutz');
    expect(terms).toHaveAttribute('href', '/nutzungsbedingungen');
    for (const link of [privacy, terms]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    }
    // Both notices are on screen: no "more" count, and nothing but the legal block and the buttons.
    expect(within(dialog).queryByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Alle Änderungen ansehen' })).toHaveFocus();
  });

  it('groups three privacy changes and one terms change by document, privacy first, with one link each', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [], releases: [], status: { ...status, unread: 4 },
        legal: [
          legalEntry('terms-1', 'terms'),
          legalEntry('privacy-3', 'privacy'),
          legalEntry('privacy-2', 'privacy', {
            text: { de: { title: 'Kurztitel 2', summary: 'Zweite Änderung', details: null }, en: { summary: 'Second', details: null } },
          }),
          legalEntry('privacy-1', 'privacy'),
        ],
      }),
    });
    const dialog = await openOverview(value);
    const block = within(dialog).getByRole('region', { name: 'Rechtliche Änderungen' });
    expect(within(block).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent)).toEqual([
      'Datenschutzerklärung', 'Nutzungsbedingungen',
    ]);
    const lists = within(block).getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(within(lists[0]).getAllByRole('listitem')).toHaveLength(3);
    expect(within(lists[0]).getByText('Rechtstext privacy-3')).toBeInTheDocument();
    expect(within(lists[0]).getByText('Kurztitel 2')).toBeInTheDocument();
    expect(within(lists[0]).getByText('Zweite Änderung')).toBeInTheDocument();
    expect(within(lists[0]).getByText('Rechtstext privacy-1')).toBeInTheDocument();
    expect(within(lists[1]).getAllByRole('listitem')).toHaveLength(1);
    expect(within(lists[1]).getByText('Rechtstext terms-1')).toBeInTheDocument();
    expect(within(block).getAllByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveLength(1);
    expect(within(block).getAllByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveLength(1);
  });

  it.each([
    ['de', '/datenschutz', '/nutzungsbedingungen', 'Datenschutzerklärung lesen', 'Nutzungsbedingungen lesen'],
    ['en', '/en/privacy', '/en/terms', 'Read the privacy policy', 'Read the terms of use'],
    ['nl', '/nl/privacy', '/nl/voorwaarden', 'De privacyverklaring lezen', 'De gebruiksvoorwaarden lezen'],
  ])('links the legal notices to the public pages in the UI language (%s)', async (language, privacyPath, termsPath, privacyLabel, termsLabel) => {
    await i18n.changeLanguage(language);
    renderHost(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [], releases: [], status,
        legal: [legalEntry('privacy-b', 'privacy'), legalEntry('terms-a', 'terms')],
      }),
    }));
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
    const dialog = await screen.findByRole('dialog');
    const privacy = within(dialog).getByRole('link', { name: privacyLabel });
    const terms = within(dialog).getByRole('link', { name: termsLabel });
    expect(privacy).toHaveAttribute('href', privacyPath);
    expect(terms).toHaveAttribute('href', termsPath);
    // Reachable by keyboard without closing or re-opening the overview.
    privacy.focus();
    expect(privacy).toHaveFocus();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('puts the legal block above the summary and does not count it as more updates', async () => {
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [], summaries: [releaseSummary(false)], releases: [release180], status: { ...status, unread: 3 },
        legal: [legalEntry('privacy-b', 'privacy')],
      }),
    }));
    const lists = within(dialog).getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(within(lists[0]).getByText('Rechtstext privacy-b')).toBeInTheDocument();
    expect(within(lists[1]).getAllByRole('listitem')).toHaveLength(3);
    expect(within(dialog).getByRole('region', { name: 'Rechtliche Änderungen' })).toBeInTheDocument();
  });

  it.each([
    [1, true, 'Mehr lesen'],
    [3, true, '2 weitere Neuerungen ansehen'],
    [1, false, '1 weitere Neuerung ansehen'],
  ])('subtracts the unread legal notices from the "more" count (%i unread, legal unread: %s)', async (unread, legalUnread, label) => {
    const dialog = await openOverview(context({
      claimSummary: vi.fn().mockResolvedValue({
        shown: true, entries: [entry('a')], releases: [release180], status: { ...status, unread },
        legal: [legalEntry('privacy-b', 'privacy', { unread: legalUnread })],
      }),
    }));
    expect(within(dialog).getByRole('button', { name: label })).toBeInTheDocument();
  });

  it('opens nothing when the claim returns neither highlights, a summary nor legal notices', async () => {
    const value = context({
      claimSummary: vi.fn().mockResolvedValue({ shown: true, entries: [], legal: [], releases: [], status }),
    });
    renderHost(value);
    await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
    expect(value.claimSummary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers the document link in the history for every legal notice and keeps the history open when it is used', async () => {
    vi.useRealTimers();
    const value = renderHistory([{
      ...release180,
      entries: [
        legalEntry('privacy-b', 'privacy', { unread: true }),
        legalEntry('terms-a', 'terms', { unread: false }),
        legalEntry('gone', 'privacy', { available: false }),
      ],
    }]);
    const dialog = await screen.findByRole('dialog', { name: 'Was ist neu?' });
    const privacy = await within(dialog).findByRole('link', { name: 'Datenschutzerklärung lesen' });
    expect(privacy).toHaveAttribute('href', '/datenschutz');
    expect(within(dialog).getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveAttribute('href', '/nutzungsbedingungen');
    // An entry that is no longer available offers no link.
    expect(within(dialog).getAllByRole('link')).toHaveLength(2);
    fireEvent.click(privacy);
    expect(value.closeHistory).not.toHaveBeenCalled();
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

  it('renders the redesigned history with date-first headings, titles, beta label, chevron disclosure and destination links', async () => {
    vi.useRealTimers();
    const value = renderHistory([{
      ...release180,
      entries: [
        entry('graphic', {
          category: 'new',
          highlight: true,
          link: '/app/graphic-planning',
          unread: true,
          text: {
            de: {
              title: 'Pflanzungen direkt im Beet planen',
              summary: 'In der Grafik planst du Pflanzungen direkt im Beet. Noch in Arbeit.',
              details: 'Erster Detailabsatz.\n\nZweiter Detailabsatz.',
            },
          },
        }),
        entry('routine-with-details', {
          category: 'improved',
          highlight: false,
          link: '/app/crops',
          unread: true,
          text: {
            de: {
              title: 'Bessere Tabellenexporte',
              summary: 'Lesbare Spaltennamen in deiner Sprache.',
              details: 'Weitere Details zu Exporten.',
            },
          },
        }),
        entry('routine-no-details', {
          category: 'improved',
          highlight: false,
          link: '/app/suppliers',
          unread: false,
          text: {
            de: {
              summary: 'Alte Meldung ohne Titel und ohne Details.',
              details: null,
            },
          },
        }),
        entry('fix', {
          category: 'fixed',
          highlight: false,
          link: '/app/fields-beds',
          unread: false,
          available: false,
          text: {
            de: {
              summary: 'Behobener Eintrag ohne Details.',
              details: null,
            },
          },
        }),
      ],
    }]);

    const dialog = await screen.findByRole('dialog', { name: 'Was ist neu?' });
    expect(await within(dialog).findByRole('region', { name: '1. Dezember 2026 v1.8.0' })).toBeInTheDocument();
    expect(within(dialog).getByText('Pflanzungen direkt im Beet planen')).toBeInTheDocument();
    expect(within(dialog).getByText('In der Grafik planst du Pflanzungen direkt im Beet. Noch in Arbeit.')).toBeInTheDocument();
    expect(within(dialog).getByText('Beta')).toBeInTheDocument();
    // Untitled entry renders summary once without duplication.
    expect(within(dialog).getAllByText('Alte Meldung ohne Titel und ohne Details.')).toHaveLength(1);
    // Unread indicators expose accessible text without MUI chips or extra tab stops.
    expect(within(dialog).getAllByText('Ungelesen')).toHaveLength(2);
    expect(dialog.querySelector('.MuiChip-root')).toBeNull();
    expect(within(dialog).getByText('Nicht mehr verfügbar')).toBeInTheDocument();

    // Featured entry link and detail-less entry link are directly visible with destination-specific text.
    expect(within(dialog).getByRole('link', { name: 'Grafische Anbauplanung öffnen' })).toHaveAttribute('href', '/app/graphic-planning');
    expect(within(dialog).getByRole('link', { name: 'Lieferanten öffnen' })).toHaveAttribute('href', '/app/suppliers');
    // Secondary link for a routine entry with details stays inside expanded details until opened.
    expect(within(dialog).queryByRole('link', { name: 'Meine Kulturen öffnen' })).not.toBeInTheDocument();

    // Only entries with details get a chevron disclosure button (2 of 4 entries).
    const expandButtons = within(dialog).getAllByRole('button', { name: /^Details zu .* anzeigen$/ });
    expect(expandButtons).toHaveLength(2);
    const routineToggle = within(dialog).getByRole('button', { name: 'Details zu Bessere Tabellenexporte anzeigen' });
    expect(routineToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(routineToggle);
    expect(routineToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByText('Weitere Details zu Exporten.')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'Meine Kulturen öffnen' })).toHaveAttribute('href', '/app/crops');
    // Expanding never triggers navigation / closing the dialog.
    expect(value.closeHistory).not.toHaveBeenCalled();

    // Following a destination link closes the history dialog.
    fireEvent.click(within(dialog).getByRole('link', { name: 'Grafische Anbauplanung öffnen' }));
    expect(value.closeHistory).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(value.markSeen).toHaveBeenCalledWith(['graphic', 'routine-with-details']));
    expect(readFeedMock).toHaveBeenCalledWith(3, 'de');
  });

  it('shows the release summary at the top of its release section in the history', async () => {
    vi.useRealTimers();
    renderHistory([{
      ...release180,
      summaries: [{ id: 'release-1-8-0', release: release180.id, areas: [area('Grafik', 'Graphics'), area('Hilfe', 'Help')] }],
      entries: [entry('a'), entry('fix', { category: 'fixed', highlight: false })],
    }]);
    const dialog = await screen.findByRole('dialog', { name: 'Was ist neu?' });
    const section = await within(dialog).findByRole('region', { name: '1. Dezember 2026 v1.8.0' });
    expect(within(section).getAllByRole('heading', { level: 4 }).map(heading => heading.textContent))
      .toEqual(['Auf einen Blick', 'Neu', 'Behoben']);
    const [summaryList] = within(section).getAllByRole('list');
    expect(within(summaryList).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Grafik: Grafik: neuer Satz <i>als Text</i>.',
      'Hilfe: Hilfe: neuer Satz <i>als Text</i>.',
    ]);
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
    headings.forEach(heading => expect(heading).toMatch(/^1\. Dezember 2026 um \d{2}:\d{2} v1\.8\.0$/));
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key');

    readFeedMock.mockResolvedValue({
      ...status, language: 'en', releases: [{ ...release190, entries: [entry('b', { release: release190.id })] }],
    });
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(await screen.findByRole('region', { name: 'December 4, 2026 v1.9.0' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: "What's new?" })).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('uses fallback focus when browser history navigates before useLocation updates', async () => {
    const originalUrl = window.location.href;
    const rect = {
      top: 10, bottom: 40, left: 10, right: 120, width: 110, height: 30,
      x: 10, y: 10, toJSON: () => ({}),
    } as DOMRect;
    const prior = document.createElement('button');
    prior.textContent = 'Old page control';
    prior.style.visibility = 'visible';
    prior.getBoundingClientRect = () => rect;
    const fallback = document.createElement('button');
    fallback.textContent = 'Shell menu';
    fallback.style.visibility = 'visible';
    fallback.getBoundingClientRect = () => rect;
    document.body.append(prior, fallback);
    prior.focus();

    try {
      const value = context({
        claimSummary: vi.fn().mockResolvedValue({
          shown: true, legal: [], entries: [entry('a')], releases: [release180], status,
        }),
      });
      render(
        <MemoryRouter>
          <WhatsNewContext.Provider value={value}>
            <WhatsNewHost autoOpenAllowed fallbackFocusRef={{ current: fallback }} />
          </WhatsNewContext.Provider>
        </MemoryRouter>,
      );
      await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
      const dialog = await screen.findByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
      // Simulate React Router updating window.location synchronously during a transition before useLocation() commits.
      window.history.pushState({}, '', '/app/crops');
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Schließen' })[1]);
      await act(async () => { vi.advanceTimersByTime(400); });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(fallback));
    } finally {
      window.history.replaceState({}, '', originalUrl);
      prior.remove();
      fallback.remove();
    }
  });

  it('restores focus to the prior control after a same-path query update changes location.key', async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, '', '/app/crops');
    const rect = {
      top: 10, bottom: 40, left: 10, right: 120, width: 110, height: 30,
      x: 10, y: 10, toJSON: () => ({}),
    } as DOMRect;
    const prior = document.createElement('input');
    prior.id = 'crop-search-query-test';
    prior.style.visibility = 'visible';
    prior.getBoundingClientRect = () => rect;
    const fallback = document.createElement('button');
    fallback.textContent = 'Shell menu';
    fallback.style.visibility = 'visible';
    fallback.getBoundingClientRect = () => rect;
    document.body.append(prior, fallback);
    prior.focus();

    let updateQuery!: () => void;
    function QueryUpdater() {
      const navigate = useNavigate();
      updateQuery = () => { navigate('/app/crops?cropId=42', { replace: true }); };
      return null;
    }

    try {
      const value = context({
        claimSummary: vi.fn().mockResolvedValue({
          shown: true, legal: [], entries: [entry('a')], releases: [release180], status,
        }),
      });
      render(
        <MemoryRouter initialEntries={['/app/crops']}>
          <QueryUpdater />
          <WhatsNewContext.Provider value={value}>
            <WhatsNewHost autoOpenAllowed fallbackFocusRef={{ current: fallback }} />
          </WhatsNewContext.Provider>
        </MemoryRouter>,
      );
      await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
      const dialog = await screen.findByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
      // Same pathname, new search param -> new React Router location.key.
      await act(async () => {
        window.history.replaceState({}, '', '/app/crops?cropId=42');
        updateQuery();
      });
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Schließen' })[1]);
      await act(async () => { vi.advanceTimersByTime(400); });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(prior));
    } finally {
      window.history.replaceState({}, '', originalUrl);
      prior.remove();
      fallback.remove();
    }
  });

  it('restores focus to a replacement element with the same id when the original detached', async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, '', '/app/crops');
    const rect = {
      top: 10, bottom: 40, left: 10, right: 120, width: 110, height: 30,
      x: 10, y: 10, toJSON: () => ({}),
    } as DOMRect;
    const makeInput = () => {
      const el = document.createElement('input');
      el.id = 'crop-search-rerender-test';
      el.style.visibility = 'visible';
      el.getBoundingClientRect = () => rect;
      return el;
    };
    const original = makeInput();
    const replacement = makeInput();
    const fallback = document.createElement('button');
    fallback.textContent = 'Shell menu';
    fallback.style.visibility = 'visible';
    fallback.getBoundingClientRect = () => rect;
    document.body.append(original, fallback);
    original.focus();

    try {
      const value = context({
        claimSummary: vi.fn().mockResolvedValue({
          shown: true, legal: [], entries: [entry('a')], releases: [release180], status,
        }),
      });
      render(
        <MemoryRouter initialEntries={['/app/crops']}>
          <WhatsNewContext.Provider value={value}>
            <WhatsNewHost autoOpenAllowed fallbackFocusRef={{ current: fallback }} />
          </WhatsNewContext.Provider>
        </MemoryRouter>,
      );
      await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
      const dialog = await screen.findByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
      original.replaceWith(replacement);
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Schließen' })[1]);
      await act(async () => { vi.advanceTimersByTime(400); });
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(replacement));
    } finally {
      window.history.replaceState({}, '', originalUrl);
      original.remove();
      replacement.remove();
      fallback.remove();
    }
  });

  it('clears prior focus and uses fallback focus when following a What\'s New entry link on the same path', async () => {
    const originalUrl = window.location.href;
    window.history.replaceState({}, '', '/app/crops');
    const rect = {
      top: 10, bottom: 40, left: 10, right: 120, width: 110, height: 30,
      x: 10, y: 10, toJSON: () => ({}),
    } as DOMRect;
    const prior = document.createElement('input');
    prior.id = 'crop-search-link-test';
    prior.style.visibility = 'visible';
    prior.getBoundingClientRect = () => rect;
    const fallback = document.createElement('button');
    fallback.textContent = 'Shell menu';
    fallback.style.visibility = 'visible';
    fallback.getBoundingClientRect = () => rect;
    document.body.append(prior, fallback);
    prior.focus();

    readFeedMock.mockResolvedValue({
      ...status,
      language: 'de',
      releases: [{ ...release180, entries: [entry('a', { link: '/app/crops' })], summaries: [] }],
    });

    try {
      let historyOpen = false;
      const openHistory = vi.fn(() => { historyOpen = true; });
      const closeHistory = vi.fn(() => { historyOpen = false; });
      const value = context({
        openHistory,
        closeHistory,
        claimSummary: vi.fn().mockResolvedValue({
          shown: true, legal: [], entries: [entry('a', { link: '/app/crops' })], releases: [release180], status,
        }),
      });
      const renderTree = () => (
        <MemoryRouter initialEntries={['/app/crops']}>
          <WhatsNewContext.Provider value={{ ...value, historyOpen }}>
            <WhatsNewHost autoOpenAllowed fallbackFocusRef={{ current: fallback }} />
          </WhatsNewContext.Provider>
        </MemoryRouter>
      );
      const { rerender } = render(renderTree());
      await act(async () => { vi.advanceTimersByTime(OPENING_SETTLE_MS); });
      const dialog = await screen.findByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Mehr lesen' }));
      rerender(renderTree());
      const historyDialog = await screen.findByRole('dialog', { name: 'Was ist neu?' });
      const link = await within(historyDialog).findByRole('link', { name: 'Meine Kulturen öffnen' });
      fireEvent.click(link);
      expect(closeHistory).toHaveBeenCalled();
      rerender(renderTree());
      await act(async () => { vi.advanceTimersByTime(400); });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Was ist neu?' })).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(fallback));
    } finally {
      window.history.replaceState({}, '', originalUrl);
      prior.remove();
      fallback.remove();
    }
  });
});

