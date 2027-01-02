/**
 * The static part of the keyboard shortcut reference: the shortcuts every page
 * shares and the shortcuts of each page. The shortcut overview (`?`) and the
 * user manual's shortcut chapter render the same lists, so they never drift.
 * Labels are `navigation` namespace keys.
 */

import type { Measurements } from '../utils/measurements';
import { metreGrid } from '../utils/metreGrid';

export const CREATE_SHORTCUT_HINT = 'Alt+Shift+N';

/** The action search, the primary entry point to every command. */
export const PALETTE_SHORTCUT_HINT = 'Ctrl+K / Alt+K';
export const PAGE_HELP_SHORTCUT_HINT = 'Alt+H';
export const SHORTCUTS_HELP_HINT = '?';
export const NEXT_PAGE_SHORTCUT_HINT = 'Ctrl+Shift+↓';
export const PREVIOUS_PAGE_SHORTCUT_HINT = 'Ctrl+Shift+↑';
export const TOGGLE_SIDEBAR_SHORTCUT_HINT = 'Ctrl+B';
export const VERSION_HISTORY_SHORTCUT_HINT = 'Alt+V';

/** The placeholders of the labels: the larger step of the arrow keys in Graphic. */
export const shortcutLabelValues = (measurements: Measurements) => ({
  step: measurements.text(metreGrid(measurements.system).nudge.large, 'length'),
});

/** A literal key combination, or a localized gesture such as a mouse drag. */
export type ShortcutHelpEntry = { labelKey: string } & (
  | { shortcutHint: string; shortcutHintKey?: never }
  | { shortcutHintKey: string; shortcutHint?: never }
);

export type PageShortcutHelpGroup = {
  titleKey: string;
  entries: ShortcutHelpEntry[];
};

