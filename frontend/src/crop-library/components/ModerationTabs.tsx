import type { ReactNode } from 'react';
import { Box, Stack, Tab, Tabs } from '@mui/material';
import { useTranslation } from '../../i18n';
import type { ModerationTab } from '../moderationTabs';

const tabId = (tab: ModerationTab): string => `moderation-tab-${tab}`;
const panelId = (tab: ModerationTab): string => `moderation-tabpanel-${tab}`;

export interface ModerationTabDefinition {
  value: ModerationTab;
  label: string;
  /** Open work of the tab; nothing is shown without any. */
  count?: number;
}

/** The tab bar of the moderation page; it scrolls sideways on narrow screens. */
export function ModerationTabBar({ tabs, value, onChange }: {
  tabs: ModerationTabDefinition[];
  value: ModerationTab;
  onChange: (tab: ModerationTab) => void;
}) {
  const { t } = useTranslation('crops');
  const prefix = 'library.moderation.tabs';
  return (
    <Box sx={{ borderBottom: 1, borderColor: 'divider', minWidth: 0 }}>
      <Tabs
        value={value}
        onChange={(_event, next: ModerationTab) => onChange(next)}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        aria-label={t(`${prefix}.ariaLabel`)}
      >
        {tabs.map((tab) => (
          <Tab
            key={tab.value}
            value={tab.value}
            id={tabId(tab.value)}
            aria-controls={panelId(tab.value)}
            // A long label wraps on phones, so the chosen tab fits between the scroll arrows.
            sx={{ maxWidth: { xs: 220, sm: 360 } }}
            label={tab.count ? t(`${prefix}.withCount`, { label: tab.label, total: tab.count }) : tab.label}
          />
        ))}
      </Tabs>
    </Box>
  );
}

/** A tab's content, kept mounted while hidden so its filters and search stay. */
export function ModerationTabPanel({ tab, value, children }: {
  tab: ModerationTab;
  value: ModerationTab;
  children: ReactNode;
}) {
  return (
    <div role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)} hidden={tab !== value}>
      <Stack spacing={2.5}>{children}</Stack>
    </div>
  );
}
