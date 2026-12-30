import {
  Divider,
  Dialog,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  Typography,
} from '@mui/material';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CommandPalette } from './CommandPalette';
import { PrimaryShortcutHelpEntry, ShortcutHelpRow, ShortcutHelpSection } from './ShortcutHelpList';
import { loadLanguages } from '../i18n/config';
import { getRunnableCommands, getVisibleCommands } from './commands';
import type { CommandContextTag, CommandSpec, CreateAction } from './types';
import type { ShortcutSpec } from '../hooks/useKeyboardShortcuts';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useTouchOnly } from '../hooks/useTouchOnly';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { useAccountHints } from '../auth/accountHintsContext';
import { CommandContext } from './commandContextShared';
import { useFocusManager } from '../focus/useFocusManager';
import {
  CREATE_SHORTCUT_HINT,
  PAGE_SHORTCUT_HELP_GROUPS,
  PALETTE_SHORTCUT_HINT,
  shortcutLabelValues,
  UNIVERSAL_SHORTCUT_HELP_ENTRIES,
} from './shortcutReference';

const CONTEXT_TITLE_KEYS: Record<CommandContextTag, string> = {
  global: 'commandPalette.contextTitles.global',
  crops: 'commandPalette.contextTitles.crops',
  publicCropLibrary: 'commandPalette.contextTitles.publicCropLibrary',
  locations: 'commandPalette.contextTitles.locations',
  areas: 'commandPalette.contextTitles.areas',
  plans: 'commandPalette.contextTitles.plans',
  calendar: 'commandPalette.contextTitles.calendar',
  seedDemand: 'commandPalette.contextTitles.seedDemand',
  youngPlantDemand: 'commandPalette.contextTitles.youngPlantDemand',
};

const CREATE_SHORTCUT_KEYS = { alt: true, shift: true, key: 'n' } as const;

const getAvailableCreateActions = (actions: CreateAction[]): CreateAction[] => actions
  .filter((action) => !action.hidden && !action.disabled)
  .sort((first, second) => (first.priority ?? 0) - (second.priority ?? 0) || first.label.localeCompare(second.label));

