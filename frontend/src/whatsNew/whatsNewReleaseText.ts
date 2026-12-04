import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from '../i18n';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import type { WhatsNewPublication } from './types';

const DAY: Intl.DateTimeFormatOptions = { dateStyle: 'long' };
const DAY_AND_TIME: Intl.DateTimeFormatOptions = { dateStyle: 'long', timeStyle: 'short' };

type NavigationT = TFunction<'navigation'>;

function releaseLine(t: NavigationT, locale: string, versions: string[], date: string): string {
  if (versions.length === 0) return date;
  return t('whatsNew.releaseMeta', {
    count: versions.length,
    versions: new Intl.ListFormat(locale, { type: 'conjunction' }).format(versions),
    date,
  });
}

/**
 * "Version 1.8.0 · 4 December 2026" per publication, keyed by its identity.
 * Publications that would read alike (an unchanged-version hotfix on the
 * same day) also show the time, so separate sections never look duplicated.
 */
export function releaseLabels(
  releases: readonly WhatsNewPublication[], t: NavigationT, locale: string,
): Map<number, string> {
  const label = (release: WhatsNewPublication, options: Intl.DateTimeFormatOptions) => releaseLine(
    t, locale, release.version ? [release.version] : [],
    new Intl.DateTimeFormat(locale, options).format(new Date(release.date)),
  );
  const byDay = releases.map(release => label(release, DAY));
  const repeated = new Set(byDay.filter((text, index) => byDay.indexOf(text) !== index));
  return new Map(releases.map((release, index) => [
    release.id,
    repeated.has(byDay[index]) ? label(release, DAY_AND_TIME) : byDay[index],
  ]));
}

/**
 * The overview's metadata line: each represented version once, in
 * publication order and never as a range (hotfixes keep their version and a
 * rollback can go back), followed by the publication date or date range.
 */
export function overviewMetadata(
  releases: readonly WhatsNewPublication[], t: NavigationT, locale: string,
): string | null {
  if (releases.length === 0) return null;
  const chronological = [...releases].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const versions = [...new Set(chronological.map(release => release.version).filter(Boolean))];
  const first = new Date(chronological[0].date);
  const last = new Date(chronological[chronological.length - 1].date);
  return releaseLine(t, locale, versions, new Intl.DateTimeFormat(locale, DAY).formatRange(first, last));
}

/** Release labels in the active UI language; a language switch only re-renders them. */
export function useWhatsNewReleaseText() {
  const { t, i18n } = useTranslation('navigation');
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  return useMemo(() => ({
    labels: (releases: readonly WhatsNewPublication[]) => releaseLabels(releases, t, locale),
    metadata: (releases: readonly WhatsNewPublication[]) => overviewMetadata(releases, t, locale),
  }), [locale, t]);
}
