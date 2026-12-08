import {
  GLOBAL_SHORTCUT_HELP_ENTRIES,
  PAGE_SHORTCUT_HELP_GROUPS,
  PALETTE_SHORTCUT_HINT,
  UNIVERSAL_SHORTCUT_HELP_ENTRIES,
  type ShortcutHelpEntry,
} from '../commands/shortcutReference';

export type Translate = (key: string) => string;

export function shortcutEntryHint(entry: ShortcutHelpEntry, t: Translate): string {
  return entry.shortcutHintKey === undefined ? entry.shortcutHint : t(entry.shortcutHintKey);
}

export interface ShortcutReferenceGroup {
  title: string;
  entries: readonly ShortcutHelpEntry[];
}

/** The groups of the manual's shortcut reference, in the order of the in-app overview. */
export function shortcutReferenceGroups(t: Translate): ShortcutReferenceGroup[] {
  return [
    { title: t('commandPalette.contextTitles.global'), entries: GLOBAL_SHORTCUT_HELP_ENTRIES },
    { title: t('commandPalette.universalShortcutsTitle'), entries: UNIVERSAL_SHORTCUT_HELP_ENTRIES },
    ...PAGE_SHORTCUT_HELP_GROUPS.map((group) => ({ title: t(group.titleKey), entries: group.entries })),
  ];
}

/** The shortcut reference as plain text, so the manual search finds its labels and keys. */
export function shortcutReferenceText(t: Translate): string {
  return [
    t('commandPalette.primaryShortcutTitle'),
    PALETTE_SHORTCUT_HINT,
    ...shortcutReferenceGroups(t).flatMap((group) => [
      group.title,
      ...group.entries.map((entry) => `${t(entry.labelKey)} ${shortcutEntryHint(entry, t)}`),
    ]),
  ].join('\n');
}