export const PAGE_SHORTCUT_HELP_GROUPS: readonly PageShortcutHelpGroup[] = [
  {
    titleKey: 'commandPalette.allPageShortcuts.crops.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.crops.create', shortcutHint: CREATE_SHORTCUT_HINT },
      { labelKey: 'commandPalette.allPageShortcuts.crops.search', shortcutHint: '/' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.edit', shortcutHint: 'Alt+E' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.delete', shortcutHint: 'Alt+Shift+D' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.exportCurrent', shortcutHint: 'Alt+J' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.exportAll', shortcutHint: 'Alt+Shift+J' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.import', shortcutHint: 'Alt+I' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.createPlan', shortcutHint: 'Alt+P' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.previous', shortcutHint: 'Alt+Shift+←' },
      { labelKey: 'commandPalette.allPageShortcuts.crops.next', shortcutHint: 'Alt+Shift+→' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.publicCropLibrary.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.publicCropLibrary.search', shortcutHint: '/' },
      { labelKey: 'commandPalette.allPageShortcuts.publicCropLibrary.edit', shortcutHint: 'Alt+E' },
      { labelKey: 'commandPalette.allPageShortcuts.publicCropLibrary.import', shortcutHint: 'Alt+I' },
      { labelKey: 'commandPalette.allPageShortcuts.publicCropLibrary.previous', shortcutHint: 'Alt+Shift+←' },
      { labelKey: 'commandPalette.allPageShortcuts.publicCropLibrary.next', shortcutHint: 'Alt+Shift+→' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.areas.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.areas.create', shortcutHint: CREATE_SHORTCUT_HINT },
      { labelKey: 'commandPalette.allPageShortcuts.areas.focusTable', shortcutHint: 'Alt+T' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.createFromSelection', shortcutHint: 'Einfg' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.delete', shortcutHint: 'Entf' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.showList', shortcutHint: 'L' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.showGraphical', shortcutHint: 'G' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.toggleGraphicalEdit', shortcutHint: 'Alt+E' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.selectAllOfKind', shortcutHint: 'Ctrl+A' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.multipleSelection', shortcutHint: 'Shift / Ctrl / ⌘' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.moveSelection', shortcutHint: '←/→/↑/↓' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.selectionBox', shortcutHintKey: 'commandPalette.allPageShortcuts.areas.selectionBoxGesture' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.pan', shortcutHintKey: 'commandPalette.allPageShortcuts.areas.panGesture' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.panKeyboard', shortcutHint: 'Ctrl/⌘+←/→/↑/↓' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.handTool', shortcutHint: 'H' },
      { labelKey: 'commandPalette.allPageShortcuts.areas.duplicateSelection', shortcutHint: 'Ctrl+D' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.plans.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.plans.create', shortcutHint: CREATE_SHORTCUT_HINT },
      { labelKey: 'commandPalette.allPageShortcuts.plans.search', shortcutHint: '/' },
      { labelKey: 'commandPalette.allPageShortcuts.plans.edit', shortcutHint: 'Alt+E' },
      { labelKey: 'commandPalette.allPageShortcuts.plans.delete', shortcutHint: 'Entf' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.calendar.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.calendar.today', shortcutHint: 'T' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.previousPeriod', shortcutHint: '←' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.nextPeriod', shortcutHint: '→' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.previousLargePeriod', shortcutHint: 'Shift+←' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.nextLargePeriod', shortcutHint: 'Shift+→' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.dayView', shortcutHint: '1' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.weekView', shortcutHint: '2' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.monthView', shortcutHint: '3' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.quarterView', shortcutHint: '4' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.yearView', shortcutHint: '5' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.search', shortcutHint: '/' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.showOccupancy', shortcutHint: 'F' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.showSeedlings', shortcutHint: 'A' },
      { labelKey: 'commandPalette.allPageShortcuts.calendar.toggleEdit', shortcutHint: 'Alt+E / Z' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.locations.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.locations.create', shortcutHint: CREATE_SHORTCUT_HINT },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.seedDemand.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.seedDemand.search', shortcutHint: '/' },
    ],
  },
  {
    titleKey: 'commandPalette.allPageShortcuts.suppliers.title',
    entries: [
      { labelKey: 'commandPalette.allPageShortcuts.suppliers.create', shortcutHint: CREATE_SHORTCUT_HINT },
    ],
  },
];

/** Focus and dialog keys that work on every page. */
export const UNIVERSAL_SHORTCUT_HELP_ENTRIES: readonly ShortcutHelpEntry[] = [
  { labelKey: 'commandPalette.universalShortcuts.nextRegion', shortcutHint: 'F6' },
  { labelKey: 'commandPalette.universalShortcuts.previousRegion', shortcutHint: 'Shift+F6' },
  { labelKey: 'commandPalette.universalShortcuts.nextControl', shortcutHint: 'Tab / Shift+Tab' },
  { labelKey: 'commandPalette.universalShortcuts.closeDialog', shortcutHint: 'Esc' },
  { labelKey: 'commandPalette.universalShortcuts.saveRow', shortcutHint: 'Ctrl+Enter' },
];

/**
 * The app-wide commands with a shortcut (`createRootCommands`), with their
 * palette labels; the action search itself is the primary entry above them.
 */
export const GLOBAL_SHORTCUT_HELP_ENTRIES: readonly ShortcutHelpEntry[] = [
  { labelKey: 'commandPalette.commands.openPageHelp', shortcutHint: PAGE_HELP_SHORTCUT_HINT },
  { labelKey: 'commandPalette.commands.openShortcutsHelp', shortcutHint: SHORTCUTS_HELP_HINT },
  { labelKey: 'commandPalette.commands.nextPage', shortcutHint: NEXT_PAGE_SHORTCUT_HINT },
  { labelKey: 'commandPalette.commands.previousPage', shortcutHint: PREVIOUS_PAGE_SHORTCUT_HINT },
  { labelKey: 'commandPalette.commands.toggleSidebar', shortcutHint: TOGGLE_SIDEBAR_SHORTCUT_HINT },
  { labelKey: 'commandPalette.commands.openVersionHistory', shortcutHint: VERSION_HISTORY_SHORTCUT_HINT },
];

/** A shortcut hint split into its alternatives ("Alt+E / Z" → ["Alt+E", "Z"]). */
export function getShortcutParts(shortcutHint: string): string[] {
  return shortcutHint.split('/').map((part) => part.trim()).filter(Boolean);
}
