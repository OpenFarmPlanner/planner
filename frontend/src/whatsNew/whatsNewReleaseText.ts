import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from '../i18n';
import { formatCalendarDate, formatCalendarRange, formatDateTime, TIME_WITH_SECONDS } from '../utils/dateFormat';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import type { WhatsNewPublication } from './types';

type FormatDate = (date: string, language: string) => string;

const DAY: FormatDate = (date, language) => formatCalendarDate(date, { language });
/** Ever finer dates, used only for publications whose coarser label is shared. */
const LABEL_PRECISIONS: readonly FormatDate[] = [
  DAY,
  (date, language) => formatDateTime(date, undefined, { language }),
  (date, language) => formatDateTime(date, TIME_WITH_SECONDS, { language }),
];

type NavigationT = TFunction<'navigation'>;

function releaseLine(t: NavigationT, language: string, versions: string[], date: string): string {
  if (versions.length === 0) return date;
  return t('whatsNew.releaseMeta', {
    count: versions.length,
    versions: new Intl.ListFormat(resolveLocaleFromLanguage(language), { type: 'conjunction' }).format(versions),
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
  releases: readonly WhatsNewPublication[], t: NavigationT, language: string,
): Map<number, string> {
  const label = (release: WhatsNewPublication, format: FormatDate) => releaseLine(
    t, language, release.version ? [release.version] : [], format(release.date, language),
  );
  const labels = new Map<number, string>();
  let ambiguous = [...releases];
  LABEL_PRECISIONS.forEach(format => {
    const texts = ambiguous.map(release => label(release, format));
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

export interface WhatsNewReleaseHeading {
  /** Primary localized publication date (refined with time/seconds/occurrence only when needed). */
  date: string;
  /** Secondary short version label (e.g. "v1.348.0"), or null when absent. */
  version: string | null;
}

/**
 * Date-first headings for the history dialog: the localized activation date is
 * primary and the version (`vX.Y.Z`) is secondary. Disambiguation precision
 * escalates (time -> seconds -> occurrence) whenever two publications with the
 * same version would share the same heading.
 */
export function releaseHeadings(
  releases: readonly WhatsNewPublication[], t: NavigationT, language: string,
): Map<number, WhatsNewReleaseHeading> {
  const versionLabel = (version: string) => (version ? t('whatsNew.versionShort', { version }) : null);
  const disambiguationKey = (release: WhatsNewPublication, dateText: string) =>
    `${release.version}\0${dateText}`;

  const resolved = new Map<number, WhatsNewReleaseHeading>();
  let ambiguous = [...releases];
  LABEL_PRECISIONS.forEach(format => {
    const pairs = ambiguous.map(release => {
      const dateText = format(release.date, language);
      return { release, dateText, key: disambiguationKey(release, dateText) };
    });
    const keys = pairs.map(pair => pair.key);
    ambiguous = pairs.filter(pair => {
      if (keys.indexOf(pair.key) !== keys.lastIndexOf(pair.key)) return true;
      resolved.set(pair.release.id, { date: pair.dateText, version: versionLabel(pair.release.version) });
      return false;
    }).map(pair => pair.release);
  });

  const finest = LABEL_PRECISIONS[LABEL_PRECISIONS.length - 1];
  const positions = new Map<string, number>();
  [...ambiguous]
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.id - b.id)
    .forEach(release => {
      const dateText = finest(release.date, language);
      const key = disambiguationKey(release, dateText);
      const position = (positions.get(key) ?? 0) + 1;
      positions.set(key, position);
      resolved.set(release.id, {
        date: t('whatsNew.releaseOccurrence', { label: dateText, position }),
        version: versionLabel(release.version),
      });
    });

  return new Map(releases.map(release => [
    release.id,
    resolved.get(release.id) ?? { date: '', version: versionLabel(release.version) },
  ]));
}

/**
 * The overview's metadata line: each represented version once, in
 * publication order and never as a range (hotfixes keep their version and a
 * rollback can go back), followed by the publication date or date range.
 */
export function overviewMetadata(
  releases: readonly WhatsNewPublication[], t: NavigationT, language: string,
): string | null {
  if (releases.length === 0) return null;
  const chronological = [...releases].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const versions = [...new Set(chronological.map(release => release.version).filter(Boolean))];
  const dates = formatCalendarRange(chronological[0].date, chronological[chronological.length - 1].date, { language });
  return releaseLine(t, language, versions, dates);
}

/** Release labels in the active UI language; a language switch only re-renders them. */
export function useWhatsNewReleaseText() {
  const { t, i18n } = useTranslation('navigation');
  const language = i18n.resolvedLanguage ?? i18n.language;
  return useMemo(() => ({
    labels: (releases: readonly WhatsNewPublication[]) => releaseLabels(releases, t, language),
    headings: (releases: readonly WhatsNewPublication[]) => releaseHeadings(releases, t, language),
    metadata: (releases: readonly WhatsNewPublication[]) => overviewMetadata(releases, t, language),
  }), [language, t]);
}
