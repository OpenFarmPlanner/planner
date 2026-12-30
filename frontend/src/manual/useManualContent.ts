import { useEffect, useMemo, useState } from 'react';
import { shortcutLabelValues } from '../commands/shortcutReference';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { manualChapterKey, type ManualChapterId, type ManualLanguage } from './manualChapters';
import { loadManualChapter, loadManualChapters } from './manualContent';
import { SHORTCUT_REFERENCE_BLOCK } from './manualMarkdown';
import { buildManualSearchIndex, searchManual, type ManualSearchEntry, type ManualSearchHit } from './manualSearch';
import { shortcutReferenceText } from './shortcutReferenceGroups';

export type ManualLoadState<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'error' };

/** A chapter's Markdown in a language, loaded when the chapter or language changes. */
export function useManualChapter(language: ManualLanguage, chapter: ManualChapterId): ManualLoadState<string> {
  const [state, setState] = useState<{ key: string; result: ManualLoadState<string> }>({
    key: '',
    result: { status: 'loading' },
  });
  const key = `${language}/${chapter}`;
  useEffect(() => {
    let active = true;
    loadManualChapter(language, chapter)
      .then((value) => { if (active) setState({ key, result: { status: 'ready', value } }); })
      .catch(() => { if (active) setState({ key, result: { status: 'error' } }); });
    return () => { active = false; };
  }, [chapter, key, language]);
  return state.key === key ? state.result : { status: 'loading' };
}

/**
 * Searches every chapter of the manual in its language. The chapters load on
 * the first query, so reading a chapter downloads only that chapter.
 */
export function useManualSearch(language: ManualLanguage, query: string): ManualLoadState<ManualSearchHit[]> {
  const { t: tHome } = useTranslation('home');
  const { t: tNavigation } = useTranslation('navigation');
  const measurements = useMeasurements();
  const active = query.trim().length > 0;
  const [index, setIndex] = useState<{ language: ManualLanguage; result: ManualLoadState<ManualSearchEntry[]> } | null>(null);
  const indexReady = index?.language === language;
  useEffect(() => {
    if (!active || indexReady) return;
    let current = true;
    loadManualChapters(language)
      .then((chapters) => {
        if (!current) return;
        const entries = buildManualSearchIndex(
          chapters,
          (chapter) => tHome(`manual.chapters.${manualChapterKey(chapter)}.title`),
          (block) => (block === SHORTCUT_REFERENCE_BLOCK ? shortcutReferenceText((key) => tNavigation(key, shortcutLabelValues(measurements))) : ''),
        );
        setIndex({ language, result: { status: 'ready', value: entries } });
      })
      .catch(() => { if (current) setIndex({ language, result: { status: 'error' } }); });
    return () => { current = false; };
  }, [active, indexReady, language, measurements, tHome, tNavigation]);
  return useMemo((): ManualLoadState<ManualSearchHit[]> => {
    if (!indexReady || !index) return { status: 'loading' };
    if (index.result.status !== 'ready') return index.result;
    return { status: 'ready', value: searchManual(index.result.value, query) };
  }, [index, indexReady, query]);
}
