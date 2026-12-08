import { useTranslation } from '../i18n';
import { FALLBACK_LANGUAGE, normalizeLanguageTag } from '../i18n/languages';
import { manualChapterPath, type ManualChapterId } from './manualChapters';

/**
 * The address of a manual chapter in the language the app is shown in, for a
 * plain link that opens a new tab: in-app help needs no router context for it.
 */
export function useManualChapterHref(chapter: ManualChapterId): string {
  const { i18n } = useTranslation();
  const language = normalizeLanguageTag(i18n.resolvedLanguage ?? i18n.language) ?? FALLBACK_LANGUAGE;
  return `${import.meta.env.BASE_URL.replace(/\/$/, '')}${manualChapterPath(chapter, language)}`;
}
