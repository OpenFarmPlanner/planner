import { ListItemIcon, MenuItem, Typography } from '@mui/material';
import LogoutIcon from '@mui/icons-material/Logout';
import ManageAccountsOutlinedIcon from '@mui/icons-material/ManageAccountsOutlined';
import { Link as RouterLink } from 'react-router';
import type { PublicSession } from '../../auth/usePublicSession';
import { useTranslation } from '../../i18n';
import { ACTION_MENU_ICON_PROPS, ACTION_MENU_ITEM_ICON_SX } from '../../navigation/topbarMenuStyles';

const ITEM_SX = { minHeight: 44 } as const;

/**
 * The signed-in visitor's account entries: who is signed in, the account
 * settings and signing out. Used by the account menu of the public topbar and,
 * on phones, by its main menu.
 */
export function usePublicAccountMenuItems(
  session: PublicSession,
  closeMenu: () => void,
  signOut: () => void,
) {
  const { t } = useTranslation(['navigation', 'auth']);

  return [
    <MenuItem key="account-name" disabled sx={{ '&.Mui-disabled': { opacity: 1 }, maxWidth: 320 }}>
      <Typography variant="body2" color="text.secondary" noWrap>{session.user?.display_label}</Typography>
    </MenuItem>,
    <MenuItem
      key="account-settings"
      component={RouterLink}
      to="/app/account-settings"
      onClick={() => {
        session.enterApp();
        closeMenu();
      }}
      sx={ITEM_SX}
    >
      <ListItemIcon sx={ACTION_MENU_ITEM_ICON_SX}><ManageAccountsOutlinedIcon {...ACTION_MENU_ICON_PROPS} /></ListItemIcon>
      {t('accountSettings')}
    </MenuItem>,
    <MenuItem key="account-sign-out" onClick={signOut} sx={ITEM_SX}>
      <ListItemIcon sx={ACTION_MENU_ITEM_ICON_SX}><LogoutIcon {...ACTION_MENU_ICON_PROPS} /></ListItemIcon>
      {t('auth:reconsent.logout')}
    </MenuItem>,
  ];
}
