import type { TFunction } from 'i18next';
import { API_DOCS_URL, API_IMPORT_GUIDE_URL, CROP_LIBRARY_TOKEN_DOCS_URL } from '../api/apiDocsUrl';
import {
  FOCUS_SETTINGS_SECTION_STATE,
  availableSettingsSearchEntries,
  settingsSearchEntryPath,
  settingsSectionLabelKey,
  type SettingsSearchContext,
} from '../components/settings/settingsSearchEntries';
import { manualChapterPath, type ManualLanguage } from '../manual/manualChapters';
import type { ManualSearchHit } from '../manual/manualSearch';
import { keywordList } from './keywordList';
import type { CommandSpec } from './types';

/** Separator of a result's location path ("Account settings › API access"). */
export const GLOBAL_SEARCH_PATH_SEPARATOR = ' › ';

/** How many manual sections the global search lists at most. */
export const GLOBAL_SEARCH_MANUAL_LIMIT = 5;

export function openInNewTab(href: string): void {
  window.open(href, '_blank', 'noopener,noreferrer');
}

interface SettingsSearchCommandOptions {
  t: TFunction;
  context: SettingsSearchContext;
  onNavigate: (path: string, state: Record<string, unknown>) => void;
}

/** One search-only result per setting this user can reach, leading to its section. */
export function createSettingsSearchCommands({ t, context, onNavigate }: SettingsSearchCommandOptions): CommandSpec[] {
  return availableSettingsSearchEntries(context).map((entry) => {
    const label = t(entry.labelKey);
    const sectionLabel = t(settingsSectionLabelKey(entry));
    const pageLabel = t(entry.page === 'account' ? 'navigation:accountSettings' : 'navigation:project.settings');
    return {
      id: `settings.${entry.page}.${entry.id}`,
      label,
      subtitle: label === sectionLabel ? pageLabel : `${pageLabel}${GLOBAL_SEARCH_PATH_SEPARATOR}${sectionLabel}`,
      keywords: keywordList(t, `navigation:globalSearch.keywords.${entry.id}`),
      group: 'settings',
      searchOnly: true,
      contextTags: ['global'],
      action: () => onNavigate(settingsSearchEntryPath(entry), { [FOCUS_SETTINGS_SECTION_STATE]: true }),
    };
  });
}

interface DocumentationCommandOptions {
  t: TFunction;
  isSuperuser: boolean;
  openExternal?: (href: string) => void;
}

/** Entry points into the developer documentation, which is published in English. */
export function createDocumentationCommands({
  t,
  isSuperuser,
  openExternal = openInNewTab,
}: DocumentationCommandOptions): CommandSpec[] {
  const subtitle = t('navigation:globalSearch.docs.subtitle');
  const documents = [
    { id: 'apiReference', labelKey: 'account:apiTokens.docsLink', href: API_DOCS_URL },
    { id: 'apiImport', labelKey: 'navigation:globalSearch.docs.apiImport', href: API_IMPORT_GUIDE_URL },
    ...(isSuperuser
      ? [{ id: 'cropLibraryTokenDocs', labelKey: 'account:cropLibraryToken.title', href: CROP_LIBRARY_TOKEN_DOCS_URL }]
      : []),
  ];
  return documents.map(({ id, labelKey, href }) => ({
    id: `documentation.${id}`,
    label: t(labelKey),
    subtitle,
    keywords: keywordList(t, `navigation:globalSearch.keywords.${id}`),
    group: 'documentation',
    searchOnly: true,
    opensInNewTab: true,
    contextTags: ['global'],
    action: () => openExternal(href),
  }));
}

interface ManualSearchCommandOptions {
  hits: readonly ManualSearchHit[];
  language: ManualLanguage;
  manualLabel: string;
  baseUrl?: string;
  openExternal?: (href: string) => void;
}

/**
 * Manual sections found by the shared manual index (#2346). They open in a
 * new tab like every other in-app link to the manual.
 */
export function createManualSearchCommands({
  hits,
  language,
  manualLabel,
  baseUrl = import.meta.env.BASE_URL,
  openExternal = openInNewTab,
}: ManualSearchCommandOptions): CommandSpec[] {
  const base = baseUrl.replace(/\/$/, '');
  return hits.slice(0, GLOBAL_SEARCH_MANUAL_LIMIT).map(({ entry }) => {
    const anchor = entry.anchor ? `#${entry.anchor}` : '';
    return {
      id: `documentation.manual.${entry.chapter}${anchor}`,
      label: entry.heading ?? entry.chapterTitle,
      subtitle: entry.heading && entry.chapterTitle !== manualLabel
        ? `${manualLabel}${GLOBAL_SEARCH_PATH_SEPARATOR}${entry.chapterTitle}`
        : manualLabel,
      // The manual index already matched the query on title, heading and text.
      keywords: [entry.chapterTitle, entry.text],
      group: 'documentation',
      searchOnly: true,
      opensInNewTab: true,
      contextTags: ['global'],
      action: () => openExternal(`${base}${manualChapterPath(entry.chapter, language)}${anchor}`),
    };
  });
}
