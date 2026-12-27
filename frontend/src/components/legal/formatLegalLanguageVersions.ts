import type { TFunction } from 'i18next';
import { normalizeLanguageTag } from '../../i18n/languages';

type LegalDocument = 'privacy' | 'terms';

/** Format the separated `languageVersions` section without changing existing wording. */
export function formatLegalLanguageVersions(
  t: TFunction<'home'>,
  language: string,
  document: LegalDocument,
): string {
  const base = normalizeLanguageTag(language) ?? 'de';
  // Legal English texts omit the Oxford comma ("..., Dutch and Swedish").
  const listLocale = base === 'en' ? 'en-GB' : base;
  const rawLanguages = t(`legal.${document}.sections.languageVersions.languages`, { returnObjects: true });
  const languages = Array.isArray(rawLanguages) ? rawLanguages.map(String) : [];
  const formatted = new Intl.ListFormat(listLocale, { style: 'long', type: 'conjunction' }).format(languages);
  const available = t(`legal.${document}.sections.languageVersions.available`, { languages: formatted });
  const rule = t(`legal.${document}.sections.languageVersions.content`);
  return `${available} ${rule}`;
}
