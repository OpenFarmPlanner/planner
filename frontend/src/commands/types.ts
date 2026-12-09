import type { ShortcutKeyBinding } from '../hooks/useKeyboardShortcuts';

export type CommandContextTag =
  | 'global'
  | 'crops'
  | 'publicCropLibrary'
  | 'locations'
  | 'areas'
  | 'plans'
  | 'calendar'
  | 'seedDemand'
  | 'youngPlantDemand';

export type CommandGroup = 'project' | 'account' | 'navigation' | 'help' | 'settings' | 'documentation';

export interface CreateAction {
  id: string;
  label: string;
  shortcut?: string;
  tooltipOnIconOnly?: boolean;
  priority?: number;
  disabled?: boolean;
  hidden?: boolean;
  handler: () => void;
}

export interface CommandSpec {
  id: string;
  label: string;
  /** Where the result leads, shown under the label in the global search. */
  subtitle?: string;
  keywords: string[];
  group: CommandGroup;
  /** Listed only for a query, so the unfiltered global search stays a short list of actions. */
  searchOnly?: boolean;
  /** The action opens a page in a new browser tab. */
  opensInNewTab?: boolean;
  shortcutHint?: string;
  keys?: ShortcutKeyBinding;
  allowRepeat?: boolean;
  /** Keyboard-only focus or gesture guard. The action search has its own focus. */
  shortcutWhen?: () => boolean;
  contextTags: CommandContextTag[];
  isVisible?: () => boolean;
  isEnabled?: () => boolean;
  action: () => void | Promise<void>;
}
