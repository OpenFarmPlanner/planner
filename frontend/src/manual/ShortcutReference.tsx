import { Divider } from '@mui/material';
import { Fragment, type ReactElement } from 'react';
import { PALETTE_SHORTCUT_HINT, shortcutLabelValues } from '../commands/shortcutReference';
import { PrimaryShortcutHelpEntry, ShortcutHelpRow, ShortcutHelpSection } from '../commands/ShortcutHelpList';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { shortcutEntryHint, shortcutReferenceGroups } from './shortcutReferenceGroups';

/**
 * The manual's shortcut chapter: the same lists as the in-app shortcut
 * overview (`?`), without the parts that depend on the open page.
 */
export function ShortcutReference(): ReactElement {
  const { t } = useTranslation('navigation');
  const labelValues = shortcutLabelValues(useMeasurements());
  return (
    <>
      <PrimaryShortcutHelpEntry
        title={t('commandPalette.primaryShortcutTitle')}
        description={t('commandPalette.primaryShortcutDescription')}
        shortcutHint={PALETTE_SHORTCUT_HINT}
      />
      {shortcutReferenceGroups(t).map((group) => (
        <ShortcutHelpSection key={group.title} title={group.title}>
          {group.entries.map((entry, index) => (
            <Fragment key={entry.labelKey}>
              {index > 0 ? <Divider component="li" /> : null}
              <ShortcutHelpRow label={t(entry.labelKey, labelValues)} shortcutHint={shortcutEntryHint(entry, t)} />
            </Fragment>
          ))}
        </ShortcutHelpSection>
      ))}
    </>
  );
}
