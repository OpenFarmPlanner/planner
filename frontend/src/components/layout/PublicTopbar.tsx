import { useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import {
  Alert,
  AppBar,
  Box,
  Button,
  Divider,
  IconButton,
  Menu,
  MenuItem,
  Snackbar,
  Toolbar,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import type { Theme } from '@mui/material/styles';
import type { SystemStyleObject } from '@mui/system';
import AccountCircleOutlinedIcon from '@mui/icons-material/AccountCircleOutlined';
import MenuIcon from '@mui/icons-material/Menu';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router';
import type { PublicSession } from '../../auth/usePublicSession';
import AppIcon from './AppIcon';
import { PublicLanguageSwitcher } from '../../i18n/LanguageSwitcher';
import { usePublicPagePath } from '../../seo/usePublicPagePath';
import { usePublicAccountMenuItems } from './usePublicAccountMenuItems';
import { useTranslation } from '../../i18n';

// Shared look for the anchor/page nav links: plain black at rest (the brand
// green read as too heavy for every-link-is-emphasised) with a medium
// weight, and a rounded primary-tinted treatment for hover/focus so the
// active link can reuse the exact same look permanently instead of a
// separate underline style.
const navLinkSx: SystemStyleObject<Theme> = {
  textTransform: 'none',
  fontWeight: 500,
  fontSize: '0.9375rem',
  whiteSpace: 'nowrap',
  color: 'common.black',
  minHeight: 44,
  borderRadius: 2,
  px: 1.25,
  // The theme's global CssBaseline `a:visited` rule (element + pseudo-class)
  // outranks this component's own class for specificity, so a visited nav
  // link (these all point to in-page hashes or /ueber, easy to "visit" just
  // by clicking around) would otherwise render in the dark primary colour
  // instead of black at rest.
  '&:visited': {
    color: 'common.black',
  },
  '&:hover': {
    color: 'primary.main',
    backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
  },
  '&.Mui-focusVisible': {
    color: 'primary.main',
    backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
    outline: (theme) => `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 2,
  },
};

const navLinkActiveSx: SystemStyleObject<Theme> = {
  color: 'primary.main',
  backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
};

const navMenuItemSx: SystemStyleObject<Theme> = {
  minHeight: 44,
  borderRadius: 1,
  mx: 0.5,
  color: 'common.black',
  '&:visited': {
    color: 'common.black',
  },
  '&:hover': {
    color: 'primary.main',
    backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
  },
  '&.Mui-focusVisible': {
    color: 'primary.main',
    backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
  },
};

const navMenuItemActiveSx: SystemStyleObject<Theme> = {
  color: 'primary.main',
  backgroundColor: (theme) => alpha(theme.palette.primary.main, 0.08),
};

export interface PublicTopbarAnchor {
  id: string;
  label: string;
}

export interface PublicTopbarPageLink {
  path: string;
  label: string;
}

interface PublicTopbarProps {
  brandLabel: string;
  brandAriaLabel: string;
  anchors: PublicTopbarAnchor[];
  /**
   * Real route links shown after the anchors (the manual, the "About" page),
   * marked aria-current="page" while their page or one below it is open.
   */
  pageLinks: readonly PublicTopbarPageLink[];
  menuAriaLabel: string;
  navAriaLabel: string;
  signInLabel: string;
  goToAppLabel: string;
  session: PublicSession;
}

function scrollToSection(id: string | null): void {
  if (id === null) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * Sticky header for the public marketing pages (landing page, about page).
 * Anchor links navigate within the current page when already on the landing
 * page of the current language (`/` or `/en`; smooth scroll + hash update)
 * and fall back to a normal `<home>#id` navigation otherwise, so they also work as deep links from another page such as
 * one of the `pageLinks`.
 */
export default function PublicTopbar({
  brandLabel,
  brandAriaLabel,
  anchors,
  pageLinks,
  menuAriaLabel,
  navAriaLabel,
  signInLabel,
  goToAppLabel,
  session,
}: PublicTopbarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);
  const { t } = useTranslation('navigation');
  const [accountAnchorEl, setAccountAnchorEl] = useState<HTMLElement | null>(null);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const signInRef = useRef<HTMLAnchorElement>(null);
  // Phones have no room for a second icon: the account entries join the menu.
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const homePath = usePublicPagePath('home');
  const isPageLinkActive = (pageLink: PublicTopbarPageLink): boolean =>
    location.pathname === pageLink.path || location.pathname.startsWith(`${pageLink.path}/`);

  const closeMenus = (): void => {
    setMenuAnchorEl(null);
    setAccountAnchorEl(null);
  };

  const signOut = async (): Promise<void> => {
    setSignOutFailed(false);
    try {
      await session.signOut();
    } catch {
      setSignOutFailed(true);
      return;
    }
    closeMenus();
    // The signed-in controls are gone now; keep the focus nearby.
    window.setTimeout(() => signInRef.current?.focus());
  };
  const accountItems = usePublicAccountMenuItems(session, closeMenus, () => void signOut());

  const handleAnchorClick = (event: MouseEvent, id: string | null): void => {
    setMenuAnchorEl(null);
    if (location.pathname !== homePath) {
      return;
    }
    event.preventDefault();
    scrollToSection(id);
    navigate({ pathname: homePath, hash: id ? `#${id}` : '' }, { replace: false });
  };

  return (
    <AppBar
      component="header"
      position="sticky"
      color="default"
      elevation={0}
      sx={{
        bgcolor: 'surface.topbarBackground',
        borderBottom: 1,
        borderColor: 'divider',
      }}
    >
      <Toolbar sx={{ gap: { xs: 0.5, sm: 2 }, px: { xs: 1.5, sm: 3 }, minHeight: 64 }}>
        <Box
          component={RouterLink}
          to={homePath}
          onClick={(event) => handleAnchorClick(event, null)}
          aria-label={brandAriaLabel}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: { xs: 0.75, sm: 1 },
            minWidth: 0,
            flexShrink: 1,
            textDecoration: 'none',
            color: 'inherit',
          }}
        >
          <AppIcon decorative size={{ xs: 26, sm: 32 }} sx={{ flexShrink: 0 }} />
          {/* The wordmark is shown whole or not at all: on a narrow phone, where
              longer language and sign-in labels leave too little room, only the
              logo mark remains instead of a cut-off "OpenFarm…". The empty
              first item makes a wordmark that does not fit wrap onto a second
              line, which the fixed one-line height clips. */}
          <Box
            sx={{
              display: 'flex',
              flexWrap: 'wrap',
              minWidth: 0,
              fontSize: { xs: '0.8rem', sm: '1.1rem' },
              lineHeight: 1.5,
              height: '1.5em',
              overflow: 'hidden',
            }}
          >
            <Box component="span" aria-hidden="true" sx={{ width: 0, height: '1.5em' }} />
            <Typography
              sx={{
                fontWeight: 600,
                fontSize: 'inherit',
                lineHeight: 'inherit',
                whiteSpace: 'nowrap',
                color: 'text.primary',
              }}
            >
              {brandLabel}
            </Typography>
          </Box>
        </Box>

        <Box
          component="nav"
          aria-label={navAriaLabel}
          sx={{
            // Eight languages and five links need the full desktop width; below
            // it the links move into the menu instead of overlapping.
            display: { xs: 'none', lg: 'flex' },
            alignItems: 'center',
            gap: 0.5,
            flexGrow: 1,
            minWidth: 0,
          }}
        >
          {anchors.map((anchor) => (
            <Button
              key={anchor.id}
              component={RouterLink}
              to={{ pathname: homePath, hash: `#${anchor.id}` }}
              onClick={(event) => handleAnchorClick(event, anchor.id)}
              color="inherit"
              sx={navLinkSx}
            >
              {anchor.label}
            </Button>
          ))}
          {pageLinks.map((pageLink) => (
            <Button
              key={pageLink.path}
              component={RouterLink}
              to={pageLink.path}
              onClick={() => setMenuAnchorEl(null)}
              color="inherit"
              aria-current={isPageLinkActive(pageLink) ? 'page' : undefined}
              sx={isPageLinkActive(pageLink) ? { ...navLinkSx, ...navLinkActiveSx } : navLinkSx}
            >
              {pageLink.label}
            </Button>
          ))}
        </Box>

        <Box sx={{ flexGrow: { xs: 1, lg: 0 } }} />

        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 0.25, sm: 1.5 }, flexShrink: 0 }}>
          {/* Ahead of the language switcher, so that appearing moves no control. */}
          {session.user && !isPhone ? (
            <IconButton
              aria-label={t('globalMenu.account')}
              aria-haspopup="menu"
              aria-expanded={Boolean(accountAnchorEl)}
              onClick={(event) => setAccountAnchorEl(event.currentTarget)}
              size="small"
              sx={{ color: 'primary.main' }}
            >
              <AccountCircleOutlinedIcon />
            </IconButton>
          ) : null}
          <PublicLanguageSwitcher dense />
          <Button
            ref={signInRef}
            component={RouterLink}
            to="/login"
            onClick={session.user ? session.enterApp : undefined}
            variant="contained"
            size="small"
            sx={{ px: { xs: 1.25, sm: 3 }, whiteSpace: 'nowrap' }}
          >
            {session.user ? (
              // Never narrower than the sign-in button, so its neighbours stay
              // put where the label allows it.
              <Box component="span" sx={{ display: 'grid', justifyItems: 'center', '& > span': { gridArea: '1 / 1' } }}>
                <Box component="span" aria-hidden="true" sx={{ visibility: 'hidden' }}>{signInLabel}</Box>
                <span>{goToAppLabel}</span>
              </Box>
            ) : signInLabel}
          </Button>
          <IconButton
            aria-label={menuAriaLabel}
            aria-haspopup="menu"
            aria-expanded={Boolean(menuAnchorEl)}
            onClick={(event) => setMenuAnchorEl(event.currentTarget)}
            size="small"
            sx={{ display: { xs: 'inline-flex', lg: 'none' } }}
          >
            <MenuIcon />
          </IconButton>
        </Box>

        <Menu
          anchorEl={menuAnchorEl}
          open={Boolean(menuAnchorEl)}
          onClose={() => setMenuAnchorEl(null)}
          slotProps={{ list: { 'aria-label': navAriaLabel } }}
        >
          {anchors.map((anchor) => (
            <MenuItem
              key={anchor.id}
              component={RouterLink}
              to={{ pathname: homePath, hash: `#${anchor.id}` }}
              onClick={(event) => handleAnchorClick(event, anchor.id)}
              sx={navMenuItemSx}
            >
              {anchor.label}
            </MenuItem>
          ))}
          {pageLinks.map((pageLink) => (
            <MenuItem
              key={pageLink.path}
              component={RouterLink}
              to={pageLink.path}
              onClick={() => setMenuAnchorEl(null)}
              aria-current={isPageLinkActive(pageLink) ? 'page' : undefined}
              sx={isPageLinkActive(pageLink) ? { ...navMenuItemSx, ...navMenuItemActiveSx } : navMenuItemSx}
            >
              {pageLink.label}
            </MenuItem>
          ))}
          {session.user && isPhone ? [<Divider key="account-divider" />, ...accountItems] : null}
        </Menu>

        <Menu
          anchorEl={accountAnchorEl}
          open={Boolean(accountAnchorEl) && session.user !== null}
          onClose={() => setAccountAnchorEl(null)}
        >
          {accountItems}
        </Menu>
      </Toolbar>
      <Snackbar open={signOutFailed} autoHideDuration={6000} onClose={() => setSignOutFailed(false)}>
        <Alert severity="error" onClose={() => setSignOutFailed(false)}>
          {t('commandPalette.feedback.logoutError')}
        </Alert>
      </Snackbar>
    </AppBar>
  );
}
