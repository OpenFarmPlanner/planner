import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from '../i18n';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import type { WhatsNewPublication } from './types';

const DAY: Intl.DateTimeFormatOptions = { dateStyle: 'long' };
/** Ever finer dates, used only for publications whose coarser label is shared. */
const LABEL_PRECISIONS: readonly Intl.DateTimeFormatOptions[] = [
  DAY,
  { dateStyle: 'long', timeStyle: 'short' },
  { dateStyle: 'long', timeStyle: 'medium' },
];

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
 * same day) also show the time, with seconds if the minute is shared too,
 * and are numbered in activation order if even the second is shared, so
 * separate sections never look duplicated.
 */
export function releaseLabels(
  releases: readonly WhatsNewPublication[], t: NavigationT, locale: string,
): Map<number, string> {
  const label = (release: WhatsNewPublication, options: Intl.DateTimeFormatOptions) => releaseLine(
    t, locale, release.version ? [release.version] : [],
    new Intl.DateTimeFormat(locale, options).format(new Date(release.date)),
  );
  const labels = new Map<number, string>();
  let ambiguous = [...releases];
  LABEL_PRECISIONS.forEach(options => {
    const texts = ambiguous.map(release => label(release, options));
    ambiguous = ambiguous.filter((release, index) => {
      if (texts.indexOf(texts[index]) !== texts.lastIndexOf(texts[index])) return true;
      labels.set(release.id, texts[index]);
      return false;
    });
  });
  const finest = LABEL_PRECISIONS[LABEL_PRECISIONS.length - 1];
  const positions = new Map<string, number>();
  [...ambiguous]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.id - b.id)
    .forEach(release => {
      const text = label(release, finest);
      const position = (positions.get(text) ?? 0) + 1;
      positions.set(text, position);
      labels.set(release.id, t('whatsNew.releaseOccurrence', { label: text, position }));
    });
  return new Map(releases.map(release => [release.id, labels.get(release.id) ?? '']));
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
