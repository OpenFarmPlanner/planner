import { MANUAL_CHAPTER_IDS, type ManualChapterId, type ManualLanguage } from './manualChapters';

/** Each chapter's Markdown, loaded on demand so a language only downloads its own texts. */
const CHAPTER_LOADERS = import.meta.glob<string>('./content/*/*.md', { query: '?raw', import: 'default' });

function loaderPath(language: ManualLanguage, chapter: ManualChapterId): string {
  return `./content/${language}/${chapter}.md`;
}

export async function loadManualChapter(language: ManualLanguage, chapter: ManualChapterId): Promise<string> {
  const load = CHAPTER_LOADERS[loaderPath(language, chapter)];
  if (!load) {
    throw new Error(`The manual has no "${chapter}" chapter in "${language}".`);
  }
  return load();
}

export async function loadManualChapters(language: ManualLanguage): Promise<Record<ManualChapterId, string>> {
  const texts = await Promise.all(MANUAL_CHAPTER_IDS.map((chapter) => loadManualChapter(language, chapter)));
  return Object.fromEntries(MANUAL_CHAPTER_IDS.map((chapter, index) => [chapter, texts[index]])) as Record<
    ManualChapterId,
    string
  >;
}
