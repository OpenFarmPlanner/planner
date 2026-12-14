import { describe, expect, it } from 'vitest';
import i18n from '../../i18n/config';
import { resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import type { WhatsNewPublication } from '../types';
import { overviewMetadata, releaseHeadings, releaseLabels } from '../whatsNewReleaseText';

// Midday UTC, so the calendar day is the same in every test time zone.
const publication = (
  id: number, version: string, day: number, hour = 12, second = 0,
): WhatsNewPublication => ({
  id, version, date: `2026-12-0${day}T${hour}:00:${String(second).padStart(2, '0')}+00:00`,
});

function text(language: string) {
  const t = i18n.getFixedT(language, 'navigation');
  const locale = resolveLocaleFromLanguage(language);
  return {
    metadata: (releases: WhatsNewPublication[]) => overviewMetadata(releases, t, locale),
    labels: (releases: WhatsNewPublication[]) => [...releaseLabels(releases, t, locale).values()],
  };
}

describe('overview metadata', () => {
  it.each([
    ['de', 'Version 1.8.0 · 4. Dezember 2026'],
    ['en', 'Version 1.8.0 · December 4, 2026'],
    ['fr', 'Version 1.8.0 · 4 décembre 2026'],
    ['es', 'Versión 1.8.0 · 4 de diciembre de 2026'],
    ['it', 'Versione 1.8.0 · 4 dicembre 2026'],
    ['pt', 'Versão 1.8.0 · 4 de dezembro de 2026'],
    ['nl', 'Versie 1.8.0 · 4 december 2026'],
  ])('names one update with its version and localized date in %s', (language, expected) => {
    expect(text(language).metadata([publication(1, '1.8.0', 4)])).toBe(expected);
  });

  it('lists several versions with the date range they were published in', () => {
    const releases = [publication(3, '1.9.0', 4), publication(2, '1.8.0', 2), publication(1, '1.7.0', 1)];
    expect(text('de').metadata(releases)).toBe('Versionen 1.7.0, 1.8.0 und 1.9.0 · 1.–4. Dezember 2026');
    expect(text('fr').metadata(releases)).toBe('Versions 1.7.0, 1.8.0 et 1.9.0 · 1–4 décembre 2026');
  });

  it('names a repeated version once, for a hotfix that kept it', () => {
    expect(text('de').metadata([publication(2, '1.8.0', 3), publication(1, '1.8.0', 1)]))
      .toBe('Version 1.8.0 · 1.–3. Dezember 2026');
    expect(text('de').metadata([publication(2, '1.8.0', 1, 14), publication(1, '1.8.0', 1)]))
      .toBe('Version 1.8.0 · 1. Dezember 2026');
  });

  it('lists versions in publication order instead of a range when they go back', () => {
    // 1.9.0 first, then a hotfix of the rolled-back 1.8.0: not "1.8.0 – 1.9.0".
    // English ranges use thin spaces around the dash.
    expect(text('en').metadata([publication(2, '1.8.0', 3), publication(1, '1.9.0', 1)])?.replace(/\s/g, ' '))
      .toBe('Versions 1.9.0 and 1.8.0 · December 1 – 3, 2026');
  });

  it('falls back to the date without a version and to nothing without a publication', () => {
    expect(text('de').metadata([publication(1, '', 4)])).toBe('4. Dezember 2026');
    expect(text('de').metadata([])).toBeNull();
  });
});

describe('release labels', () => {
  it('labels every publication with its own version and date', () => {
    expect(text('de').labels([publication(2, '1.9.0', 4), publication(1, '1.8.0', 1)]))
      .toEqual(['Version 1.9.0 · 4. Dezember 2026', 'Version 1.8.0 · 1. Dezember 2026']);
  });

  it('adds the time only where two publications would read alike', () => {
    const labels = text('de').labels([
      publication(3, '1.8.0', 1, 14), publication(2, '1.8.0', 1), publication(1, '1.7.0', 1),
    ]);
    expect(labels[0]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}$/);
    expect(labels[1]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}$/);
    expect(labels[0]).not.toBe(labels[1]);
    expect(labels[2]).toBe('Version 1.7.0 · 1. Dezember 2026');
  });

  it('adds seconds only where two publications share the minute as well', () => {
    const labels = text('de').labels([
      publication(3, '1.8.0', 1, 14), publication(2, '1.8.0', 1, 12, 40), publication(1, '1.8.0', 1, 12, 5),
    ]);
    expect(labels[0]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}$/);
    expect(labels[1]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}:40$/);
    expect(labels[2]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}:05$/);
  });

  it('numbers publications in activation order when even the second is shared', () => {
    const labels = text('de').labels([
      publication(4, '1.8.0', 1, 12, 5), publication(3, '1.8.0', 1, 12, 5),
      publication(2, '1.8.0', 1, 12, 5), publication(1, '1.7.0', 1),
    ]);
    expect(labels[0]).toMatch(/^Version 1\.8\.0 · 1\. Dezember 2026 um \d{2}:\d{2}:05 \(3\)$/);
    expect(labels[1]).toMatch(/ \(2\)$/);
    expect(labels[2]).toMatch(/ \(1\)$/);
    expect(labels[3]).toBe('Version 1.7.0 · 1. Dezember 2026');
  });
});

describe('release headings (date-first)', () => {
  const headingsFor = (language: string, releases: WhatsNewPublication[]) => {
    const t = i18n.getFixedT(language, 'navigation');
    const locale = resolveLocaleFromLanguage(language);
    return [...releaseHeadings(releases, t, locale).values()];
  };

  it('returns localized date as primary heading and short v-version as secondary', () => {
    expect(headingsFor('de', [publication(2, '1.9.0', 4), publication(1, '1.8.0', 1)])).toEqual([
      { date: '4. Dezember 2026', version: 'v1.9.0' },
      { date: '1. Dezember 2026', version: 'v1.8.0' },
    ]);
    expect(headingsFor('en', [publication(1, '1.348.0', 8)])).toEqual([
      { date: 'December 8, 2026', version: 'v1.348.0' },
    ]);
  });

  it('disambiguates same-day, same-minute and same-second publications with the same version', () => {
    const headings = headingsFor('de', [
      publication(4, '1.8.0', 1, 12, 5),
      publication(3, '1.8.0', 1, 12, 5),
      publication(2, '1.8.0', 1, 14, 0),
      publication(1, '1.7.0', 1, 12, 5),
    ]);
    expect(headings[0].date).toMatch(/^1\. Dezember 2026 um \d{2}:\d{2}:05 \(2\)$/);
    expect(headings[0].version).toBe('v1.8.0');
    expect(headings[1].date).toMatch(/^1\. Dezember 2026 um \d{2}:\d{2}:05 \(1\)$/);
    expect(headings[2].date).toMatch(/^1\. Dezember 2026 um \d{2}:\d{2}$/);
    expect(headings[3]).toEqual({ date: '1. Dezember 2026', version: 'v1.7.0' });
  });

  it('omits the version label when a publication carries no version', () => {
    expect(headingsFor('de', [publication(1, '', 4)])).toEqual([
      { date: '4. Dezember 2026', version: null },
    ]);
  });
});
