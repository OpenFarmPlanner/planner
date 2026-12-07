import { Box, List, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { Fragment, useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { groupNavigationItems, type MainNavigationGroup } from './mainNavigation';
import { getNavigationGroupHeadingSx, getNavigationGroupSx } from './navigationStyles';

interface NavigationSectionsProps<Item extends { to: string; group?: MainNavigationGroup }> {
  items: readonly Item[];
  /** Renders one leaf as a list item. */
  renderItem: (item: Item) => ReactNode;
  mobile?: boolean;
  /** Collapsed desktop sidebar: the headings only name their lists for assistive technology. */
  collapsed?: boolean;
}

/**
 * The main navigation's sections (#2337) inside the sidebar or drawer list:
 * standalone leaves first, then each group as a list named by its heading.
 * Headings are plain text, never links, toggles or focus stops.
 */
export function NavigationSections<Item extends { to: string; group?: MainNavigationGroup }>({
  items,
  renderItem,
  mobile = false,
  collapsed = false,
}: NavigationSectionsProps<Item>) {
  const { t } = useTranslation('navigation');
  const idPrefix = useId();

  return (
    <>
      {groupNavigationItems(items).map((section) => {
        if (!section.group) {
          return <Fragment key="standalone">{section.items.map(renderItem)}</Fragment>;
        }
        const headingId = `${idPrefix}-${section.group}`;
        return (
          <Box component="li" key={section.group} sx={getNavigationGroupSx(mobile, collapsed)}>
            <Typography id={headingId} component="div" sx={collapsed ? visuallyHidden : getNavigationGroupHeadingSx(mobile)}>
              {t(`groups.${section.group}`)}
            </Typography>
            <List disablePadding aria-labelledby={headingId}>
              {section.items.map(renderItem)}
            </List>
          </Box>
        );
      })}
    </>
  );
}
