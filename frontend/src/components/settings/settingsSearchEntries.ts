/**
 * The individual account and project settings that the global search finds
 * (#2369). Pure data: the settings pages own the sections, this list only
 * names which of their sections hold a setting and when the setting exists.
 */

import { supportsRegionalCropNames } from '../../i18n/languages';

export const ACCOUNT_SETTINGS_PATH = '/app/account-settings';
export const PROJECT_SETTINGS_PATH = '/app/project-settings';

/** Section ids of the account settings page, as `AccountSettingsPage` renders them. */
export type AccountSettingsSectionId =
  | 'profile'
  | 'language'
  | 'security'
  | 'api-access'
  | 'privacy'
  | 'hints'
  | 'whats-new'
  | 'developer'
  | 'delete-account';

/** Section ids of the project settings page, as `ProjectSettingsPage` renders them. */
export type ProjectSettingsSectionId =
  | 'general'
  | 'season-pattern'
  | 'scheduling'
  | 'members'
  | 'project-export'
  | 'delete-project';

/**
 * Router state that asks the settings page to move focus to the section it
 * scrolls to. Plain anchor links in the section navigation do not set it.
 */
export const FOCUS_SETTINGS_SECTION_STATE = 'focusSettingsSection';

export interface SettingsSearchContext {
  hasActiveProject: boolean;
  isProjectAdmin: boolean;
  isSuperuser: boolean;
  isGuestDemoSession: boolean;
  isDevelopment: boolean;
  uiLanguage: string;
}

interface SettingsSearchEntryBase {
  /** Stable id; also the key of the entry's aliases under `navigation:globalSearch.keywords`. */
  id: string;
  /** Namespaced i18n key of the setting's visible label on its page. */
  labelKey: string;
  isAvailable?: (context: SettingsSearchContext) => boolean;
}

export type SettingsSearchEntry =
  | (SettingsSearchEntryBase & { page: 'account'; section: AccountSettingsSectionId })
  | (SettingsSearchEntryBase & { page: 'project'; section: ProjectSettingsSectionId });

export const ACCOUNT_SECTION_LABEL_KEYS: Readonly<Record<AccountSettingsSectionId, string>> = {
  profile: 'account:sections.profile',
  language: 'account:sections.language',
  security: 'account:sections.security',
  'api-access': 'account:sections.apiAccess',
  privacy: 'account:sections.privacy',
  hints: 'account:hints.title',
  'whats-new': 'account:whatsNew.title',
  developer: 'account:developer.title',
  'delete-account': 'account:sections.deleteAccount',
};

export const PROJECT_SECTION_LABEL_KEYS: Readonly<Record<ProjectSettingsSectionId, string>> = {
  general: 'projectInvitations:general.title',
  'season-pattern': 'navigation:seasonPattern.title',
  scheduling: 'projectInvitations:scheduling.title',
  members: 'projectInvitations:membersSectionTitle',
  'project-export': 'crops:export.submit',
  'delete-project': 'projectInvitations:projectDelete.title',
};

