/**
 * Root layout component with the persistent navigation shell.
 *
 * Renders the sidebar/drawer navigation, the topbar with page-published
 * context actions, project switching, global menus, and the global
 * snackbar/help/history dialogs. Extracted verbatim from App.tsx.
 */

import { ResponsiveToolbarAction } from '../components/buttons/ResponsiveToolbarAction';
import { Navigate, Outlet, Link as RouterLink, useLocation, useNavigate } from 'react-router';
import {
  AppBar,
  Badge,
  Button,
  ButtonGroup,
  IconButton,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  Drawer,
  Toolbar,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  Box,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from '../i18n';
import { isUsEnglish } from '../i18n/englishVariant';
import { useCommandContext, useRegisterCommands } from '../commands/useCommandContext';
import type { CommandSpec } from '../commands/types';
import { createDocumentationCommands, createSettingsSearchCommands } from '../commands/globalSearchCommands';
import { createRootCommands } from '../commands/commands';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import MenuIcon from '@mui/icons-material/Menu';
import { CompactViewSwitch } from '../components/buttons/CompactViewSwitch';
import MapOutlinedIcon from '@mui/icons-material/MapOutlined';
import LocalFloristOutlinedIcon from '@mui/icons-material/LocalFloristOutlined';
import EventNoteOutlinedIcon from '@mui/icons-material/EventNoteOutlined';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import GavelIcon from '@mui/icons-material/Gavel';
import ListAltOutlinedIcon from '@mui/icons-material/ListAltOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import AddIcon from '@mui/icons-material/Add';
import { ProjectMenu } from './ProjectMenu';
import { GlobalMenu } from './GlobalMenu';
import { GlobalSearchButton } from './GlobalSearchButton';
import { FeedbackDialog } from '../components/feedback/FeedbackDialog';
import { WhatsNewHost } from '../whatsNew/WhatsNewHost';
import { useWhatsNew } from '../whatsNew/whatsNewContext';
import { NotificationBell } from '../notifications/NotificationBell';
import { ConnectionStatusIndicator } from '../pwa/ConnectionStatusIndicator';
import { useNotifications } from '../notifications/useNotifications';
import { DeployAnnouncementBanner } from '../deployAnnouncement/DeployAnnouncementBanner';
import { useDeployAnnouncement } from '../deployAnnouncement/useDeployAnnouncement';
import { NOTIFICATION_HISTORY_ROUTE } from '../notifications/notificationDisplay';
import { useNotificationMenuItems } from '../notifications/useNotificationMenuItems';
import { projectAPI } from '../api/api';
import { dataCeilingMessage } from '../api/errors';
import { MobileProjectSwitcherDialog } from './MobileProjectSwitcherDialog';
import { RestoreVersionDialog } from './RestoreVersionDialog';
import { ImportUndoDialog } from './ImportUndoDialog';
import { ProjectHistoryDialog } from './ProjectHistoryDialog';
import { GeometryChangeDialogHost } from '../components/hierarchy/geometryChange/GeometryChangeDialogHost';
import { useCollapsibleSidebar } from './useCollapsibleSidebar';
import { useDeletedProjectsCount } from './useDeletedProjectsCount';
import { useProjectHistory } from './useProjectHistory';
import { CreateProjectDialog } from './CreateProjectDialog';
import { useAuth } from '../auth/useAuth';
import { useGuestDemoGuard } from '../auth/useGuestDemoGuard';
import type { RootLayoutOutletContext, TopbarContextAction } from '../navigation/topbarTypes';
import AppLogo from '../components/layout/AppLogo';
import { AlertSnackbar } from '../components/feedback/AlertSnackbar';
import { HelpDialog } from '../components/help/HelpDialog';
import PageHelp from '../components/help/PageHelp';
import {
  getSegmentedActionButtonSx,
  getStandardActionButtonSx,
  segmentedButtonGroupSx,
} from '../components/buttons/segmentedControlStyles';
import { getHistoryEntryTitle } from '../pages/cropsHistoryUtils';
import {
  GLOBAL_SNACKBAR_EVENT, GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT, GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT,
  registerGlobalSnackbarHost,
  type GlobalSnackbarAction, type GlobalSnackbarDetail,
} from '../utils/globalSnackbar';
import { createDemoProjectAndSwitch } from '../projects/demoProjectFlow';
import { OPEN_CREATE_PROJECT_EVENT } from '../projects/projectCreationFlow';
import { useGlobalOverlayKeyboardScroll } from '../hooks/useDialogKeyboardScroll';
import { useFocusRegion } from '../focus/useFocusManager';
import { useTopbarActionsRouteReset } from '../hooks/useTopbarActionsRouteReset';
import { useResponsiveTopbarControls } from '../hooks/useResponsiveTopbarControls';
import { appRouteUrl } from '../utils/appRouteUrl';
import { PROJECT_OVERVIEW_ROUTE, rememberProjectRoute } from '../navigation/lastProjectRoute';
import { KEYBOARD_NAV_ROUTES, MAIN_NAV_ITEMS, getKeyboardNavigationRouteFromPathname, isProjectIndependentRoute, normalizeMainRoutePath, isNavItemActive, shouldDisableNavItem, type MainNavigationStage } from '../navigation/mainNavigation';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import { NavigationSections } from '../navigation/NavigationSections';
import NavListItem from '../navigation/NavListItem';
import {
  getMobileNavigationIconSx,
  getMobileNavigationItemSx,
  getNavigationIconSx,
  getNavigationItemSx,
  getNavigationShellSx,
  getNavigationTextProps,
  getNavigationToggleButtonSx,
  getMobileNavigationTextProps,
  mobileNavigationDrawerPaperSx,
  navigationLogoLinkSx,
  navigationLogoTextSx,
  navigationTooltipSx,
} from '../navigation/navigationStyles';
import { getNavItemEmoji, CROP_LIBRARY_EMOJI } from '../navigation/navigationIconEmoji';
import { NavEmojiIcon } from '../navigation/NavEmojiIcon';
import ImportExportIcon from '@mui/icons-material/ImportExport';
import { useActiveSeason } from '../seasons/useActiveSeason';
import { SeasonCreateSuggestionDialog, SeasonSwitcher } from '../seasons/SeasonSwitcher';
import { SeasonCopyDataDialog } from '../seasons/SeasonCopyDataDialog';
import { SeasonSetupDialog } from '../seasons/SeasonSetupDialog';
import { useSeasonSetupPrompt } from '../seasons/useSeasonSetupPrompt';
import { PanelLeft } from 'lucide-react';
import AppIcon from '../components/layout/AppIcon';
import { AppTooltip } from '../components/AppTooltip';
import { OverflowTooltip } from '../components/OverflowTooltip';
import { TruncatedTextWithTooltip } from '../components/TruncatedTextWithTooltip';
import { MORE_MENU_BUTTON_SX, TOPBAR_BADGE_SX } from './topbarMenuStyles';
import { formatDateTime, TIME_WITH_SECONDS } from '../utils/dateFormat';

const HIERARCHY_CREATE_LOCATION_ACTION_ID = 'fields-global-add-location';
const TOPBAR_ACTION_GROUP_GAP = 1.25;
// Spacing knobs for the topbar's trailing items. TOPBAR_TRAILING_CONTROL_GAP
// controls all three neighbour gaps: season -> project -> bell -> "Mehr".
// The visible distance is the flex gap plus the controls' own horizontal padding.
const TOPBAR_TRAILING_CONTROL_GAP = 0.5;
const TOPBAR_STATUS_BUTTON_PX = 1;
// Square size shared by the icon-only controls in the trailing status
// cluster (connection indicator, notification bell), so they line up.
const TOPBAR_STATUS_ICON_SIZE = 36;
const TOPBAR_STATUS_CLUSTER_GAP = TOPBAR_TRAILING_CONTROL_GAP;
const TOPBAR_OVERFLOW_MENU_GAP = TOPBAR_TRAILING_CONTROL_GAP;
const COMPACT_TOPBAR_TOGGLE_SIZE = 44;
// Space between the page help and a view switch beside the title.
const TOPBAR_TITLE_CONTROLS_MARGIN = 1;

interface SnackbarState {
  open: boolean;
  message: string;
  severity: 'success' | 'error' | 'info';
  autoHideDuration?: number;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
}

/**
 * Root layout component with navigation.
 * Wraps all routes with the persistent navigation bar.
 */
function RootLayout() {
  const { t, i18n } = useTranslation('navigation');
  const { t: tNotifications } = useTranslation('notifications');
  const { t: tGlobalSearch } = useTranslation(['navigation', 'account', 'projectInvitations', 'crops']);
  useGlobalOverlayKeyboardScroll();
  const tCrops = useMemo(
    () => i18n.getFixedT(i18n.resolvedLanguage ?? i18n.language ?? 'de', 'crops'),
    [i18n],
  );
  const tCommon = useMemo(
    () => i18n.getFixedT(i18n.resolvedLanguage ?? i18n.language ?? 'de', 'common'),
    [i18n],
  );
  const navigate = useNavigate();
  const location = useLocation();
  // The route the keyboard navigation and the command palette consider
  // "current". Derived from the location rather than kept in a ref: the ref
  // version made the value unreadable during render and, because its reader
  // was a `useCallback([])`, left the command palette's `currentPath` frozen
  // at whatever route the shell first mounted on.
  const currentKeyboardRoute = useMemo(
    () => getKeyboardNavigationRouteFromPathname(location.pathname) ?? normalizeMainRoutePath(location.pathname),
    [location.pathname],
  );
  const expandSidebarBtnRef = React.useRef<HTMLButtonElement>(null);
  const collapseSidebarBtnRef = React.useRef<HTMLButtonElement>(null);
  // The three primary F6-reachable focus regions of the app shell — see
  // docs/keyboard-architecture.md. Individual pages register further, more
  // specific regions (e.g. a chart or table) nested inside 'main-content'.
  const sidebarRegionRef = React.useRef<HTMLElement | null>(null);
  const topbarRegionRef = React.useRef<HTMLElement | null>(null);
  const mainContentRegionRef = React.useRef<HTMLElement | null>(null);
  useFocusRegion('sidebar', sidebarRegionRef, { label: 'Sidebar', order: 0 });
  useFocusRegion('topbar', topbarRegionRef, { label: 'Topbar', order: 1 });
  useFocusRegion('main-content', mainContentRegionRef, { label: 'Hauptinhalt', order: 2 });
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const isDesktopUp = useMediaQuery(theme.breakpoints.up('md'));
  const isLargeDesktop = useMediaQuery(theme.breakpoints.up('lg'));
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const isCoarseLowHeightViewport = useMediaQuery('(pointer: coarse) and (max-height: 500px)');
  const isLowHeightNarrowViewport = useMediaQuery('(max-width: 900px) and (max-height: 500px)');
  const isCompactTopbar = isPhone || isCoarseLowHeightViewport;
  const isVeryNarrowMobile = useMediaQuery('(max-width:360px)');
  const isPhonePortrait = useMediaQuery(`${theme.breakpoints.down('sm')} and (orientation: portrait)`);
  const { user, endGuestDemo, logout, activeProjectId, switchActiveProject } = useAuth();
  const { blockInGuestDemo } = useGuestDemoGuard();
  const { activeCreateActions, openPalette, runPrimaryCreateAction, openShortcutsHelp } = useCommandContext();
  const deployAnnouncement = useDeployAnnouncement(true);
  // One controller for both entry points — the full topbar's bell and, on
  // compact widths, the "Mehr" menu — so the list is fetched once.
  const notifications = useNotifications(true, deployAnnouncement.realtime);
  const activeSeason = useActiveSeason();
  const seasonSwitcherButtonRef = React.useRef<HTMLButtonElement>(null);
  const requestSeasonSelection = useCallback(() => {
    const button = seasonSwitcherButtonRef.current;
    button?.focus();
    button?.click();
  }, []);
  const [seasonSuggestionDialogOpen, setSeasonSuggestionDialogOpen] = useState(false);
  // The topbar switches between desktop and phone layouts. Keep the open
  // copy dialog and its preview outside those layouts so rotating a device
  // cannot discard its source, treatment, or expanded lists.
  const [seasonCopyTargetId, setSeasonCopyTargetId] = useState<number | null>(null);
  const seasonCopyTarget = activeSeason.seasons.find(season => season.id === seasonCopyTargetId);
  const [seasonDestination, setSeasonDestination] = useState<string>();
  const requestSeasonCreation = useCallback(() => {
    setSeasonDestination(undefined);
    setSeasonSuggestionDialogOpen(true);
  }, []);
  const requestSeasonCreationThenOpen = useCallback((destination: string) => {
    setSeasonDestination(destination);
    setSeasonSuggestionDialogOpen(true);
  }, []);
  const activeSeasonYear = useMemo(
    () => (activeSeason.activeSeason ? new Date(activeSeason.activeSeason.start_date).getFullYear() : null),
    [activeSeason.activeSeason],
  );
  const seasonSetupPrompt = useSeasonSetupPrompt(activeProjectId, location.pathname);
  const whatsNew = useWhatsNew();
  const whatsNewUnread = (whatsNew?.status?.unread ?? 0) > 0;
  const globalMenuButtonRef = React.useRef<HTMLButtonElement>(null);
  const [globalMenuAnchor, setGlobalMenuAnchor] = useState<null | HTMLElement>(null);
  const [feedbackDialogOpen, setFeedbackDialogOpen] = useState(false);
  const [projectMenuAnchor, setProjectMenuAnchor] = useState<null | HTMLElement>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileProjectSwitcherOpen, setMobileProjectSwitcherOpen] = useState(false);
  const [isSwitchingProject, setIsSwitchingProject] = useState(false);
  const [isCreateProjectOpen, setIsCreateProjectOpen] = useState(false);
  const [isCreatingDemoProject, setIsCreatingDemoProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const isCreatingProjectRef = useRef(false);
  const [topbarContextActions, setTopbarContextActions] = useState<TopbarContextAction[]>([]);
  const [topbarTitleActions, setTopbarTitleActions] = useState<TopbarContextAction[]>([]);
  const [topbarWorkspaceControls, setTopbarWorkspaceControls] = useState<React.ReactNode>(null);
  const [cropActionsMenuAnchor, setCropActionsMenuAnchor] = useState<null | HTMLElement>(null);
  const [mobileActionsOverflowAnchor, setMobileActionsOverflowAnchor] = useState<null | HTMLElement>(null);
  const [topbarPrimaryActionMenuAnchor, setTopbarPrimaryActionMenuAnchor] = useState<null | HTMLElement>(null);
  const [publicLibraryModerationMenuAnchor, setPublicLibraryModerationMenuAnchor] = useState<null | HTMLElement>(null);
  useTopbarActionsRouteReset(location.pathname, setTopbarContextActions, setTopbarTitleActions, setTopbarWorkspaceControls);

  const { hasActiveProject } = useProjectRequirement();

  const navItems = useMemo(() => ([
    // Dashboard stays reachable even without a project: it is the "home" nav
    // entry and already shows the same project-required empty state/CTA as
    // other pages, so disabling it would be a dead end rather than a guide.
    { to: '/app/dashboard', group: undefined, stage: undefined, accessibleLabel: undefined, label: t('dashboard'), shortLabel: t('short.dashboard'), activeAliases: [], keywords: ['übersicht', 'dashboard'], icon: <NavEmojiIcon emoji={getNavItemEmoji('/app/dashboard')} />, requiresProject: false },
    ...MAIN_NAV_ITEMS.map((item) => ({
      group: item.group,
      stage: item.stage,
      // "Tabelle", "Kalender" and "Grafik" only make sense within their section.
      accessibleLabel: item.group === 'planning' ? `${t('groups.planning')} · ${t(`short.${item.labelKey}`)}` : undefined,
      to: item.to,
      label: t(item.labelKey),
      shortLabel: t(`short.${item.labelKey}`),
      activeAliases: item.activeAliases ?? [],
      activePathPrefixes: item.activePathPrefixes ?? [],
      keywords: item.keywords,
      requiresProject: item.requiresProject,
      icon: <NavEmojiIcon emoji={getNavItemEmoji(item.to)} />,
    })),
  ]), [t]);
  /** A leaf's name with its release stage, wherever the leaf is named (#2341). */
  const withStage = (name: string, stage?: MainNavigationStage) => (stage ? t(`stage.${stage}Name`, { name }) : name);

  const handleGlobalMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setGlobalMenuAnchor(event.currentTarget);
  };

  // Stable identity so useNotificationMenuItems (which takes this as a dep)
  // can actually memoize instead of rebuilding its menu-item array whenever
  // RootLayout re-renders for an unrelated reason.
  const handleGlobalMenuClose = useCallback(() => {
    setGlobalMenuAnchor(null);
  }, []);
  // Built here rather than inside GlobalMenu so that menu keeps needing no
  // router context — see its `notificationItems` prop.
  const notificationMenuItems = useNotificationMenuItems(notifications, handleGlobalMenuClose);
  const handleOpenMobileProjectSwitcher = (): void => {
    handleGlobalMenuClose();
    setMobileProjectSwitcherOpen(true);
  };
  const handleCloseMobileProjectSwitcher = (): void => {
    setMobileProjectSwitcherOpen(false);
  };

  const handleProjectMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setProjectMenuAnchor(event.currentTarget);
    void refreshDeletedProjectsCount();
  };

  const handleProjectMenuClose = useCallback(() => {
    setProjectMenuAnchor(null);
  }, []);
  const closeMobileNav = () => {
    setMobileNavOpen(false);
  };
  const {
    collapsed: sidebarCollapsed,
    toggle: toggleSidebarCollapsed,
    handleBackgroundClick: handleCollapsedSidebarBackgroundClick,
  } = useCollapsibleSidebar({
    collapsedForBreakpoint: !isLargeDesktop,
    expandButtonRef: expandSidebarBtnRef,
    collapseButtonRef: collapseSidebarBtnRef,
  });
  const {
    deletedProjectsCount,
    refresh: refreshDeletedProjectsCount,
  } = useDeletedProjectsCount(user);

  const [globalHelpOpen, setGlobalHelpOpen] = useState(false);
  const [snackbar, setSnackbar] = useState<SnackbarState>({
    open: false,
    message: '',
    severity: 'success',
  });
  const showSnackbar = useCallback((
    message: string, severity: SnackbarState['severity'], actionLabel?: string,
    onAction?: SnackbarState['onAction'], autoHideDuration?: number,
  ) => {
    setSnackbar({ open: true, message, severity, actionLabel, onAction, autoHideDuration });
    // `setSnackbar` is listed because the compiler infers it as a dependency.
    // useState setters are stable, so this does not change the callback identity.
  }, [setSnackbar]);

  useEffect(() => {
    const handleGlobalSnackbar = (event: Event): void => {
      const detail = (event as CustomEvent<GlobalSnackbarDetail>).detail;
      if (!detail?.message) {
        return;
      }
      showSnackbar(detail.message, detail.severity ?? 'success', detail.actionLabel, detail.onAction, detail.autoHideDuration);
    };
    const updateAction = (event: Event): void => {
      const { detail: action } = event as CustomEvent<GlobalSnackbarAction>;
      setSnackbar(current => current.open && current.onAction === action
        ? { ...current, open: event.type !== GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT, actionLabel: undefined } : current);
    };

    window.addEventListener(GLOBAL_SNACKBAR_EVENT, handleGlobalSnackbar);
    window.addEventListener(GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT, updateAction);
    window.addEventListener(GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT, updateAction);
    const unregisterHost = registerGlobalSnackbarHost((detail) => {
      showSnackbar(detail.message, detail.severity ?? 'success', detail.actionLabel, detail.onAction, detail.autoHideDuration);
    });
    return () => {
      unregisterHost();
      window.removeEventListener(GLOBAL_SNACKBAR_DISMISS_ACTION_EVENT, updateAction);
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, handleGlobalSnackbar);
      window.removeEventListener(GLOBAL_SNACKBAR_REMOVE_ACTION_EVENT, updateAction);
    };
  }, [showSnackbar, setSnackbar]);

  const projectHistory = useProjectHistory(showSnackbar);

  const handleOpenProjectHistory = useCallback(async (): Promise<void> => {
    handleGlobalMenuClose();
    await projectHistory.openHistory();
  }, [handleGlobalMenuClose, projectHistory]);

  const formatHistoryTimestamp = (value: string): string => formatDateTime(value, TIME_WITH_SECONDS);

  const handleOpenShortcuts = () => {
    handleGlobalMenuClose();
    openShortcutsHelp();
  };

  const openCurrentPageHelp = useCallback((): void => {
    window.dispatchEvent(new CustomEvent('ofp:open-page-help'));
  }, []);
  const openGlobalHelp = (): void => {
    setGlobalHelpOpen(true);
  };
  const openFeedbackDialog = (): void => {
    setFeedbackDialogOpen(true);
  };
  const closeGlobalHelp = (): void => {
    setGlobalHelpOpen(false);
  };

  const memberships = useMemo(() => user?.memberships ?? [], [user?.memberships]);
  const activeMembership = memberships.find((membership) => membership.project_id === activeProjectId) ?? null;
  const isGuestDemoSession = Boolean(user?.is_guest_demo);
  const canLeaveDemoProject = isGuestDemoSession;
  const activeProjectLabel = activeMembership?.project_name ?? t('projectSwitcher.noProject');

  const handleLeaveDemoProject = useCallback(async (): Promise<void> => {
    try {
      handleGlobalMenuClose();
      navigate('/', { replace: true });
      await endGuestDemo();
    } catch (error) {
      console.error('Error leaving demo project:', error);
      showSnackbar(t('commandPalette.feedback.leaveDemoError'), 'error');
    }
  }, [endGuestDemo, handleGlobalMenuClose, navigate, showSnackbar, t]);

  const handleLogout = useCallback(async (): Promise<void> => {
    try {
      await logout();
      handleGlobalMenuClose();
      navigate('/login', { replace: true });
    } catch (error) {
      console.error('Error logging out:', error);
      showSnackbar(t('commandPalette.feedback.logoutError'), 'error');
    }
  }, [handleGlobalMenuClose, logout, navigate, showSnackbar, t]);

  // Users with zero projects can only use project-independent pages (see
  // PROJECT_INDEPENDENT_APP_ROUTES) — everything else is project-scoped and
  // redirects to project-selection. This is a render-time guard (mirroring
  // ProtectedRoute's auth guard below), not a useEffect: an effect-based
  // `navigate()` runs after the target page has already committed and
  // painted once, which both flashes the wrong content and, if the target
  // itself changes location.pathname, can immediately re-trigger the effect.
  const requiresProjectSelectionRedirect = Boolean(user)
    && memberships.length === 0
    && !isProjectIndependentRoute(location.pathname);

  const handleOpenCreateProject = useCallback((): void => {
    setProjectMenuAnchor(null);
    if (blockInGuestDemo('createProject')) {
      return;
    }
    setNewProjectName('');
    setIsCreateProjectOpen(true);
  }, [blockInGuestDemo]);

  useEffect(() => {
    const handleCreateProjectRequest = (): void => {
      handleOpenCreateProject();
    };
    window.addEventListener(OPEN_CREATE_PROJECT_EVENT, handleCreateProjectRequest);
    return () => window.removeEventListener(OPEN_CREATE_PROJECT_EVENT, handleCreateProjectRequest);
  }, [handleOpenCreateProject]);

  const handleOpenProjectSettings = useCallback((): void => {
    handleProjectMenuClose();
    navigate('/app/project-settings');
  }, [handleProjectMenuClose, navigate]);

  const handleOpenProjectSelectionPage = useCallback((): void => {
    handleProjectMenuClose();
    navigate('/app/project-selection');
  }, [handleProjectMenuClose, navigate]);

  const handleOpenProjectTrash = useCallback((): void => {
    handleProjectMenuClose();
    navigate('/app/project-selection?trash=1');
  }, [handleProjectMenuClose, navigate]);

  const applyProjectContextChange = useCallback(async (
    projectId: number,
    options?: { targetPath?: string; replace?: boolean },
  ): Promise<void> => {
    await switchActiveProject(projectId);
    const destinationPath = options?.targetPath ?? `${location.pathname}${location.search}${location.hash}`;
    const targetUrl = appRouteUrl(destinationPath);
    if (targetUrl === `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.location.reload();
    } else if (options?.replace) {
      window.location.replace(targetUrl);
    } else {
      window.location.href = targetUrl;
    }
  }, [switchActiveProject, location.pathname, location.search, location.hash]);

  const closeCreateProjectDialog = (): void => {
    setIsCreateProjectOpen(false);
    setNewProjectName('');
  };

  const navigateFromGlobalMenu = (path: string): void => {
    handleGlobalMenuClose();
    navigate(path);
  };
  const handleCropActionsMenuOpen = (event: React.MouseEvent<HTMLElement>) => {
    setCropActionsMenuAnchor(event.currentTarget);
  };

  const handleCropActionsMenuClose = () => {
    setCropActionsMenuAnchor(null);
  };
  const handleMobileActionsOverflowOpen = (event: React.MouseEvent<HTMLElement>) => {
    setMobileActionsOverflowAnchor(event.currentTarget);
  };
  const handleMobileActionsOverflowClose = () => {
    setMobileActionsOverflowAnchor(null);
  };
  const isCropsPage = location.pathname.startsWith('/app/crops');
  const isGraphicPlanningPage = currentKeyboardRoute === '/app/graphic-planning';
  const isFieldsBedsPage = location.pathname.startsWith('/app/fields-beds') || isGraphicPlanningPage;
  const isCalendarPage = location.pathname.startsWith('/app/gantt-chart');
  const isPublicCropLibraryPage = location.pathname.startsWith('/app/crop-library');
  // Growing Areas keeps its single-row topbar with compact controls (#1884,
  // #1963); every other view moves its title controls and page actions into
  // a second row when they do not fit beside the title and global controls.
  const usesTopbarActionRow = !isFieldsBedsPage;
  const { wrapped: topbarActionsWrapped, narrow: topbarWorkspaceNarrow, toolbarRef: controlsToolbarRef,
    titleGroupRef: topbarTitleGroupRef, titleRef: controlsTitleRef, controlsRef: topbarTitleControlsRef,
    pageActionsRef, globalControlsRef } =
    useResponsiveTopbarControls(usesTopbarActionRow, isCompactTopbar, theme.breakpoints.values.sm,
      topbarWorkspaceControls ? 0 : Number.parseFloat(theme.spacing(TOPBAR_TITLE_CONTROLS_MARGIN)));
  // The compact topbar keeps its own icon actions; only labelled workspace
  // controls use the second row there.
  const titleControlsInActionRow = topbarActionsWrapped && (Boolean(topbarWorkspaceControls) || !isCompactTopbar);
  const pageActionsInActionRow = topbarActionsWrapped && !isCompactTopbar;
  // A page-action menu would lose its anchor when the action moves between the
  // rows (e.g. a rotated tablet); close it rather than let it jump away. The
  // hook then focuses the moved trigger.
  const [pageActionRowShown, setPageActionRowShown] = useState(pageActionsInActionRow);
  if (pageActionRowShown !== pageActionsInActionRow) {
    setPageActionRowShown(pageActionsInActionRow);
    setCropActionsMenuAnchor(null);
    setTopbarPrimaryActionMenuAnchor(null);
    setPublicLibraryModerationMenuAnchor(null);
  }
  const cropLibraryAction = useMemo(
    () => topbarContextActions.find((action) => action.id === 'crops-open-library'),
    [topbarContextActions],
  );
  const publicLibraryModerationAction = useMemo(
    () => topbarContextActions.find((action) => action.id === 'public-crop-library-moderation'),
    [topbarContextActions],
  );
  const publicLibraryContributionsAction = useMemo(
    () => topbarContextActions.find((action) => action.id === 'public-crop-library-my-contributions'),
    [topbarContextActions],
  );
  // A phone has no keyboard, so its menu lists the actions without shortcuts.
  const cropImportExportActions = useMemo(
    () => topbarContextActions
      .filter((action) => action.id !== 'crops-open-library')
      .map((action) => (isCompactTopbar ? { ...action, shortcutHint: undefined } : action)),
    [isCompactTopbar, topbarContextActions],
  );
  // The fields-beds topbar has one "add" action, which adds a location;
  // plots are added from their location's row.
  const fieldsGlobalAddSlot = useMemo(
    () => topbarContextActions.find((action) => (
      action.id === HIERARCHY_CREATE_LOCATION_ACTION_ID && (!action.hidden || action.reserveSpace)
    )) ?? null,
    [topbarContextActions],
  );
  const reserveFieldsAddActionSpace = fieldsGlobalAddSlot?.hidden === true;
  const fieldsGlobalAddAction = reserveFieldsAddActionSpace ? null : fieldsGlobalAddSlot;
  const genericTopbarContextActions = useMemo(
    () => (isCropsPage
      ? []
      : topbarContextActions.filter((action) => (
        // Already rendered via fieldsGlobalAddAction/mobileFieldsAddLocationAction
        // above — without this exclusion it also flows into topbarModeControls/
        // topbarOverflowActions and renders a second (or, on very narrow mobile,
        // third) "Standort hinzufügen" button.
        action.id !== HIERARCHY_CREATE_LOCATION_ACTION_ID
        && action.id !== 'public-crop-library-moderation'
        && action.id !== 'public-crop-library-my-contributions'
        && action.id !== 'public-crop-library-remove'
      ))),
    [isCropsPage, topbarContextActions],
  );
  const topbarModeControls = useMemo(
    () => genericTopbarContextActions.filter((action) => (
      action.groupId?.includes('mode')
      || action.id.includes('view-mode')
      || action.id.includes('interaction-mode')
      || action.id.includes('calendar-mode')
    )),
    [genericTopbarContextActions],
  );
  const topbarOverflowActions = useMemo(
    () => genericTopbarContextActions.filter((action) => !topbarModeControls.some((modeAction) => modeAction.id === action.id)),
    [genericTopbarContextActions, topbarModeControls],
  );
  // The navigation shell can render before the lazy Crops page registers its actions.
  const showCropImportExportButton = cropImportExportActions.some(
    (action) => action.id === 'crops-import' || action.id === 'crops-export',
  );
  const mobileTopbarViewActions = useMemo(
    () => topbarModeControls.filter((action) => !action.hidden),
    [topbarModeControls],
  );
  // Whether the current "add" action is the hierarchy (multi-/zero-location)
  // one — used only to gate showMobileTopbarViewActions below; the button
  // itself is already rendered via fieldsGlobalAddAction, and
  // HIERARCHY_CREATE_LOCATION_ACTION_ID is deliberately excluded from
  // genericTopbarContextActions (above) so it never renders a second time.
  const mobileFieldsAddLocationAction = useMemo(
    () => (fieldsGlobalAddAction?.id === HIERARCHY_CREATE_LOCATION_ACTION_ID && !fieldsGlobalAddAction.hidden
      ? fieldsGlobalAddAction
      : null),
    [fieldsGlobalAddAction],
  );
  const activeMobileTopbarViewActionId = mobileTopbarViewActions.find((action) => action.active)?.id ?? null;
  const showMobileTopbarViewActions = isCompactTopbar
    && (isFieldsBedsPage || isCalendarPage)
    && (mobileTopbarViewActions.length > 0
      || (isFieldsBedsPage && (Boolean(mobileFieldsAddLocationAction) || reserveFieldsAddActionSpace)));
  const hasVisibleMobileContextActions = useMemo(
    () => [...topbarModeControls, ...topbarOverflowActions].some((action) => !action.hidden),
    [topbarModeControls, topbarOverflowActions],
  );
  const hasMobileSecondaryRow = useMemo(
    () => (
      !isFieldsBedsPage
      && !isCalendarPage
      && !isCropsPage
      && !isPublicCropLibraryPage
      && (
        hasVisibleMobileContextActions
      )
    ),
    [hasVisibleMobileContextActions, isCalendarPage, isCropsPage, isFieldsBedsPage, isPublicCropLibraryPage],
  );
  const handleCreateProject = async (): Promise<void> => {
    if (!newProjectName.trim() || isCreatingProjectRef.current) {
      return;
    }
    isCreatingProjectRef.current = true;
    setIsCreatingProject(true);
    let createdProject = false;
    let isNavigating = false;
    try {
      const response = await projectAPI.create({
        name: newProjectName.trim(),
        description: '',
        // Only the interface knows the variant; any other client gets the metric default.
        ...(isUsEnglish(i18n.resolvedLanguage ?? i18n.language) ? { unit_system: 'us_customary' as const } : {}),
      });
      createdProject = true;
      await applyProjectContextChange(response.data.id, {
        targetPath: PROJECT_OVERVIEW_ROUTE,
        replace: true,
      });
      isNavigating = true;
    } catch (error) {
      console.error('Error creating project:', error);
      if (createdProject) {
        closeCreateProjectDialog();
      }
      showSnackbar(dataCeilingMessage(error, t) ?? t('projectSwitcher.createError'), 'error');
    } finally {
      if (!isNavigating) {
        isCreatingProjectRef.current = false;
        setIsCreatingProject(false);
      }
    }
  };

  const handleCreateProjectSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!newProjectName.trim() || isCreatingProjectRef.current) {
      return;
    }
    void handleCreateProject();
  };

  const handleCreateDemoProject = useCallback(async (): Promise<void> => {
    if (isCreatingDemoProject) {
      return;
    }
    handleProjectMenuClose();
    if (blockInGuestDemo('createProject')) {
      return;
    }
    setIsCreatingDemoProject(true);
    try {
      await createDemoProjectAndSwitch(switchActiveProject);
      showSnackbar(tCommon('projectOnboarding.demoCreatedHint'), 'success');
      navigate('/app/fields-beds', { replace: true });
    } catch (error) {
      console.error('Error creating demo project:', error);
      showSnackbar(dataCeilingMessage(error, tCommon) ?? tCommon('projectOnboarding.demoCreateError'), 'error');
    } finally {
      setIsCreatingDemoProject(false);
    }
  }, [blockInGuestDemo, handleProjectMenuClose, isCreatingDemoProject, navigate, showSnackbar, switchActiveProject, tCommon]);

  const handleSwitchProject = useCallback(async (projectId: number): Promise<void> => {
    setMobileProjectSwitcherOpen(false);
    handleProjectMenuClose();
    if (projectId === activeProjectId) {
      return;
    }
    setIsSwitchingProject(true);
    try {
      await applyProjectContextChange(projectId);
    } catch (error) {
      console.error('Error switching project:', error);
      showSnackbar(t('projectSwitcher.switchError'), 'error');
    } finally {
      setIsSwitchingProject(false);
    }
  }, [activeProjectId, applyProjectContextChange, handleProjectMenuClose, showSnackbar, t]);

  const navigateRelativePage = useCallback((direction: 1 | -1): void => {
    const currentIndex = KEYBOARD_NAV_ROUTES.indexOf(currentKeyboardRoute);

    if (currentIndex === -1) {
      console.warn(`[keyboard-nav] Unknown route "${currentKeyboardRoute}" (pathname: "${location.pathname}"). Falling back to dashboard.`);
      navigate('/app/dashboard');
      return;
    }

    const nextIndex = (currentIndex + direction + KEYBOARD_NAV_ROUTES.length) % KEYBOARD_NAV_ROUTES.length;
    navigate(KEYBOARD_NAV_ROUTES[nextIndex]);
  }, [currentKeyboardRoute, location.pathname, navigate]);

  const goToNextPage = useCallback((): void => {
    navigateRelativePage(1);
  }, [navigateRelativePage]);

  const goToPreviousPage = useCallback((): void => {
    navigateRelativePage(-1);
  }, [navigateRelativePage]);

  const globalCommands = useMemo(() => createRootCommands({
    currentPath: currentKeyboardRoute,
    activeProjectId,
    memberships,
    onNextPage: goToNextPage,
    onPreviousPage: goToPreviousPage,
    onOpenProjectSettings: handleOpenProjectSettings,
    onOpenCreateProject: handleOpenCreateProject,
    onSwitchProject: (projectId) => { void handleSwitchProject(projectId); },
    onOpenAccountSettings: () => navigate('/app/account-settings'),
    onOpenVersionHistory: () => { void handleOpenProjectHistory(); },
    onLeaveDemoProject: canLeaveDemoProject ? () => { void handleLeaveDemoProject(); } : undefined,
    onLogout: isGuestDemoSession ? undefined : () => { void handleLogout(); },
    onOpenPalette: openPalette,
    onOpenPageHelp: openCurrentPageHelp,
    onOpenShortcutsHelp: openShortcutsHelp,
    onToggleSidebar: toggleSidebarCollapsed,
    isSidebarToggleVisible: () => isDesktopUp,
    labels: {
      nextPage: t('commandPalette.commands.nextPage'),
      previousPage: t('commandPalette.commands.previousPage'),
      openProjectSettings: t('commandPalette.commands.openProjectSettings'),
      createProject: t('commandPalette.commands.createProject'),
      switchProjectPrefix: t('commandPalette.commands.switchProjectPrefix'),
      openAccountSettings: t('commandPalette.commands.openAccountSettings'),
      openVersionHistory: t('commandPalette.commands.openVersionHistory'),
      leaveDemo: t('commandPalette.commands.leaveDemo'),
      logout: t('commandPalette.commands.logout'),
      openPalette: t('commandPalette.label'),
      openPageHelp: t('commandPalette.commands.openPageHelp'),
      openShortcutsHelp: t('commandPalette.commands.openShortcutsHelp'),
      toggleSidebar: t('commandPalette.commands.toggleSidebar'),
    },
  }), [
    activeProjectId,
    currentKeyboardRoute,
    goToNextPage,
    goToPreviousPage,
    handleLeaveDemoProject,
    handleLogout,
    handleOpenCreateProject,
    handleOpenProjectHistory,
    handleOpenProjectSettings,
    handleSwitchProject,
    canLeaveDemoProject,
    isDesktopUp,
    isGuestDemoSession,
    memberships,
    navigate,
    openCurrentPageHelp,
    openPalette,
    openShortcutsHelp,
    t,
    toggleSidebarCollapsed,
  ]);

  const destinationCommands = useMemo<CommandSpec[]>(() => navItems.map(item => ({
    id: `navigation.open.${item.to.split('/').pop()}`, group: 'navigation' as const,
    label: item.accessibleLabel ?? item.label,
    keywords: [item.label, ...item.keywords], contextTags: ['global'],
    isEnabled: () => !shouldDisableNavItem(item, hasActiveProject),
    action: () => { void navigate(item.to); },
  })), [navItems, hasActiveProject, navigate]);
  useRegisterCommands('main-destinations', destinationCommands);
  useRegisterCommands('global-app', globalCommands);
  const isProjectAdmin = activeMembership?.role === 'admin';
  const isSuperuser = Boolean(user?.is_superuser);
  const activeUiLanguage = i18n.resolvedLanguage ?? i18n.language;
  const globalSearchCommands = useMemo<CommandSpec[]>(() => [
    ...createSettingsSearchCommands({
      t: tGlobalSearch,
      context: {
        hasActiveProject,
        isProjectAdmin,
        isSuperuser,
        isGuestDemoSession,
        isDevelopment: import.meta.env.DEV,
        uiLanguage: activeUiLanguage,
      },
      onNavigate: (path, state) => { void navigate(path, { state }); },
    }),
    ...createDocumentationCommands({ t: tGlobalSearch, isSuperuser }),
  ], [activeUiLanguage, hasActiveProject, isGuestDemoSession, isProjectAdmin, isSuperuser, navigate, tGlobalSearch]);
  useRegisterCommands('global-search', globalSearchCommands);

  const sidebarWidth = sidebarCollapsed ? 64 : 240;
  // Account settings are not project-scoped: the page links back to the last
  // project page instead of showing the project navigation.
  const hidesProjectSidebar = location.pathname.startsWith('/app/account-settings');
  useEffect(() => {
    rememberProjectRoute(location.pathname, location.search, location.hash);
  }, [location.hash, location.pathname, location.search]);
  const wrapsPageTitle = location.pathname.startsWith('/app/public-library-moderation')
    || location.pathname.startsWith(NOTIFICATION_HISTORY_ROUTE);
  const currentPageTitle = useMemo(() => {
    const activeItem = navItems.find((item) => isNavItemActive(item, location.pathname));
    if (!activeItem && location.pathname.startsWith('/app/locations')) {
      return t('locations');
    }
    if (!activeItem && location.pathname.startsWith('/app/project-selection')) {
      return t('project.selection');
    }
    if (!activeItem && location.pathname.startsWith('/app/account-settings')) {
      return t('accountSettings');
    }
    if (!activeItem && location.pathname.startsWith('/app/project-settings')) {
      return t('project.settings');
    }
    if (!activeItem && location.pathname.startsWith('/app/public-library-moderation')) {
      return t('publicLibraryModeration');
    }
    if (!activeItem && location.pathname.startsWith(NOTIFICATION_HISTORY_ROUTE)) {
      return tNotifications('history.title');
    }
    return activeItem?.label ?? '';
  }, [location.pathname, navItems, t, tNotifications]);
  useEffect(() => {
    const appName = tCommon('appName');
    document.title = currentPageTitle ? `${currentPageTitle} – ${appName}` : appName;
    return () => {
      document.title = appName;
    };
  }, [currentPageTitle, tCommon]);
  const topbarHelpConfig = useMemo(() => {
    if (location.pathname.startsWith('/app/dashboard')) return { pageKey: 'dashboard' as const, label: t('pageHelp.dashboard') };
    if (location.pathname.startsWith('/app/locations')) return { pageKey: 'locations' as const, label: t('pageHelp.locations') };
    if (isGraphicPlanningPage) return { pageKey: 'graphical' as const, label: t('pageHelp.graphicPlanning') };
    if (location.pathname.startsWith('/app/fields-beds')) return { pageKey: 'areas' as const, label: t('pageHelp.areas') };
    if (location.pathname.startsWith('/app/crops')) return { pageKey: 'crops' as const, label: t('pageHelp.crops') };
    if (location.pathname.startsWith('/app/crop-library')) return { pageKey: 'cropLibrary' as const, label: t('pageHelp.cropLibrary') };
    if (location.pathname.startsWith('/app/public-library-moderation')) return { pageKey: 'moderation' as const, label: t('pageHelp.moderation') };
    if (location.pathname.startsWith('/app/anbauplaene') || location.pathname.startsWith('/app/planting-plans')) return { pageKey: 'plantingPlans' as const, label: t('pageHelp.plantingPlans') };
    if (location.pathname.startsWith('/app/gantt-chart')) return { pageKey: 'calendar' as const, label: t('pageHelp.calendar') };
    if (location.pathname.startsWith('/app/yield-overview')) return { pageKey: 'yieldOverview' as const, label: t('pageHelp.yieldOverview') };
    if (location.pathname.startsWith('/app/seed-demand')) return { pageKey: 'seedDemand' as const, label: t('pageHelp.seedDemand') };
    if (location.pathname.startsWith('/app/young-plant-demand')) return { pageKey: 'youngPlantDemand' as const, label: t('pageHelp.youngPlantDemand') };
    if (location.pathname.startsWith('/app/suppliers')) return { pageKey: 'suppliers' as const, label: t('pageHelp.suppliers') };
    if (location.pathname.startsWith('/app/project-settings')) return { pageKey: 'projectSettings' as const, label: t('pageHelp.projectSettings') };
    return null;
  }, [isGraphicPlanningPage, location.pathname, t]);
  const topbarPrimaryAction = useMemo(() => {
    // The fields-beds "add" action carries a `menuActions` entry for the
    // other hierarchy level (split button), which the generic
    // activeCreateActions path below doesn't model — so it takes priority
    // on this route. The Alt+Shift+N shortcut itself still runs through
    // CommandProvider's own runPrimaryCreateAction independent of this.
    if (isFieldsBedsPage) {
      return fieldsGlobalAddSlot ? {
        label: fieldsGlobalAddSlot.label,
        tooltip: `${fieldsGlobalAddSlot.label} (Alt+Shift+N)`,
        to: '',
        onClick: fieldsGlobalAddAction?.onClick,
        menuActions: fieldsGlobalAddAction?.menuActions,
      } : null;
    }
    if (activeCreateActions.length > 0) {
      const isSingleCreateAction = activeCreateActions.length === 1;
      const primaryCreateAction = activeCreateActions[0];
      const label = isSingleCreateAction ? primaryCreateAction.label : t('commandPalette.createNew');
      return {
        label,
        tooltip: isSingleCreateAction && primaryCreateAction.tooltipOnIconOnly
          ? undefined : `${label} (${primaryCreateAction.shortcut ?? 'Alt+Shift+N'})`,
        onClick: runPrimaryCreateAction,
      };
    }
    return null;
  }, [activeCreateActions, fieldsGlobalAddAction, fieldsGlobalAddSlot, isFieldsBedsPage, runPrimaryCreateAction, t]);
  const handleTopbarPrimaryAction = useCallback((): void => {
    if (!topbarPrimaryAction) {
      return;
    }
    if (topbarPrimaryAction.menuActions && topbarPrimaryAction.menuActions.length > 0) {
      return;
    }
    if (topbarPrimaryAction.onClick) {
      topbarPrimaryAction.onClick();
      return;
    }
    if ('to' in topbarPrimaryAction && topbarPrimaryAction.to) {
      navigate(topbarPrimaryAction.to);
    }
  }, [navigate, topbarPrimaryAction]);

  if (requiresProjectSelectionRedirect) {
    return <Navigate to="/app/project-selection" replace />;
  }

  const secondaryTopbarAction = isFieldsBedsPage && !isPhone;
  const primaryActionButton = (
    topbarPrimaryAction ? (
            topbarPrimaryAction.menuActions && topbarPrimaryAction.menuActions.length > 0 ? (
              <ButtonGroup variant="contained" size="small" sx={{ flexShrink: 0 }}>
                <Button
                  startIcon={<AddIcon fontSize="small" />}
                  onClick={topbarPrimaryAction.onClick}
                  aria-label={topbarPrimaryAction.tooltip ?? topbarPrimaryAction.label}
                  sx={{ textTransform: 'none', whiteSpace: 'nowrap', px: 1.25 }}
                >
                  {topbarPrimaryAction.label}
                </Button>
                <Button
                  aria-label={t('common:actions.moreOptions')}
                  aria-controls={topbarPrimaryActionMenuAnchor ? 'topbar-primary-action-menu' : undefined}
                  aria-haspopup="true"
                  aria-expanded={Boolean(topbarPrimaryActionMenuAnchor)}
                  onClick={(event) => setTopbarPrimaryActionMenuAnchor(event.currentTarget)}
                  sx={{ px: 0.5, minWidth: 28 }}
                >
                  <KeyboardArrowDownIcon
                    fontSize="small"
                    sx={{
                      transition: 'transform 0.15s',
                      transform: topbarPrimaryActionMenuAnchor ? 'rotate(180deg)' : 'none',
                    }}
                  />
                </Button>
              </ButtonGroup>
            ) : (
              <AppTooltip title={reserveFieldsAddActionSpace ? '' : (topbarPrimaryAction.tooltip ?? (isPhone ? topbarPrimaryAction.label : ''))}
                disableInteractive={isFieldsBedsPage}>
                {secondaryTopbarAction ? (
                  // Keep the location slot fixed when Graphic view hides the action.
                  <Button
                    size="small"
                    variant="outlined"
                    color="success"
                    onClick={handleTopbarPrimaryAction}
                    aria-label={topbarPrimaryAction.tooltip ?? topbarPrimaryAction.label}
                    aria-hidden={reserveFieldsAddActionSpace || undefined}
                    tabIndex={reserveFieldsAddActionSpace ? -1 : undefined}
                    sx={{ textTransform: 'none', whiteSpace: 'nowrap', minWidth: 44, minHeight: 44, px: 0.75, '@container growing-areas-topbar (min-width: 66rem)': { px: 1.25 },
                      gap: 0.75, flexShrink: 0, ...(reserveFieldsAddActionSpace && { visibility: 'hidden' }) }}
                  >
                    <AddIcon fontSize="small" />
                    <Box component="span" aria-hidden sx={{ display: 'none',
                      '@container growing-areas-topbar (min-width: 66rem)': { display: 'inline' } }}>
                      {topbarPrimaryAction.label}
                    </Box>
                  </Button>
                ) : (
                <Button
                  size="small"
                  variant="contained"
                  onClick={handleTopbarPrimaryAction}
                  aria-label={topbarPrimaryAction.tooltip ?? topbarPrimaryAction.label}
                  startIcon={!isPhone ? <AddIcon fontSize="small" /> : undefined}
                  sx={{ textTransform: 'none', whiteSpace: 'nowrap', minWidth: isPhone ? 44 : 'auto', minHeight: isPhone ? 44 : 'auto', px: isPhone ? 0.75 : 1.25, flexShrink: 0 }}
                >
                  {isPhone ? <AddIcon fontSize="small" /> : <span>{topbarPrimaryAction.label}</span>}
                </Button>
                )}
              </AppTooltip>
            )
          ) : null
  );
  const titleActionButtons = (
    topbarTitleActions[0]?.id === 'fields-edit-graphically' ? (
      <ResponsiveToolbarAction label={topbarTitleActions[0].label} icon={<MapOutlinedIcon fontSize="small" />}
        labelQuery="@container growing-areas-topbar (min-width: 60rem)" variant="outlined"
        onClick={topbarTitleActions[0].onClick} />
    ) : topbarTitleActions.length > 0 ? (
              isCompactTopbar || (isFieldsBedsPage && !isLargeDesktop) ? (
                <CompactViewSwitch
                  actions={topbarTitleActions}
                  label={isCalendarPage ? t('ganttChart:modeAriaLabel') : t('fields:representation.ariaLabel')}
                  marginLeft={0.5}
                />
              ) : (
              <ButtonGroup
                size="small"
                variant="outlined"
                sx={{ ...segmentedButtonGroupSx, ml: usesTopbarActionRow ? 0 : 1, flexShrink: 0 }}
              >
                {topbarTitleActions.map((action) => {
                  const button = (
                    <Button
                      key={action.id}
                      size="small"
                      variant={action.active ? 'contained' : 'outlined'}
                      color={action.active ? 'success' : 'inherit'}
                      onClick={action.onClick}
                      aria-label={action.ariaLabel ?? action.label}
                      aria-pressed={action.active}
                      disabled={action.disabled}
                      sx={{ ...getSegmentedActionButtonSx({ active: Boolean(action.active), hidden: Boolean(action.hidden) }),
                        ...(isFieldsBedsPage && action.active ? { borderWidth: 1, borderStyle: 'solid' } : {}),
                      }}
                    >
                      {action.label}
                    </Button>
                  );
                  // A shortened label keeps its full name reachable on hover.
                  return action.ariaLabel && action.ariaLabel !== action.label ? (
                    <AppTooltip key={action.id} title={action.ariaLabel}>{button}</AppTooltip>
                  ) : button;
                })}
              </ButtonGroup>
              )
            ) : null
  );
  // View switches and workspace controls beside the title; they share the
  // second row with the page actions when the first row is too narrow.
  const titleControls = topbarWorkspaceControls ? (
    <Box ref={topbarTitleControlsRef} role="toolbar" aria-label={currentPageTitle}
      data-testid="topbar-workspace-controls"
      sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap',
        width: 'max-content',
        maxWidth: '100%', minWidth: 0 }}>
      {titleActionButtons}{topbarWorkspaceControls}
    </Box>
  ) : titleActionButtons && usesTopbarActionRow && !isCompactTopbar ? (
    <Box ref={topbarTitleControlsRef} sx={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0,
      ml: titleControlsInActionRow ? 0 : TOPBAR_TITLE_CONTROLS_MARGIN }}>
      {titleActionButtons}
    </Box>
  ) : titleActionButtons;
  // Page actions sit before the global controls, or lead the second row.
  const pageActions = (
    <>
      {isCropsPage ? (
        <>
          {showCropImportExportButton ? (
            <Button
              size="small"
              variant="outlined"
              aria-label={t('cropActions.openImportExport')}
              aria-controls={cropActionsMenuAnchor ? 'crop-actions-menu' : undefined}
              aria-haspopup="true"
              aria-expanded={Boolean(cropActionsMenuAnchor)}
              onClick={handleCropActionsMenuOpen}
              startIcon={<ImportExportIcon fontSize="small" />}
              endIcon={!isPhone ? <KeyboardArrowDownIcon fontSize="small" /> : undefined}
              sx={{ textTransform: 'none', whiteSpace: 'nowrap', minWidth: isPhone ? 36 : 'auto', px: isPhone ? 0.75 : 1.25, flexShrink: 0 }}
            >
              {isPhone ? null : t('cropActions.importExport')}
            </Button>
          ) : null}
          <Menu
            id="crop-actions-menu"
            anchorEl={cropActionsMenuAnchor}
            open={Boolean(cropActionsMenuAnchor)}
            onClose={handleCropActionsMenuClose}
          >
            {cropLibraryAction ? (
              <MenuItem
                aria-label={cropLibraryAction.ariaLabel ?? cropLibraryAction.label}
                onClick={() => {
                  cropLibraryAction.onClick();
                  handleCropActionsMenuClose();
                }}
                disabled={cropLibraryAction.disabled}
              >
                <ListItemIcon sx={{ minWidth: 32 }}>
                  <NavEmojiIcon emoji={CROP_LIBRARY_EMOJI} sx={{ fontSize: 18, width: 18, height: 18 }} />
                </ListItemIcon>
                <ListItemText primary={cropLibraryAction.label} />
              </MenuItem>
            ) : null}
            {cropImportExportActions.map((action) => (
              <MenuItem
                key={action.id}
                aria-label={action.ariaLabel ?? action.label}
                onClick={() => {
                  action.onClick();
                  handleCropActionsMenuClose();
                }}
                disabled={action.disabled}
              >
                <ListItemText primary={action.label} secondary={action.shortcutHint} />
              </MenuItem>
            ))}
          </Menu>
        </>
      ) : null}
      {isPublicCropLibraryPage && publicLibraryContributionsAction ? (
        <Button
          size="medium"
          variant="outlined"
          onClick={publicLibraryContributionsAction.onClick}
          aria-label={publicLibraryContributionsAction.ariaLabel ?? publicLibraryContributionsAction.label}
          disabled={publicLibraryContributionsAction.disabled}
          sx={{
            ...getStandardActionButtonSx(false),
            flexShrink: 0,
            whiteSpace: 'nowrap',
          }}
        >
          {publicLibraryContributionsAction.label}
        </Button>
      ) : null}
      {isPublicCropLibraryPage && publicLibraryModerationAction ? (
        <>
          <Badge
            badgeContent={publicLibraryModerationAction.badgeContent}
            color="error"
            overlap="rectangular"
            sx={{
              flexShrink: 0,
              ...TOPBAR_BADGE_SX,
            }}
          >
            <Button
              size="medium"
              variant="outlined"
              onClick={(event) => setPublicLibraryModerationMenuAnchor(event.currentTarget)}
              aria-label={publicLibraryModerationAction.ariaLabel ?? publicLibraryModerationAction.label}
              aria-haspopup="true"
              aria-expanded={Boolean(publicLibraryModerationMenuAnchor)}
              disabled={publicLibraryModerationAction.disabled}
              endIcon={<KeyboardArrowDownIcon fontSize="small" />}
              sx={{
                ...getStandardActionButtonSx(false),
                flexShrink: 0,
                whiteSpace: 'nowrap',
              }}
            >
              {publicLibraryModerationAction.label}
            </Button>
          </Badge>
          <Menu
            anchorEl={publicLibraryModerationMenuAnchor}
            open={Boolean(publicLibraryModerationMenuAnchor)}
            onClose={() => setPublicLibraryModerationMenuAnchor(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            {publicLibraryModerationAction.menuActions?.map((action) => (
              <MenuItem
                key={action.id}
                onClick={() => { setPublicLibraryModerationMenuAnchor(null); action.onClick(); }}
                disabled={action.disabled}
                sx={action.destructive ? { color: 'error.main' } : undefined}
              >
                {action.destructive ? (
                  <DeleteOutlineIcon fontSize="small" sx={{ mr: 1, color: 'error.main' }} />
                ) : null}
                {action.label}
              </MenuItem>
            ))}
          </Menu>
        </>
      ) : null}
      {(() => {
        const groups: TopbarContextAction[][] = [];
        // topbarPrimaryAction below already renders the location "add" action (via
        // activeCreateActions), so skip it here to avoid a duplicate button on desktop.
        [...topbarModeControls, ...topbarOverflowActions]
          .filter((action) => action.id !== HIERARCHY_CREATE_LOCATION_ACTION_ID)
          .forEach((action) => {
          const lastGroup = groups[groups.length - 1];
          if (!lastGroup || !action.groupId || lastGroup[0]?.groupId !== action.groupId) {
            groups.push([action]);
            return;
          }
          lastGroup.push(action);
        });
        return groups.map((group, index) => {
          const isSegmentedGroup = group.length > 1 && group[0]?.groupId;
          const content = group.map((action) => {
            const isHierarchyCreateLocationAction = action.id === HIERARCHY_CREATE_LOCATION_ACTION_ID;
            const isStandardAction = action.appearance === 'standard';
            const button = isStandardAction ? (
            <Button
              key={action.id}
              size="medium"
              variant="outlined"
              onClick={action.onClick}
              aria-label={action.ariaLabel ?? action.label}
              disabled={action.disabled}
              sx={{
                ...getStandardActionButtonSx(false),
                flexShrink: 0,
                whiteSpace: 'nowrap',
                ...(action.hidden ? { display: 'none' } : {}),
              }}
            >
              {action.label}
            </Button>
            ) : (
            <Button
              key={action.id}
              size="small"
              variant={isHierarchyCreateLocationAction || action.active ? 'contained' : 'outlined'}
              color={action.active ? 'success' : isHierarchyCreateLocationAction ? 'primary' : 'inherit'}
              onClick={action.onClick}
              aria-label={action.ariaLabel ?? action.label}
              aria-pressed={action.active}
              disabled={action.disabled}
              startIcon={isHierarchyCreateLocationAction && !isPhone ? <AddIcon fontSize="small" /> : undefined}
              sx={isHierarchyCreateLocationAction
                ? {
                  textTransform: 'none',
                  whiteSpace: 'nowrap',
                  minWidth: isPhone ? 36 : 'auto',
                  px: isPhone ? 0.75 : 1.25,
                  flexShrink: 0,
                  ...(action.hidden ? { display: 'none' } : {}),
                }
                : getSegmentedActionButtonSx({
                  active: Boolean(action.active),
                  hidden: Boolean(action.hidden),
                })}
              style={!isHierarchyCreateLocationAction && isMobile ? { minWidth: 0, paddingLeft: 8, paddingRight: 8, fontSize: '0.74rem' } : undefined}
            >
              {isHierarchyCreateLocationAction && isPhone ? <AddIcon fontSize="small" /> : <span>{action.label}</span>}
            </Button>
            );
            return action.tooltip ? (
              <AppTooltip key={action.id} title={action.tooltip}>
                <Box component="span" sx={{ display: 'inline-flex', minWidth: 0 }}>{button}</Box>
              </AppTooltip>
            ) : React.cloneElement(button, { key: action.id });
          });
          return isSegmentedGroup ? (
            <ButtonGroup
              key={`group-${group[0]?.groupId}-${index}`}
              size="small"
              variant="outlined"
              sx={{ ...segmentedButtonGroupSx, flexShrink: 0, minWidth: 0 }}
            >
              {content}
            </ButtonGroup>
          ) : (
            <Box key={`group-${index}`} sx={{ display: 'inline-flex', flexShrink: 1, minWidth: 0 }}>{content}</Box>
          );
        });
      })()}
      {primaryActionButton}
    </>
  );

  return (
    <Box sx={{ display: 'flex', width: '100%', maxWidth: '100%', overflowX: 'hidden', minHeight: '100vh', bgcolor: 'surface.appBackground', position: 'relative', isolation: 'isolate', 'body.sticky-app-bar &': { overflowX: 'clip' } }}>
      {isDesktopUp && !hidesProjectSidebar ? (
        <Box
          component="aside"
          ref={sidebarRegionRef}
          onClick={handleCollapsedSidebarBackgroundClick}
          sx={getNavigationShellSx(sidebarWidth, sidebarCollapsed)}
        >
          <Stack sx={{ height: '100%', minHeight: 0, width: '100%' }}>
            {!sidebarCollapsed ? (
              <Stack direction="row" sx={{ px: 1.5, py: 1, gap: 1,
                alignItems: "center",
                justifyContent: "space-between", }}   >
                <Box
                  component={RouterLink}
                  to="/app/dashboard"
                  aria-label={t('globalMenu.dashboardLink')}
                  title={t('globalMenu.dashboardLink')}
                  sx={navigationLogoLinkSx}
                >
                  <AppIcon size={24} sx={{ borderRadius: 0.5 }} />
                  <Typography
                    variant="subtitle2"
                    noWrap
                    sx={navigationLogoTextSx}
                  >
                    {t('common:appName')}
                  </Typography>
                </Box>
                <AppTooltip
                  title={t('globalMenu.closeSidebar')}
                  placement="right"
                  enterDelay={350}
                  slotProps={{ tooltip: { sx: navigationTooltipSx } }}
                >
                  <IconButton
                    ref={collapseSidebarBtnRef}
                    aria-label={t('globalMenu.collapseSidebar')}
                    onClick={toggleSidebarCollapsed}
                    size="small"
                    sx={getNavigationToggleButtonSx('w-resize')}
                  >
                    <PanelLeft size={18} strokeWidth={1.8} />
                  </IconButton>
                </AppTooltip>
              </Stack>
            ) : (
              <Stack direction="row" sx={{ py: 1, mb: 0.75,
                alignItems: "center",
                justifyContent: "center", }}   >
                <AppTooltip
                  title={t('globalMenu.openSidebar')}
                  placement="right"
                  enterDelay={350}
                  slotProps={{ tooltip: { sx: navigationTooltipSx } }}
                >
                  <IconButton
                    ref={expandSidebarBtnRef}
                    aria-label={t('globalMenu.expandSidebar')}
                    onClick={toggleSidebarCollapsed}
                    size="small"
                    sx={getNavigationToggleButtonSx('e-resize')}
                  >
                    <PanelLeft size={18} strokeWidth={1.8} />
                  </IconButton>
                </AppTooltip>
              </Stack>
            )}
            <List sx={{ px: 1, pt: 0.5, pb: 1, flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}>
              <NavigationSections
                items={navItems}
                collapsed={sidebarCollapsed}
                renderItem={(item) => {
                  const isActive = isNavItemActive(item, location.pathname);
                  const disabled = shouldDisableNavItem(item, hasActiveProject);
                  return (
                    <ListItem key={item.to} disablePadding>
                      <NavListItem
                        to={item.to}
                        label={item.shortLabel}
                        accessibleLabel={withStage(item.accessibleLabel ?? item.shortLabel, item.stage)}
                        badge={item.stage && t(`stage.${item.stage}`)}
                        icon={item.icon}
                        isActive={isActive}
                        disabled={disabled}
                        disabledTooltip={t('disabledNoProjectTooltip')}
                        itemSx={getNavigationItemSx(isActive, sidebarCollapsed, disabled, Boolean(item.group))}
                        iconSx={getNavigationIconSx(sidebarCollapsed, disabled)}
                        textProps={!sidebarCollapsed ? getNavigationTextProps(isActive, disabled) : undefined}
                        enabledTooltip={sidebarCollapsed ? withStage(item.label, item.stage) : undefined}
                        help={item.stage && t(`stage.${item.stage}Help`)}
                      />
                    </ListItem>
                  );
                }}
              />
            </List>
          </Stack>
        </Box>
      ) : null}
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: 'surface.contentBackground' }}>
      {/* Screen-reader navigation links: kept out of the Tab order, which runs
          from the sidebar straight into the topbar, so focus never lands on
          an invisible stop. */}
      <Box sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
        {navItems.map((item) => {
          const srLinkLabel = item.to === '/app/dashboard' ? t('globalMenu.dashboardLink') : withStage(item.label, item.stage);
          if (shouldDisableNavItem(item, hasActiveProject)) {
            return (
              <span key={`sr-${item.to}`} aria-disabled="true">
                <span>{item.label}</span> ({t('disabledNoProjectTooltip')})
              </span>
            );
          }
          return <RouterLink key={`sr-${item.to}`} to={item.to} aria-label={srLinkLabel} tabIndex={-1}>{item.label}</RouterLink>;
        })}
      </Box>
      <AppBar
        ref={topbarRegionRef}
        position="sticky"
        color="inherit"
        elevation={0}
        sx={{
          borderBottom: '1px solid', borderColor: 'surface.surfaceBorder',
          bgcolor: 'surface.topbarBackground', backdropFilter: 'saturate(120%) blur(2px)',
          ...(topbarWorkspaceControls ? { containerType: 'inline-size', containerName: 'workspace-topbar' } : {}),
          ...(isFieldsBedsPage ? { containerType: 'inline-size', containerName: 'growing-areas-topbar' } : {}),
        }}
      >
        <Toolbar
          ref={controlsToolbarRef}
          variant="dense"
          sx={{
            minHeight: 56,
            gap: 1,
            py: 0.5,
            px: { xs: 0, sm: 2, md: 3 },
            flexWrap: 'nowrap',
            minWidth: 0,
            maxWidth: '100%',
            // No `overflow` set here on purpose: per the CSS Overflow spec, a
            // container with overflow-x: hidden and overflow-y: visible has its
            // overflow-y computed as `auto` instead (browsers can't mix hidden
            // and true visible across axes), which still clips the moderation
            // badge poking above this row. The page-level Box's overflowX:
            // hidden (RootLayout's outer wrapper) already guards against a
            // horizontal scrollbar; nothing here needs its own clip.
          }}
        >
          {!isDesktopUp ? <IconButton data-testid="mobile-navigation-trigger" aria-label={t('globalMenu.openMobileMenu')} onClick={() => setMobileNavOpen(true)} sx={{ width: COMPACT_TOPBAR_TOGGLE_SIZE, height: COMPACT_TOPBAR_TOGGLE_SIZE }}><MenuIcon /></IconButton> : null}
          <Box ref={topbarTitleGroupRef} sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.5,
            minWidth: isCalendarPage && !isDesktopUp ? 'min-content' : 0,
            width: 'max-content',
            maxWidth: { xs: 240, sm: 280, md: 400, lg: 480 },
            // From 1024px the topbar has room for the longest title plus the
            // calendar mode toggle (fr/es/en); below that md keeps its 400px cap.
            [`@media (min-width: 1024px) and (max-width: ${theme.breakpoints.values.lg - 0.05}px)`]: { maxWidth: 500 },
            flex: { xs: '0 1 max-content', md: isFieldsBedsPage ? '0 1 max-content' : '0 0 max-content' },
            flexWrap: 'nowrap',
            overflow: topbarWorkspaceControls ? 'visible' : 'hidden',
            ...(topbarWorkspaceControls ? { maxWidth: 'none' } : {}),
 }}>
            {!isDesktopUp ? (
              <OverflowTooltip title={currentPageTitle}>
                <Typography
                  ref={controlsTitleRef}
                  component="h1"
                  variant="subtitle1"
                  noWrap={!isCalendarPage && !wrapsPageTitle}
                  sx={{
                    minWidth: isCalendarPage ? 'min-content' : 0,
                    maxWidth: { xs: wrapsPageTitle ? 240 : 180, sm: wrapsPageTitle ? 280 : 220 },
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: isCalendarPage || wrapsPageTitle ? 'normal' : 'nowrap',
                    overflowWrap: wrapsPageTitle ? 'anywhere' : undefined,
                    fontSize: { xs: '0.98rem', sm: '1.02rem' },
                    fontWeight: 600,
                    lineHeight: 1.2,
                    flexShrink: 1,
                  }}
                >
                  {currentPageTitle}
                </Typography>
              </OverflowTooltip>
            ) : (
              <OverflowTooltip title={currentPageTitle}>
                <Typography
                  ref={controlsTitleRef}
                  component="h1"
                  variant="h5"
                  noWrap={!wrapsPageTitle}
                  sx={{
                    minWidth: 0,
                    maxWidth: { sm: 260, md: 360, lg: 440 },
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: wrapsPageTitle ? 'normal' : 'nowrap',
                    overflowWrap: wrapsPageTitle ? 'anywhere' : undefined,
                    fontSize: { xs: '1rem', md: '1.25rem' },
                    fontWeight: 600,
                    lineHeight: 1.15,
                  }}
                >
                  {currentPageTitle}
                </Typography>
              </OverflowTooltip>
            )}
            {topbarHelpConfig ? (
              // The trigger button moves into the "Mehr" menu on the compact
              // topbar (see GlobalMenu's "Hilfe zu dieser Seite" entry) to
              // save space; PageHelp itself stays mounted either way so its
              // window 'ofp:open-page-help' listener (used by both that menu
              // entry and the command palette) keeps working.
              <Box sx={{ display: isCompactTopbar ? 'none' : 'inline-flex' }}>
                <PageHelp pageKey={topbarHelpConfig.pageKey} ariaLabel={t('pageHelp.openAria', { label: topbarHelpConfig.label })} tooltip={topbarHelpConfig.label} />
              </Box>
            ) : null}
            {titleControlsInActionRow ? null : titleControls}
          </Box>
          {!isCompactTopbar ? (
          <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minWidth: 0, maxWidth: '100%', flex: isFieldsBedsPage ? '1 1 auto' : 1, position: 'relative', zIndex: 1 }}>
            {pageActionsInActionRow ? null : (
            <Box ref={pageActionsRef} sx={{ display: 'flex', alignItems: 'center', gap: TOPBAR_ACTION_GROUP_GAP, minWidth: isFieldsBedsPage ? 'max-content' : 0, flex: 1, justifyContent: 'flex-end', pr: 0.5 }}>
              {pageActions}
            </Box>
            )}
          {topbarPrimaryAction?.menuActions && topbarPrimaryAction.menuActions.length > 0 ? (
            <Menu
              id="topbar-primary-action-menu"
              anchorEl={topbarPrimaryActionMenuAnchor}
              open={Boolean(topbarPrimaryActionMenuAnchor)}
              onClose={() => setTopbarPrimaryActionMenuAnchor(null)}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
              transformOrigin={{ vertical: 'top', horizontal: 'right' }}
              slotProps={{
                paper: {
                  sx: {
                    mt: 0.5,
                    minWidth: topbarPrimaryActionMenuAnchor?.parentElement?.offsetWidth,
                  },
                },
              }}
            >
              {topbarPrimaryAction.menuActions.map((action) => (
                <MenuItem
                  key={action.id}
                  onClick={() => {
                    setTopbarPrimaryActionMenuAnchor(null);
                    action.onClick();
                  }}
                  disabled={action.disabled}
                >
                  <ListItemIcon sx={{ minWidth: 32 }}>
                    <AddIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText primary={action.label} />
                </MenuItem>
              ))}
            </Menu>
          ) : null}
            <Box ref={globalControlsRef} sx={{ display: 'flex', alignItems: 'center', gap: TOPBAR_OVERFLOW_MENU_GAP, ml: TOPBAR_ACTION_GROUP_GAP, flexShrink: isFieldsBedsPage ? 1 : 0, minWidth: isFieldsBedsPage ? 0 : undefined }}>
          {/* Season switcher, project switcher, and the notification bell
              read as one "status" cluster — tighter gap than the group's own
              separation from the primary action button before it (this Box's
              ml plus the action group's pr) and from the "Mehr" overflow menu
              after it. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: TOPBAR_STATUS_CLUSTER_GAP, minWidth: isFieldsBedsPage ? 0 : undefined }}>
          {hasActiveProject ? (
            <SeasonSwitcher
              buttonRef={seasonSwitcherButtonRef}
              controller={activeSeason}
              onOpenProjectSettings={handleOpenProjectSettings}
              onOpenCreateSuggestion={requestSeasonCreation}
              onOpenCopyData={setSeasonCopyTargetId}
              isPhone={isPhone}
              buttonPx={TOPBAR_STATUS_BUTTON_PX}
            />
          ) : null}
          <Button
            aria-label={t('projectSwitcher.ariaLabel')}
            aria-controls={projectMenuAnchor ? 'project-switcher-menu' : undefined}
            aria-haspopup="true"
            onClick={handleProjectMenuOpen}
            size="small"
            disabled={isSwitchingProject}
            sx={{
              color: 'text.primary',
              textTransform: 'none',
              maxWidth: isFieldsBedsPage ? { xs: 120, md: 155, lg: 320 } : { xs: 210, sm: 190, md: 240, lg: 320 },
              minWidth: 0,
              px: TOPBAR_STATUS_BUTTON_PX,
            }}
            startIcon={<NavEmojiIcon emoji="📁" />}
            endIcon={!isPhone ? <KeyboardArrowDownIcon fontSize="small" /> : undefined}
          >
            {/* The class name carries no styling — it is the selector
                e2e/onboarding-demo-project.spec.ts uses to read the active
                project name out of the topbar. */}
            <TruncatedTextWithTooltip
              text={activeProjectLabel}
              className="project-switcher-label"
            />
          </Button>
          <ProjectMenu
            anchorEl={projectMenuAnchor}
            open={Boolean(projectMenuAnchor)}
            memberships={memberships}
            activeProjectId={activeProjectId}
            isSwitchingProject={isSwitchingProject}
            isCreatingDemoProject={isCreatingDemoProject}
            deletedProjectsCount={deletedProjectsCount}
            onClose={handleProjectMenuClose}
            onSwitchProject={handleSwitchProject}
            onOpenProjectSettings={handleOpenProjectSettings}
            onOpenProjectSelection={handleOpenProjectSelectionPage}
            onOpenCreateProject={handleOpenCreateProject}
            onCreateDemoProject={() => { void handleCreateDemoProject(); }}
            onOpenProjectTrash={handleOpenProjectTrash}
            t={t}
          />
          <GlobalSearchButton label={t('commandPalette.label')} size={TOPBAR_STATUS_ICON_SIZE} onOpen={openPalette} />
          <NotificationBell controller={notifications} buttonSize={TOPBAR_STATUS_ICON_SIZE} />
          </Box>
          <IconButton
            ref={globalMenuButtonRef}
            aria-label={whatsNewUnread
              ? t('navigation:globalMenu.moreActionsWithUpdates')
              : t('navigation:globalMenu.moreActions')}
            aria-controls={globalMenuAnchor ? 'global-actions-menu' : undefined}
            aria-haspopup="true"
            onClick={handleGlobalMenuOpen}
            size="small"
            sx={MORE_MENU_BUTTON_SX}
          >
            <Badge variant="dot" color="primary" overlap="circular" invisible={!whatsNewUnread}>
              <MoreVertIcon fontSize="small" />
            </Badge>
          </IconButton>
          <GlobalMenu
            anchorEl={globalMenuAnchor}
            open={Boolean(globalMenuAnchor)}
            historyLoading={projectHistory.loading}
            userLabel={user?.email || user?.display_label || ''}
            isMobile={false}
            onClose={handleGlobalMenuClose}
            onOpenProjectSwitcher={handleOpenMobileProjectSwitcher}
            onOpenCreateProject={handleOpenCreateProject}
            onOpenProjectSettings={handleOpenProjectSettings}
            onOpenProjectHistory={handleOpenProjectHistory}
            onOpenAccountSettings={() => navigateFromGlobalMenu('/app/account-settings')}
            onOpenShortcuts={handleOpenShortcuts}
            onOpenHelp={openGlobalHelp}
            onOpenFeedback={openFeedbackDialog}
            onOpenWhatsNew={whatsNew?.openHistory}
            whatsNewUnread={whatsNewUnread}
            canLeaveDemoProject={canLeaveDemoProject}
            isGuestDemoSession={isGuestDemoSession}
            onLeaveDemoProject={handleLeaveDemoProject}
            onLogout={handleLogout}
            t={t}
          />
            </Box>
          </Box>
          ) : (
            <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: isCropsPage ? 0.25 : TOPBAR_ACTION_GROUP_GAP, flexShrink: 0 }}>
              {isCropsPage ? (
                <>
                  {showCropImportExportButton ? (
                    <AppTooltip title={t('cropActions.openImportExport')} enterTouchDelay={0}>
                      <IconButton
                        size="small"
                        aria-label={t('cropActions.openImportExport')}
                        aria-controls={cropActionsMenuAnchor ? 'crop-actions-menu-mobile' : undefined}
                        aria-haspopup="true"
                        aria-expanded={Boolean(cropActionsMenuAnchor)}
                        onClick={handleCropActionsMenuOpen}
                        sx={{
                          width: COMPACT_TOPBAR_TOGGLE_SIZE,
                          height: COMPACT_TOPBAR_TOGGLE_SIZE,
                          flexShrink: 0,
                          color: 'text.primary',
                          mr: 0.5,
                          '& .MuiSvgIcon-root': { fontSize: 24 },
                        }}
                      >
                        <ImportExportIcon />
                      </IconButton>
                    </AppTooltip>
                  ) : null}
                  <Menu
                    id="crop-actions-menu-mobile"
                    anchorEl={cropActionsMenuAnchor}
                    open={Boolean(cropActionsMenuAnchor)}
                    onClose={handleCropActionsMenuClose}
                  >
                    {cropLibraryAction ? (
                      <MenuItem
                        aria-label={cropLibraryAction.ariaLabel ?? cropLibraryAction.label}
                        onClick={() => {
                          cropLibraryAction.onClick();
                          handleCropActionsMenuClose();
                        }}
                        disabled={cropLibraryAction.disabled}
                      >
                        <ListItemIcon sx={{ minWidth: 32 }}>
                          <NavEmojiIcon emoji={CROP_LIBRARY_EMOJI} sx={{ fontSize: 18, width: 18, height: 18 }} />
                        </ListItemIcon>
                        <ListItemText primary={cropLibraryAction.label} />
                      </MenuItem>
                    ) : null}
                    {cropImportExportActions.map((action) => (
                      <MenuItem
                        key={`mobile-primary-${action.id}`}
                        aria-label={action.ariaLabel ?? action.label}
                        onClick={() => {
                          action.onClick();
                          handleCropActionsMenuClose();
                        }}
                        disabled={action.disabled}
                      >
                        <ListItemText primary={action.label} secondary={action.shortcutHint} />
                      </MenuItem>
                    ))}
                  </Menu>
                </>
              ) : null}
              {isPublicCropLibraryPage && publicLibraryContributionsAction ? (
                <AppTooltip title={publicLibraryContributionsAction.label} enterTouchDelay={0}>
                  <Box component="span" sx={{ display: 'inline-flex' }}>
                    <IconButton
                      size="small"
                      onClick={publicLibraryContributionsAction.onClick}
                      aria-label={publicLibraryContributionsAction.ariaLabel ?? publicLibraryContributionsAction.label}
                      sx={{
                        width: COMPACT_TOPBAR_TOGGLE_SIZE,
                        height: COMPACT_TOPBAR_TOGGLE_SIZE,
                        flexShrink: 0,
                        color: 'text.primary',
                        '& .MuiSvgIcon-root': { fontSize: 24 },
                      }}
                      disabled={publicLibraryContributionsAction.disabled}
                    >
                      <ListAltOutlinedIcon />
                    </IconButton>
                  </Box>
                </AppTooltip>
              ) : null}
              {isPublicCropLibraryPage && publicLibraryModerationAction ? (
                <>
                  <AppTooltip title={publicLibraryModerationAction.label} enterTouchDelay={0}>
                    <Box component="span" sx={{ display: 'inline-flex' }}>
                      <IconButton
                        size="small"
                        onClick={(event) => setPublicLibraryModerationMenuAnchor(event.currentTarget)}
                        aria-label={publicLibraryModerationAction.ariaLabel ?? publicLibraryModerationAction.label}
                        sx={{
                          width: COMPACT_TOPBAR_TOGGLE_SIZE,
                          height: COMPACT_TOPBAR_TOGGLE_SIZE,
                          flexShrink: 0,
                          color: 'text.primary',
                          '& .MuiSvgIcon-root': { fontSize: 24 },
                        }}
                        disabled={publicLibraryModerationAction.disabled}
                      >
                        <Badge
                          badgeContent={publicLibraryModerationAction.badgeContent}
                          color="error"
                          overlap="circular"
                          sx={TOPBAR_BADGE_SX}
                        >
                          <GavelIcon />
                        </Badge>
                      </IconButton>
                    </Box>
                  </AppTooltip>
                  <Menu
                    anchorEl={publicLibraryModerationMenuAnchor}
                    open={Boolean(publicLibraryModerationMenuAnchor)}
                    onClose={() => setPublicLibraryModerationMenuAnchor(null)}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                    transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                  >
                    {publicLibraryModerationAction.menuActions?.map((action) => (
                      <MenuItem
                        key={action.id}
                        onClick={() => { setPublicLibraryModerationMenuAnchor(null); action.onClick(); }}
                        disabled={action.disabled}
                        sx={action.destructive ? { color: 'error.main' } : undefined}
                      >
                        {action.destructive ? (
                          <DeleteOutlineIcon fontSize="small" sx={{ mr: 1, color: 'error.main' }} />
                        ) : null}
                        {action.label}
                      </MenuItem>
                    ))}
                  </Menu>
                </>
              ) : null}
              {showMobileTopbarViewActions ? (
                <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: TOPBAR_ACTION_GROUP_GAP, flexShrink: 0 }}>
                  {mobileTopbarViewActions.length > 0 ? (
                    <ToggleButtonGroup
                      exclusive
                      size="small"
                      value={activeMobileTopbarViewActionId}
                      aria-label={isCalendarPage ? t('ganttChart:modeAriaLabel') : t('fields:representation.ariaLabel')}
                      sx={{
                        flexShrink: 0,
                        '& .MuiToggleButton-root': {
                          width: COMPACT_TOPBAR_TOGGLE_SIZE,
                          height: COMPACT_TOPBAR_TOGGLE_SIZE,
                          p: 0,
                          borderColor: 'divider',
                          color: 'text.primary',
                          '&.Mui-selected': {
                            bgcolor: 'success.main',
                            color: 'success.contrastText',
                            borderColor: 'success.dark',
                            borderWidth: 2,
                            boxShadow: 1,
                          },
                          '&.Mui-selected:hover': {
                            bgcolor: 'success.dark',
                          },
                        },
                      }}
                    >
                      {mobileTopbarViewActions.map((action) => {
                        const icon = action.id === 'calendar-view-mode-occupancy'
                          ? <EventNoteOutlinedIcon fontSize="small" />
                          : action.id === 'calendar-view-mode-seedlings' ? <LocalFloristOutlinedIcon fontSize="small" /> : null;
                        return (
                          <AppTooltip key={action.id} title={action.tooltip ?? action.label} describeChild enterTouchDelay={0}>
                            <ToggleButton
                              value={action.id}
                              aria-label={action.ariaLabel ?? action.label}
                              onClick={action.onClick}
                              disabled={action.disabled}
                            >
                              {icon}
                            </ToggleButton>
                          </AppTooltip>
                        );
                      })}
                    </ToggleButtonGroup>
                  ) : null}
                  {isFieldsBedsPage && fieldsGlobalAddAction ? (
                    <AppTooltip title={fieldsGlobalAddAction.ariaLabel ?? fieldsGlobalAddAction.label} enterTouchDelay={0} disableInteractive>
                      <IconButton
                        size="small"
                        aria-label={fieldsGlobalAddAction.ariaLabel ?? fieldsGlobalAddAction.label}
                        onClick={(event) => {
                          if (fieldsGlobalAddAction.menuActions && fieldsGlobalAddAction.menuActions.length > 0) {
                            setTopbarPrimaryActionMenuAnchor(event.currentTarget);
                          } else {
                            fieldsGlobalAddAction.onClick();
                          }
                        }}
                        disabled={fieldsGlobalAddAction.disabled}
                        sx={{
                          width: COMPACT_TOPBAR_TOGGLE_SIZE,
                          height: COMPACT_TOPBAR_TOGGLE_SIZE,
                          bgcolor: 'success.main',
                          color: 'success.contrastText',
                          boxShadow: 1,
                          '&:hover': {
                            bgcolor: 'success.dark',
                          },
                          '&.Mui-disabled': {
                            bgcolor: 'action.disabledBackground',
                            color: 'action.disabled',
                          },
                        }}
                      >
                        <AddIcon fontSize="small" />
                      </IconButton>
                    </AppTooltip>
                  ) : isFieldsBedsPage && reserveFieldsAddActionSpace ? (
                    <Box aria-hidden sx={{ width: COMPACT_TOPBAR_TOGGLE_SIZE, height: COMPACT_TOPBAR_TOGGLE_SIZE, flexShrink: 0 }} />
                  ) : null}
                </Box>
              ) : null}
              {topbarPrimaryAction && !showMobileTopbarViewActions ? (
                <AppTooltip title={topbarPrimaryAction.tooltip ?? topbarPrimaryAction.label} disableInteractive={isFieldsBedsPage}>
                  <Button
                    size="small"
                    variant="contained"
                    onClick={(event) => {
                      if (topbarPrimaryAction.menuActions && topbarPrimaryAction.menuActions.length > 0) {
                        setTopbarPrimaryActionMenuAnchor(event.currentTarget);
                        return;
                      }
                      handleTopbarPrimaryAction();
                    }}
                    aria-label={topbarPrimaryAction.tooltip ?? topbarPrimaryAction.label}
                    aria-controls={topbarPrimaryActionMenuAnchor ? 'topbar-primary-action-menu' : undefined}
                    aria-haspopup={topbarPrimaryAction.menuActions && topbarPrimaryAction.menuActions.length > 0 ? 'true' : undefined}
                    aria-expanded={Boolean(topbarPrimaryActionMenuAnchor)}
                    sx={{ textTransform: 'none', minWidth: COMPACT_TOPBAR_TOGGLE_SIZE, px: 0.75, minHeight: COMPACT_TOPBAR_TOGGLE_SIZE }}
                  >
                    <AddIcon fontSize="small" />
                  </Button>
                </AppTooltip>
              ) : null}
              {topbarPrimaryAction?.menuActions && topbarPrimaryAction.menuActions.length > 0 ? (
                <Menu
                  id="topbar-primary-action-menu"
                  anchorEl={topbarPrimaryActionMenuAnchor}
                  open={Boolean(topbarPrimaryActionMenuAnchor)}
                  onClose={() => setTopbarPrimaryActionMenuAnchor(null)}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                  slotProps={{ paper: { sx: { mt: 0.5 } } }}
                >
                  {topbarPrimaryAction.menuActions.map((action) => (
                    <MenuItem
                      key={action.id}
                      onClick={() => {
                        setTopbarPrimaryActionMenuAnchor(null);
                        action.onClick();
                      }}
                      disabled={action.disabled}
                    >
                      <ListItemIcon sx={{ minWidth: 32 }}>
                        <AddIcon fontSize="small" />
                      </ListItemIcon>
                      <ListItemText primary={action.label} />
                    </MenuItem>
                  ))}
                </Menu>
              ) : null}
              {/* Tight sub-group so the season switcher always sits directly
                  next to "Mehr", regardless of the outer group's spacing. */}
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, flexShrink: 0 }}>
                <GlobalSearchButton label={t('commandPalette.label')} size={COMPACT_TOPBAR_TOGGLE_SIZE} onOpen={openPalette} />
                <ConnectionStatusIndicator size={COMPACT_TOPBAR_TOGGLE_SIZE} hideWhenOnline />
                {hasActiveProject ? (
                  <SeasonSwitcher
                    buttonRef={seasonSwitcherButtonRef}
                    controller={activeSeason}
                    onOpenProjectSettings={handleOpenProjectSettings}
                    onOpenCreateSuggestion={requestSeasonCreation}
                    onOpenCopyData={setSeasonCopyTargetId}
                    isPhone={isPhone}
                  />
                ) : null}
                <IconButton
                  ref={globalMenuButtonRef}
                  aria-label={notifications.unreadCount > 0
                    ? tNotifications('bell.unreadAriaLabel', { unread: notifications.unreadCount })
                    : whatsNewUnread ? t('globalMenu.moreActionsWithUpdates') : t('globalMenu.moreActions')}
                  aria-controls={globalMenuAnchor ? 'global-actions-menu' : undefined}
                  aria-haspopup="true"
                  onClick={handleGlobalMenuOpen}
                  sx={{ ...MORE_MENU_BUTTON_SX, width: COMPACT_TOPBAR_TOGGLE_SIZE, height: COMPACT_TOPBAR_TOGGLE_SIZE }}
                >
                  {/* The compact topbar has no room for its own bell, so the
                      unread signal rides on the menu that holds the entries. */}
                  {notifications.unreadCount > 0 ? (
                    <Badge badgeContent={notifications.unreadCount} color="error" overlap="circular">
                      <MoreVertIcon />
                    </Badge>
                  ) : (
                    <Badge variant="dot" color="primary" overlap="circular" invisible={!whatsNewUnread}>
                      <MoreVertIcon />
                    </Badge>
                  )}
                </IconButton>
              </Box>
              <GlobalMenu
                anchorEl={globalMenuAnchor}
                open={Boolean(globalMenuAnchor)}
                historyLoading={projectHistory.loading}
                userLabel={user?.email || user?.display_label || ''}
                isMobile={isCompactTopbar}
                notificationItems={isCompactTopbar ? notificationMenuItems : undefined}
                onClose={handleGlobalMenuClose}
                onOpenProjectSwitcher={handleOpenMobileProjectSwitcher}
                onOpenCreateProject={handleOpenCreateProject}
                onOpenProjectSettings={handleOpenProjectSettings}
                onOpenProjectHistory={handleOpenProjectHistory}
                onOpenAccountSettings={() => navigateFromGlobalMenu('/app/account-settings')}
                onOpenShortcuts={handleOpenShortcuts}
                onOpenHelp={openGlobalHelp}
                onOpenFeedback={openFeedbackDialog}
                onOpenWhatsNew={whatsNew?.openHistory}
                whatsNewUnread={whatsNewUnread}
                onOpenPageHelp={openCurrentPageHelp}
                pageHelpAvailable={Boolean(topbarHelpConfig)}
                canLeaveDemoProject={canLeaveDemoProject}
                isGuestDemoSession={isGuestDemoSession}
                onLeaveDemoProject={handleLeaveDemoProject}
                onLogout={handleLogout}
                t={t}
              />
            </Box>
          )}
        </Toolbar>
        {(titleControlsInActionRow && titleControls) || pageActionsInActionRow ? (
          <Box data-testid="topbar-workspace-row" sx={{ px: { xs: 1, sm: 2, md: 3 }, pb: 1, minWidth: 0,
            display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: TOPBAR_ACTION_GROUP_GAP, rowGap: 1 }}>
            {titleControlsInActionRow ? titleControls : null}
            {pageActionsInActionRow ? (
              <Box ref={pageActionsRef} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: TOPBAR_ACTION_GROUP_GAP, minWidth: 0, pr: 0.5 }}>
                {pageActions}
              </Box>
            ) : null}
          </Box>
        ) : null}
        {isCompactTopbar && hasMobileSecondaryRow ? (
          <Box
            sx={{
              px: 0,
              pb: 0.5,
              overflowX: 'hidden',
              overflowY: 'visible',
              whiteSpace: 'normal',
              '&::-webkit-scrollbar': { display: 'none' },
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: TOPBAR_ACTION_GROUP_GAP, minHeight: COMPACT_TOPBAR_TOGGLE_SIZE, flexWrap: 'wrap', whiteSpace: 'normal', width: '100%' }}>
              {isCropsPage ? (
                <>
                  {showCropImportExportButton ? (
                    <AppTooltip title={t('cropActions.openImportExport')} enterTouchDelay={0}>
                      <IconButton
                        aria-label={t('cropActions.openImportExport')}
                        aria-controls={cropActionsMenuAnchor ? 'crop-actions-menu-mobile' : undefined}
                        aria-haspopup="true"
                        aria-expanded={Boolean(cropActionsMenuAnchor)}
                        onClick={handleCropActionsMenuOpen}
                        sx={{ color: 'text.primary', width: COMPACT_TOPBAR_TOGGLE_SIZE, height: COMPACT_TOPBAR_TOGGLE_SIZE }}
                      >
                        <ImportExportIcon />
                      </IconButton>
                    </AppTooltip>
                  ) : null}
                  <Menu
                    id="crop-actions-menu-mobile"
                    anchorEl={cropActionsMenuAnchor}
                    open={Boolean(cropActionsMenuAnchor)}
                    onClose={handleCropActionsMenuClose}
                  >
                    {cropLibraryAction ? (
                      <MenuItem
                        aria-label={cropLibraryAction.ariaLabel ?? cropLibraryAction.label}
                        onClick={() => {
                          cropLibraryAction.onClick();
                          handleCropActionsMenuClose();
                        }}
                        disabled={cropLibraryAction.disabled}
                      >
                        <ListItemIcon sx={{ minWidth: 32 }}>
                          <NavEmojiIcon emoji={CROP_LIBRARY_EMOJI} sx={{ fontSize: 18, width: 18, height: 18 }} />
                        </ListItemIcon>
                        <ListItemText primary={cropLibraryAction.label} />
                      </MenuItem>
                    ) : null}
                    {cropImportExportActions.map((action) => (
                      <MenuItem
                        key={`mobile-${action.id}`}
                        aria-label={action.ariaLabel ?? action.label}
                        onClick={() => {
                          action.onClick();
                          handleCropActionsMenuClose();
                        }}
                        disabled={action.disabled}
                      >
                        <ListItemText primary={action.label} secondary={action.shortcutHint} />
                      </MenuItem>
                    ))}
                  </Menu>
                </>
              ) : null}
              {(() => {
                const groups: TopbarContextAction[][] = [];
                [...topbarModeControls, ...topbarOverflowActions].forEach((action) => {
                  const lastGroup = groups[groups.length - 1];
                  if (!lastGroup || !action.groupId || lastGroup[0]?.groupId !== action.groupId) {
                    groups.push([action]);
                    return;
                  }
                  lastGroup.push(action);
                });
                const visibleGroups = isVeryNarrowMobile ? groups.slice(0, 2) : groups;
                const overflowGroups = isVeryNarrowMobile ? groups.slice(2) : [];
                const visibleNodes = visibleGroups.map((group, index) => {
                  const isSegmentedGroup = group.length > 1 && group[0]?.groupId;
                  const content = group.map((action) => {
                    const isHierarchyCreateLocationAction = action.id === HIERARCHY_CREATE_LOCATION_ACTION_ID;
                    if (action.appearance === 'standard') {
                      return (
                        <Button
                          key={action.id}
                          size="medium"
                          variant="outlined"
                          onClick={action.onClick}
                          aria-label={action.ariaLabel ?? action.label}
                          disabled={action.disabled}
                          sx={{
                            ...getStandardActionButtonSx(false),
                            flexShrink: 0,
                            whiteSpace: 'nowrap',
                            ...(action.hidden ? { display: 'none' } : {}),
                          }}
                        >
                          {action.label}
                        </Button>
                      );
                    }
                    return (
                      <Button
                        key={action.id}
                        size="small"
                        variant={isHierarchyCreateLocationAction || action.active ? 'contained' : 'outlined'}
                        color={action.active ? 'success' : isHierarchyCreateLocationAction ? 'primary' : 'inherit'}
                        onClick={action.onClick}
                        aria-label={action.ariaLabel ?? action.label}
                        aria-pressed={action.active}
                        disabled={action.disabled}
                        startIcon={isHierarchyCreateLocationAction && !isPhone ? <AddIcon fontSize="small" /> : undefined}
                        sx={isHierarchyCreateLocationAction
                          ? {
                            textTransform: 'none',
                            whiteSpace: 'nowrap',
                            minWidth: isPhone ? COMPACT_TOPBAR_TOGGLE_SIZE : 'auto',
                            px: isPhone ? 0.75 : 1.25,
                            minHeight: COMPACT_TOPBAR_TOGGLE_SIZE,
                            ...(action.hidden ? { display: 'none' } : {}),
                          }
                          : {
                            ...getSegmentedActionButtonSx({ active: Boolean(action.active), hidden: Boolean(action.hidden) }),
                            minHeight: COMPACT_TOPBAR_TOGGLE_SIZE,
                            px: 1,
                          }}
                      >
                        {isHierarchyCreateLocationAction && isPhone ? <AddIcon fontSize="small" /> : <span>{action.label}</span>}
                      </Button>
                    );
                  });
                  return isSegmentedGroup ? (
                    <ButtonGroup key={`mobile-group-${group[0]?.groupId}-${index}`} size="small" variant="outlined" sx={{ ...segmentedButtonGroupSx, flexShrink: 0 }}>
                      {content}
                    </ButtonGroup>
                  ) : (
                    <Box key={`mobile-group-${index}`} sx={{ display: 'inline-flex', flexShrink: 0 }}>{content}</Box>
                  );
                });
                if (overflowGroups.length === 0) {
                  return visibleNodes;
                }
                return [
                  ...visibleNodes,
                  <Button
                    key="mobile-actions-overflow-trigger"
                    aria-label={t('common:actions.moreActions')}
                    aria-controls={mobileActionsOverflowAnchor ? 'mobile-actions-overflow-menu' : undefined}
                    aria-haspopup="true"
                    aria-expanded={Boolean(mobileActionsOverflowAnchor)}
                    onClick={handleMobileActionsOverflowOpen}
                    variant="outlined"
                    size="small"
                    color="inherit"
                    sx={{
                      ...getSegmentedActionButtonSx({ active: false }),
                      minHeight: COMPACT_TOPBAR_TOGGLE_SIZE,
                      minWidth: COMPACT_TOPBAR_TOGGLE_SIZE,
                      px: 1,
                    }}
                  >
                    <MoreVertIcon fontSize="small" />
                  </Button>,
                  <Menu
                    key="mobile-actions-overflow-menu"
                    id="mobile-actions-overflow-menu"
                    anchorEl={mobileActionsOverflowAnchor}
                    open={Boolean(mobileActionsOverflowAnchor)}
                    onClose={handleMobileActionsOverflowClose}
                  >
                    {overflowGroups.flatMap((group, groupIndex) =>
                      group.map((action) => (
                        <MenuItem
                          key={`mobile-overflow-action-${groupIndex}-${action.id}`}
                          onClick={() => {
                            action.onClick();
                            handleMobileActionsOverflowClose();
                          }}
                          disabled={action.disabled}
                        >
                          {action.label}
                        </MenuItem>
                      ))
                    )}
                  </Menu>,
                ];
              })()}
            </Box>
          </Box>
        ) : null}
      </AppBar>
      <DeployAnnouncementBanner controller={deployAnnouncement} />

      <Drawer anchor="left" open={mobileNavOpen} onClose={closeMobileNav} slotProps={{
        paper: { sx: mobileNavigationDrawerPaperSx }
 }}>
        <List sx={{ width: 280, flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}>
          <ListItem sx={{ py: 1.5, px: 2 }}>
            <AppLogo size={26} showText to="/app/dashboard" />
          </ListItem>
          <NavigationSections
            items={navItems}
            mobile
            renderItem={(item) => {
              const isActive = isNavItemActive(item, location.pathname);
              const disabled = shouldDisableNavItem(item, hasActiveProject);
              return (
                <ListItem key={item.to} disablePadding>
                  <NavListItem
                    to={item.to}
                    label={item.shortLabel}
                    accessibleLabel={withStage(item.accessibleLabel ?? item.shortLabel, item.stage)}
                    badge={item.stage && t(`stage.${item.stage}`)}
                    icon={item.icon}
                    isActive={isActive}
                    disabled={disabled}
                    disabledTooltip={t('disabledNoProjectTooltip')}
                    itemSx={getMobileNavigationItemSx(isActive, disabled, Boolean(item.group))}
                    iconSx={getMobileNavigationIconSx(disabled)}
                    textProps={getMobileNavigationTextProps(isActive, disabled)}
                    help={item.stage && t(`stage.${item.stage}Help`)}
                    enabledTooltipPlacement="top"
                    onNavigate={closeMobileNav}
                  />
                </ListItem>
              );
            }}
          />
        </List>
      </Drawer>

      <Box
        component="main"
        ref={mainContentRegionRef}
        sx={{
          width: '100%',
          // Global outer page gutter (single source of truth for workspace pages).
          // Uses smaller desktop gutters on wide monitors while keeping clear edge spacing.
          px: isGraphicPlanningPage ? { xs: 1, md: 2 } : { xs: 0, sm: isLowHeightNarrowViewport ? 0 : 2, md: 2.5, lg: 2.25, xl: 2 },
          py: isGraphicPlanningPage ? { xs: 1, md: 2 } : { xs: 1.5, md: 2.5 },
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          minWidth: 0,
        }}
      >
        {/* A page mounted before the active season is known would load planting
            plans without `X-Season-Id`, i.e. every season's, and keep them. */}
        {activeSeason.isResolvingActiveSeason && !isProjectIndependentRoute(location.pathname) ? null : <Outlet context={{
          activeProject: activeMembership,
          setTopbarContextActions,
          setTopbarTitleActions,
          setTopbarWorkspaceControls,
          topbarWorkspaceNarrow,
          activeSeasonYear,
          activeSeason: activeSeason.activeSeason,
          projectSeasons: activeSeason.seasons,
          switchActiveSeason: activeSeason.switchSeason,
          activeSeasonLoading: activeSeason.loading,
          activeSeasonLoaded: activeSeason.loaded,
          activeSeasonError: activeSeason.error,
          hasSeasons: activeSeason.seasons.length > 0,
          requestSeasonCreation,
          requestSeasonCreationThenOpen,
          requestSeasonSelection,
          openProjectHistory: handleOpenProjectHistory,
          reloadActiveSeason: () => { void activeSeason.reload(); },
          notifications,
        } satisfies RootLayoutOutletContext} />}
      </Box>
      </Box>

      <SeasonCreateSuggestionDialog
        controller={activeSeason}
        open={seasonSuggestionDialogOpen}
        destination={seasonDestination}
        onClose={() => setSeasonSuggestionDialogOpen(false)}
        onEditSeasonPattern={() => {
          setSeasonSuggestionDialogOpen(false);
          navigate('/app/project-settings#season-pattern');
        }}
      />

      {seasonCopyTarget && (
        <SeasonCopyDataDialog
          key={seasonCopyTarget.id}
          targetSeason={seasonCopyTarget}
          seasons={activeSeason.seasons}
          onClose={() => setSeasonCopyTargetId(null)}
          onConfirm={activeSeason.copyDataInto}
        />
      )}

      <GeometryChangeDialogHost
        canUndoRemoval={activeMembership?.role === 'admin'}
        canCorrectMeasurements={Boolean(activeMembership)}
      />
      <ProjectHistoryDialog
        open={projectHistory.open}
        items={projectHistory.items}
        isPhonePortrait={isPhonePortrait}
        formatTimestamp={formatHistoryTimestamp}
        onClose={projectHistory.closeHistory}
        onRestore={projectHistory.requestRestore}
        onRevertBatch={(entry) => {
          if (entry.batch_operation_type === 'crop_import') void projectHistory.requestImportUndo(entry);
          else projectHistory.requestBatchRevert(entry);
        }}
        t={t}
        tCrops={tCrops}
      />

      {seasonSetupPrompt.status ? (
        <SeasonSetupDialog
          open
          status={seasonSetupPrompt.status}
          onCancel={seasonSetupPrompt.dismiss}
          onApplied={(seasonId) => {
            activeSeason.switchSeason(seasonId);
          }}
        />
      ) : null}

      <HelpDialog open={globalHelpOpen} onClose={closeGlobalHelp} />
      <WhatsNewHost
        autoOpenAllowed={hasActiveProject && !isGuestDemoSession && !seasonSetupPrompt.status
          && !isProjectIndependentRoute(location.pathname)}
        fallbackFocusRef={globalMenuButtonRef}
      />
      <FeedbackDialog
        open={feedbackDialogOpen}
        projectName={activeMembership?.project_name ?? ''}
        route={`${location.pathname}${location.search}`}
        userEmail={user?.email ?? ''}
        onClose={() => setFeedbackDialogOpen(false)}
      />
      <MobileProjectSwitcherDialog
        open={mobileProjectSwitcherOpen}
        onClose={handleCloseMobileProjectSwitcher}
        activeProjectLabel={activeProjectLabel}
        memberships={memberships}
        activeProjectId={activeProjectId}
        isSwitchingProject={isSwitchingProject}
        onSwitchProject={(projectId) => void handleSwitchProject(projectId)}
        onOpenCreateProject={handleOpenCreateProject}
      />
      <RestoreVersionDialog
        entry={projectHistory.pendingRestoreEntry}
        preview={projectHistory.restorePreview}
        busy={projectHistory.restoreBusy}
        onRefreshPreview={projectHistory.refreshRestorePreview}
        getEntryTitle={(entry) => getHistoryEntryTitle(entry, tCrops)}
        formatTimestamp={formatHistoryTimestamp}
        tCrops={tCrops}
        onClose={projectHistory.cancelRestore}
        onConfirm={(historyId) => void projectHistory.restoreVersion(historyId)}
      />
      <ImportUndoDialog history={projectHistory} />
      <RestoreVersionDialog
        entry={projectHistory.pendingBatchRevert}
        mode="batch"
        getEntryTitle={(entry) => getHistoryEntryTitle(entry, tCrops)}
        formatTimestamp={formatHistoryTimestamp}
        tCrops={tCrops}
        onClose={() => projectHistory.requestBatchRevert(null)}
        onConfirm={(batchId) => void projectHistory.revertBatch(batchId)}
      />

      <CreateProjectDialog
        open={isCreateProjectOpen}
        name={newProjectName}
        onNameChange={setNewProjectName}
        isCreating={isCreatingProject}
        onClose={closeCreateProjectDialog}
        onSubmit={handleCreateProjectSubmit}
      />

      <AlertSnackbar
        open={snackbar.open}
        ignoreClickAway={Boolean(snackbar.actionLabel && snackbar.onAction)}
        autoHideDuration={snackbar.autoHideDuration}
        onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
        message={snackbar.message}
        severity={snackbar.severity}
        closeText={t('common:actions.close')}
        alertSx={{ width: '100%' }}
        snackbarSx={snackbar.actionLabel && snackbar.onAction ? theme => ({ zIndex: theme.zIndex.snackbar + 1 }) : undefined}
        action={snackbar.actionLabel && snackbar.onAction ? (
          <Button
            color="inherit"
            size="small"
            onClick={() => {
              setSnackbar((prev) => ({ ...prev, open: false }));
              void snackbar.onAction?.();
            }}
          >
            {snackbar.actionLabel}
          </Button>
        ) : undefined}
      />
    </Box>
  );
}


export default RootLayout;