export function CommandProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation(['navigation', 'common']);
  const labelValues = shortcutLabelValues(useMeasurements());
  const { activeRegionId, getRegionShortcutsHelp } = useFocusManager();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Command aliases always include the English ones (keywordList.ts), but only
  // the UI language is loaded at startup: fetch English when the palette opens.
  // Components re-render once it arrives (`bindI18n: 'languageChanged loaded'`).
  useEffect(() => {
    if (paletteOpen) void loadLanguages(['en']).catch(() => undefined);
  }, [paletteOpen]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [createChooserOpen, setCreateChooserOpen] = useState(false);
  const accountHints = useAccountHints();
  const recordHint = accountHints?.record;
  const shortcutHintAvailable = Boolean(accountHints && !accountHints.state.retired.includes('shortcut-discovery'));
  const retireShortcutHint = useCallback((event: 'used' | 'dismissed') => {
    if (shortcutHintAvailable) recordHint?.({ event, hint: 'shortcut-discovery' });
  }, [recordHint, shortcutHintAvailable]);
  const touchOnly = useTouchOnly();
  const [commandsByScope, setCommandsByScope] = useState<Record<string, CommandSpec[]>>({});
  const [createActionsByScope, setCreateActionsByScope] = useState<Record<string, CreateAction[]>>({});
  const [contextTagMap, setContextTagMap] = useState<Record<CommandContextTag, boolean>>({ global: true } as Record<CommandContextTag, boolean>);
  const paletteTriggerRef = useRef<{ element: HTMLElement; url: string } | null>(null);
  const shortcutsHelpTriggerRef = useRef<HTMLElement | null>(null);

  const currentContextTags = useMemo(
    () => Object.entries(contextTagMap).filter(([, active]) => active).map(([tag]) => tag as CommandContextTag),
    [contextTagMap],
  );

  const openPalette = useCallback(() => {
    const focused = document.activeElement;
    paletteTriggerRef.current = focused instanceof HTMLElement ? { element: focused, url: window.location.href } : null;
    setPaletteOpen(true);
  }, []);

  const closePalette = useCallback(() => {
    setPaletteOpen(false);
  }, []);

  useEffect(() => {
    if (paletteOpen) return;
    const trigger = paletteTriggerRef.current;
    paletteTriggerRef.current = null;
    const canRestore = () => {
      const focused = document.activeElement;
      return trigger?.url === window.location.href
        && (!focused || focused === document.body || Boolean(focused.closest('[data-command-palette]')));
    };
    // FocusTrap has released focus. A command may already have focused its own control.
    if (!trigger || !canRestore()) return;
    const { element } = trigger;
    const target = element.isConnected ? element : document.getElementById(element.id);
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
    if (!element.id) return;

    // The canvas may still be loading the same location when the palette closes.
    const observer = new MutationObserver(() => {
      if (!canRestore()) {
        stopWaiting();
        return;
      }
      const replacement = document.getElementById(element.id);
      if (replacement) {
        stopWaiting();
        replacement.focus({ preventScroll: true });
      }
    });
    function stopWaiting() {
      observer.disconnect();
      document.removeEventListener('focusin', cancelOnFocus);
      document.removeEventListener('pointerdown', stopWaiting, true);
    }
    function cancelOnFocus() {
      if (!canRestore()) stopWaiting();
    }
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', cancelOnFocus);
    document.addEventListener('pointerdown', stopWaiting, true);
    return stopWaiting;
  }, [paletteOpen]);

  const openShortcutsHelp = useCallback(() => {
    shortcutsHelpTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHelpOpen(true);
  }, []);

  const closeShortcutsHelp = useCallback(() => {
    setHelpOpen(false);
    shortcutsHelpTriggerRef.current?.focus();
  }, []);

  const registerCommands = useCallback((scope: string, commands: CommandSpec[]) => {
    setCommandsByScope((previous) => ({ ...previous, [scope]: commands }));

    return () => {
      setCommandsByScope((previous) => {
        const nextState = { ...previous };
        delete nextState[scope];
        return nextState;
      });
    };
  }, []);

  const registerCreateActions = useCallback((scope: string, actions: CreateAction[]) => {
    setCreateActionsByScope((previous) => ({ ...previous, [scope]: actions }));

    return () => {
      setCreateActionsByScope((previous) => {
        const nextState = { ...previous };
        delete nextState[scope];
        return nextState;
      });
    };
  }, []);

  const setContextTag = useCallback((tag: CommandContextTag, active: boolean) => {
    setContextTagMap((previous) => {
      if (previous[tag] === active) {
        return previous;
      }

      return {
        ...previous,
        [tag]: active,
      };
    });
  }, []);

  const allCommands = useMemo(() => Object.values(commandsByScope).flat(), [commandsByScope]);
  const activeCreateActions = useMemo(
    () => getAvailableCreateActions(Object.values(createActionsByScope).flat()),
    [createActionsByScope],
  );

  const runPrimaryCreateAction = useCallback(() => {
    if (activeCreateActions.length === 1) {
      activeCreateActions[0].handler();
      return;
    }
    if (activeCreateActions.length > 1) {
      setCreateChooserOpen(true);
    }
  }, [activeCreateActions]);

  const createCommand = useMemo<CommandSpec | null>(() => {
    if (activeCreateActions.length === 0) {
      return null;
    }
    const label = activeCreateActions.length === 1
      ? `${activeCreateActions[0].label} (${CREATE_SHORTCUT_HINT})`
      : `${t('commandPalette.createNew')} (${CREATE_SHORTCUT_HINT})`;
    return {
      id: 'global.createNew',
      label,
      group: 'navigation',
      keywords: ['neu', 'erstellen', 'create', 'new'],
      shortcutHint: CREATE_SHORTCUT_HINT,
      keys: CREATE_SHORTCUT_KEYS,
      contextTags: ['global'],
      isEnabled: () => activeCreateActions.length > 0,
      action: runPrimaryCreateAction,
    };
  }, [activeCreateActions, runPrimaryCreateAction, t]);

  const commandsWithCreateAction = useMemo(
    () => (createCommand ? [createCommand, ...allCommands] : allCommands),
    [allCommands, createCommand],
  );

  const activeCommands = useMemo(() => {
    return getRunnableCommands(
      commandsWithCreateAction.filter((command) => command.contextTags.every((tag) => currentContextTags.includes(tag))),
    );
  }, [commandsWithCreateAction, currentContextTags]);

  const helpCommands = useMemo(
    () => getVisibleCommands(commandsWithCreateAction).filter((command) => (
      command.id !== 'help.openPalette'
      && command.contextTags.some((tag) => currentContextTags.includes(tag))
      && Boolean(command.keys)
      && Boolean(command.shortcutHint?.trim())
    )),
    [commandsWithCreateAction, currentContextTags],
  );

  const shortcutSpecs = useMemo<ShortcutSpec[]>(() => {
    const commandShortcuts: ShortcutSpec[] = activeCommands
      .filter((command): command is CommandSpec & { keys: NonNullable<CommandSpec['keys']> } => Boolean(command.keys))
      .map((command) => ({
        id: command.id,
        title: command.label,
        keys: command.keys,
        contexts: command.contextTags,
        allowRepeat: command.allowRepeat,
        when: () => (command.isVisible?.() ?? true) && (command.isEnabled?.() ?? true)
          && (command.shortcutWhen?.() ?? true),
        action: () => {
          if (command.id === 'help.openPalette') retireShortcutHint('used');
          void command.action();
        },
      }));

    return commandShortcuts;
  }, [activeCommands, retireShortcutHint]);

  useKeyboardShortcuts(shortcutSpecs, !paletteOpen, { currentContexts: currentContextTags });

  const groupedHelpCommands = useMemo(() => {
    const grouped = new Map<CommandContextTag, CommandSpec[]>();

    helpCommands.forEach((command) => {
      const tags = command.contextTags.length > 0 ? command.contextTags : (['global'] as const);
      tags.forEach((tag) => {
        const existing = grouped.get(tag) ?? [];
        grouped.set(tag, [...existing, command]);
      });
    });

    return (Object.keys(CONTEXT_TITLE_KEYS) as CommandContextTag[])
      .map((tag) => ({ tag, title: t(CONTEXT_TITLE_KEYS[tag]), commands: grouped.get(tag) ?? [] }))
      .filter((group) => group.commands.length > 0);
  }, [helpCommands, t]);

  const currentRegionShortcuts = useMemo(
    () => getRegionShortcutsHelp(activeRegionId),
    [activeRegionId, getRegionShortcutsHelp],
  );

  const contextValue = useMemo(
    () => ({
      registerCommands,
      registerCreateActions,
      setContextTag,
      openPalette,
      closePalette,
      openShortcutsHelp,
      closeShortcutsHelp,
      currentContextTags,
      activeCreateActions,
      runPrimaryCreateAction,
    }),
    [
      activeCreateActions,
      closePalette,
      closeShortcutsHelp,
      currentContextTags,
      openPalette,
      openShortcutsHelp,
      registerCommands,
      registerCreateActions,
      runPrimaryCreateAction,
      setContextTag,
    ],
  );

  return (
    <CommandContext.Provider value={contextValue}>
      {children}
      <CommandPalette open={paletteOpen} commands={activeCommands} onClose={closePalette}
        onDismissShortcutHint={shortcutHintAvailable && !touchOnly ? () => retireShortcutHint('dismissed') : undefined} />
      <Dialog open={createChooserOpen} onClose={() => setCreateChooserOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('commandPalette.createNew')}</DialogTitle>
        <DialogContent>
          <List dense>
            {activeCreateActions.map((action) => (
              <ListItemButton
                key={action.id}
                onClick={() => {
                  setCreateChooserOpen(false);
                  action.handler();
                }}
              >
                <ListItemText primary={action.label} secondary={action.shortcut ?? CREATE_SHORTCUT_HINT} />
              </ListItemButton>
            ))}
          </List>
        </DialogContent>
      </Dialog>
      <Dialog open={helpOpen} onClose={closeShortcutsHelp} fullWidth maxWidth="md">
        <DialogTitle>{t('commandPalette.contextualShortcutsTitle')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>
            {t('commandPalette.contextualShortcutsDescription')}
          </Typography>
          <PrimaryShortcutHelpEntry
            title={t('commandPalette.primaryShortcutTitle')}
            description={t('commandPalette.primaryShortcutDescription')}
            shortcutHint={PALETTE_SHORTCUT_HINT}
          />
          <ShortcutHelpSection title={t('commandPalette.universalShortcutsTitle')}>
            {UNIVERSAL_SHORTCUT_HELP_ENTRIES.map((entry, index) => (
              <Fragment key={entry.labelKey}>
                {index > 0 ? <Divider component="li" /> : null}
                <ShortcutHelpRow label={t(entry.labelKey)} shortcutHint={entry.shortcutHint ?? ''} />
              </Fragment>
            ))}
          </ShortcutHelpSection>
          {currentRegionShortcuts.length > 0 && (
            <ShortcutHelpSection title={t('commandPalette.currentRegionShortcutsTitle')}>
              {currentRegionShortcuts.map((shortcut, index) => (
                <Fragment key={`region-${shortcut.key}`}>
                  {index > 0 ? <Divider component="li" /> : null}
                  <ShortcutHelpRow label={shortcut.label} shortcutHint={shortcut.key} />
                </Fragment>
              ))}
            </ShortcutHelpSection>
          )}
          {groupedHelpCommands.map((group) => (
            <ShortcutHelpSection key={group.tag} title={group.title}>
              {group.commands.map((command, index) => (
                <Fragment key={`${group.tag}-${command.id}`}>
                  {index > 0 ? <Divider component="li" /> : null}
                  <ShortcutHelpRow label={command.label} shortcutHint={command.shortcutHint ?? ''} />
                </Fragment>
              ))}
            </ShortcutHelpSection>
          ))}
          <ShortcutHelpSection title={t('commandPalette.allPageShortcutsTitle')}>
            {PAGE_SHORTCUT_HELP_GROUPS.map((group, groupIndex) => (
              <Fragment key={group.titleKey}>
                {groupIndex > 0 ? <Divider component="li" /> : null}
                <ListItem disableGutters sx={{ py: 1, px: 0 }}>
                  <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                    {t(group.titleKey)}
                  </Typography>
                </ListItem>
                {group.entries.map((entry) => (
                  <Fragment key={`${group.titleKey}-${entry.labelKey}`}>
                    <ShortcutHelpRow label={t(entry.labelKey, labelValues)}
                      shortcutHint={entry.shortcutHintKey === undefined ? entry.shortcutHint : t(entry.shortcutHintKey)} />
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </ShortcutHelpSection>
        </DialogContent>
      </Dialog>
    </CommandContext.Provider>
  );
}