// The guest demo has no real account: the backend rejects every account
// change, so settings that only exist to change the account are not offered.
const realAccountOnly = ({ isGuestDemoSession }: SettingsSearchContext): boolean => !isGuestDemoSession;

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  { id: 'displayName', page: 'account', section: 'profile', labelKey: 'account:displayName', isAvailable: realAccountOnly },
  { id: 'publicProfile', page: 'account', section: 'profile', labelKey: 'account:sections.publicProfile', isAvailable: realAccountOnly },
  { id: 'moderatorRequest', page: 'account', section: 'profile', labelKey: 'account:moderatorRequest.title', isAvailable: realAccountOnly },
  { id: 'language', page: 'account', section: 'language', labelKey: 'account:sections.language' },
  { id: 'email', page: 'account', section: 'security', labelKey: 'account:security.changeEmailTitle', isAvailable: realAccountOnly },
  { id: 'password', page: 'account', section: 'security', labelKey: 'account:security.changePasswordTitle', isAvailable: realAccountOnly },
  { id: 'loginMethods', page: 'account', section: 'security', labelKey: 'account:loginMethods.title', isAvailable: realAccountOnly },
  { id: 'apiTokens', page: 'account', section: 'api-access', labelKey: 'account:apiTokens.title', isAvailable: realAccountOnly },
  {
    id: 'cropLibraryToken',
    page: 'account',
    section: 'api-access',
    labelKey: 'account:cropLibraryToken.title',
    isAvailable: (context) => context.isSuperuser && realAccountOnly(context),
  },
  { id: 'dataExport', page: 'account', section: 'privacy', labelKey: 'account:dataExport.downloadButton', isAvailable: realAccountOnly },
  { id: 'hints', page: 'account', section: 'hints', labelKey: 'account:hints.title' },
  { id: 'whatsNew', page: 'account', section: 'whats-new', labelKey: 'account:whatsNew.title' },
  {
    id: 'developer',
    page: 'account',
    section: 'developer',
    labelKey: 'account:developer.title',
    isAvailable: ({ isDevelopment }) => isDevelopment,
  },
  { id: 'deleteAccount', page: 'account', section: 'delete-account', labelKey: 'account:sections.deleteAccount', isAvailable: realAccountOnly },
  { id: 'projectName', page: 'project', section: 'general', labelKey: 'projectInvitations:currentProjectLabel' },
  {
    id: 'region',
    page: 'project',
    section: 'general',
    labelKey: 'projectInvitations:projectRegion.label',
    isAvailable: ({ uiLanguage }) => supportsRegionalCropNames(uiLanguage),
  },
  { id: 'currency', page: 'project', section: 'general', labelKey: 'projectInvitations:projectCurrency.label' },
  { id: 'units', page: 'project', section: 'general', labelKey: 'projectInvitations:projectUnits.label' },
  { id: 'bedDefaults', page: 'project', section: 'general', labelKey: 'projectInvitations:bedDefaults.title' },
  { id: 'seasonPattern', page: 'project', section: 'season-pattern', labelKey: 'navigation:seasonPattern.title' },
  { id: 'scheduling', page: 'project', section: 'scheduling', labelKey: 'projectInvitations:scheduling.title' },
  { id: 'succession', page: 'project', section: 'scheduling', labelKey: 'projectInvitations:scheduling.allowSuccession' },
  {
    id: 'confirmCropLibraryChanges',
    page: 'project',
    section: 'scheduling',
    labelKey: 'projectInvitations:cropLibrary.confirmChanges',
  },
  { id: 'members', page: 'project', section: 'members', labelKey: 'projectInvitations:membersSectionTitle' },
  { id: 'projectExport', page: 'project', section: 'project-export', labelKey: 'crops:export.submit' },
  {
    id: 'deleteProject',
    page: 'project',
    section: 'delete-project',
    labelKey: 'projectInvitations:projectDelete.title',
    isAvailable: ({ isProjectAdmin, isGuestDemoSession }) => isProjectAdmin && !isGuestDemoSession,
  },
];

/** The settings that exist for this user, project and session. */
export function availableSettingsSearchEntries(
  context: SettingsSearchContext,
  entries: readonly SettingsSearchEntry[] = SETTINGS_SEARCH_ENTRIES,
): SettingsSearchEntry[] {
  return entries.filter((entry) => (entry.page !== 'project' || context.hasActiveProject)
    && (entry.isAvailable?.(context) ?? true));
}

export function settingsSearchEntryPath(entry: SettingsSearchEntry): string {
  const page = entry.page === 'account' ? ACCOUNT_SETTINGS_PATH : PROJECT_SETTINGS_PATH;
  return `${page}#${entry.section}`;
}

export function settingsSectionLabelKey(entry: SettingsSearchEntry): string {
  return entry.page === 'account' ? ACCOUNT_SECTION_LABEL_KEYS[entry.section] : PROJECT_SECTION_LABEL_KEYS[entry.section];
}
