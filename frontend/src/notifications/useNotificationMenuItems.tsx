import { useMemo, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Box, ListItemIcon, ListItemText, MenuItem } from '@mui/material';
import NotificationsNoneOutlinedIcon from '@mui/icons-material/NotificationsNoneOutlined';
import { useTranslation } from '../i18n';
import { ACTION_MENU_ICON_PROPS, ACTION_MENU_ITEM_ICON_SX } from '../navigation/topbarMenuStyles';
import { getNotificationHistoryRoute } from './notificationDisplay';
import type { NotificationsController } from './useNotifications';

const BADGE_CAP = 99;

/**
 * The notifications entry at the top of the compact topbar's "Mehr" menu.
 *
 * The mobile topbar cannot afford a standalone bell — adding one squeezed the
 * page title down to a single letter on action-heavy pages — so on compact
 * widths notifications live behind one row in this menu instead of expanding
 * into a list that pushes project actions, help and logout off screen. The
 * unread count stays visible both on the ⋮ button and at the right end of
 * this row, and tapping opens `/app/notifications` filtered to unread entries
 * when there are any (or all entries otherwise).
 *
 * A hook returning an array rather than a component, because MUI's `Menu`
 * reads its direct children to drive keyboard navigation: a wrapping component
 * would hide the item from it.
 */
export function useNotificationMenuItems(
  controller: NotificationsController,
  onClose: () => void,
): ReactNode[] {
  const { t } = useTranslation('notifications');
  const navigate = useNavigate();
  const { unreadCount, hasError } = controller;

  // RootLayout calls this hook unconditionally on every render (MUI's Menu
  // needs the items as direct children, so this can't be skipped based on
  // isCompactTopbar), including on desktop where the result is thrown away
  // entirely — memoizing keeps that a no-op instead of rebuilding the item
  // with a fresh closure each time.
  return useMemo(() => {
    const showCount = !hasError && unreadCount > 0;
    const formattedCount = unreadCount > BADGE_CAP ? `${BADGE_CAP}+` : String(unreadCount);
    // Named `unread` rather than `count` on purpose: an i18next `count`
    // switches the key into plural resolution, which these bundles do not
    // define suffixes for.
    const ariaLabel = showCount
      ? t('bell.unreadAriaLabel', { unread: unreadCount })
      : t('bell.ariaLabel');
    const targetRoute = getNotificationHistoryRoute(showCount ? 'unread' : 'all');

    return [
      <MenuItem
        key="notifications-entry"
        aria-label={ariaLabel}
        onClick={() => { onClose(); void navigate(targetRoute); }}
        sx={{ minHeight: 44 }}
      >
        <ListItemIcon sx={ACTION_MENU_ITEM_ICON_SX}>
          <NotificationsNoneOutlinedIcon {...ACTION_MENU_ICON_PROPS} />
        </ListItemIcon>
        <ListItemText primary={t('bell.title')} />
        {showCount ? (
          <Box
            component="span"
            aria-hidden="true"
            sx={{
              ml: 2,
              minWidth: 20,
              height: 20,
              px: 0.75,
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: 'error.main',
              color: 'error.contrastText',
              fontSize: '0.75rem',
              fontWeight: 600,
              lineHeight: 1,
              fontVariantNumeric: 'tabular-nums',
              flexShrink: 0,
            }}
          >
            {formattedCount}
          </Box>
        ) : null}
      </MenuItem>,
    ];
  }, [hasError, navigate, onClose, t, unreadCount]);
}
