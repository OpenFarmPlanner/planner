import { isSupportedLanguage, type SupportedLanguage } from '../i18n/languages';
import type { WhatsNewArea, WhatsNewAreaText, WhatsNewCategory, WhatsNewEntry, WhatsNewText } from './types';

export const WHATS_NEW_CATEGORIES: readonly WhatsNewCategory[] = ['new', 'improved', 'fixed'];

export function whatsNewLanguage(language: string | undefined): SupportedLanguage {
  const base = language?.split('-')[0];
  return isSupportedLanguage(base) ? base : 'de';
}

/** The feed includes available translations. The German reference text is the safety net. */
export function entryText(entry: WhatsNewEntry, language: SupportedLanguage): WhatsNewText {
  return entry.text[language] ?? entry.text.de ?? Object.values(entry.text)[0] ?? { summary: '', details: null };
}

export function detailParagraphs(details: string | null): string[] {
  return details ? details.split('\n\n') : [];
}

export function areaText(area: WhatsNewArea, language: SupportedLanguage): WhatsNewAreaText {
  return area[language] ?? area.de ?? Object.values(area)[0] ?? { label: '', text: '' };
}
