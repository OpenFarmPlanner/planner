import { ACCOUNT_SETTINGS_PATH } from '../components/settings/settingsSearchEntries';
import { getLanguageDisplayName } from '../i18n/languages';

/** Anchor of the moderator section in the account settings (#2923). */
export const MODERATOR_ROLE_ANCHOR = 'moderator-role';

export const MODERATOR_ROLE_SETTINGS_PATH = `${ACCOUNT_SETTINGS_PATH}#${MODERATOR_ROLE_ANCHOR}`;

export function formatModerationLanguages(
  codes: string[] | undefined,
  locale: string | undefined,
): string {
  if (!codes || codes.length === 0) return '';
  return codes.map((code) => getLanguageDisplayName(code, locale ?? 'en')).join(', ');
}
