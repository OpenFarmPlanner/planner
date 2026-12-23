import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Box, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Paper, Stack, useTheme, type IconButtonProps } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CheckIcon from '@mui/icons-material/Check';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import HighlightAltIcon from '@mui/icons-material/HighlightAlt';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PanToolAltOutlinedIcon from '@mui/icons-material/PanToolAltOutlined';
import PanToolOutlinedIcon from '@mui/icons-material/PanToolOutlined';
import ParkOutlinedIcon from '@mui/icons-material/ParkOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import RotateLeftIcon from '@mui/icons-material/RotateLeft';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import RedoIcon from '@mui/icons-material/Redo';
import UndoIcon from '@mui/icons-material/Undo';
import { AppTooltip } from '../components/AppTooltip';
import { useContextMenuOpenRegistration } from '../components/contextMenu/contextMenuOpenState';
import { useTranslation } from '../i18n';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

/** Geometry of the floating column; the scale indicator derives the height it needs from it (#2372). */
export const CANVAS_TOOL_SIZE = 44;
export const CANVAS_TOOLS_INSET = 12;
export const CANVAS_TOOLS_GAP = 8;

const touchTarget = { width: CANVAS_TOOL_SIZE, height: CANVAS_TOOL_SIZE, borderRadius: 0 };

interface CanvasToolsProps {
  width: number;
  height: number;
  fullscreen: boolean;
  onZoom: (direction: -1 | 1) => void;
  atZoomLimit?: { in: boolean; out: boolean };
  onFit: () => void;
  onFullscreen: () => void;
  onRotate: (direction: -1 | 1) => void;
  onTriggerChange: (button: HTMLButtonElement | null) => void;
  warnings: ReactNode;
  layers?: ReactNode;
  bottomInset?: number;
  individualPlants?: { active: boolean; toggle: () => void; add?: () => void };
  /** The touch selection-box tool (#1779); mice drag a box directly (#2115). Disabled while a placement owns the canvas. */
  selectionBox?: { active: boolean; toggle: () => void; disabled?: boolean };
  /** The hand tool (#2345), offered where a mouse or pen can drag: on, a primary drag pans the view. */
  handTool?: { active: boolean; toggle: () => void };
  history?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  /** The workspace toolbar's icon group (#1993): wide layouts show Undo, Redo and the selection box there. */
  wideHistoryTarget?: HTMLElement | null;
}

interface Tool {
  id: string;
  label: string;
  icon: ReactNode;
  action: () => void;
  active?: boolean;
  disabled?: boolean;
  opensPanel?: boolean;
  shortcuts?: string;
  shortcutHint?: string;
}

/** A long tooltip without room beside a narrow canvas moves below or above its button instead of off screen. */
const TOOLTIP_MODIFIERS = [{ name: 'flip', options: { fallbackPlacements: ['bottom', 'top'] } }];

/**
 * Tools that keep the selection and its editor when pressed: those that only change the view or switch
 * the pointer tool (#2300, #2345), and Undo and Redo like their shortcuts, whose selection then shows the
 * restored version (#2349).
 */
const CAMERA_TOOLS = new Set(['zoomIn', 'zoomOut', 'fitToView', 'fullscreen', 'selectTool', 'handTool', 'undo', 'redo']);

function CanvasToolButton({ label, icon, active, disabled, shortcuts, shortcutHint, ref, onClick, toolId, camera, ...buttonProps }: Pick<Tool, 'label' | 'icon' | 'active' | 'disabled' | 'shortcuts' | 'shortcutHint'>
  & Pick<IconButtonProps, 'aria-haspopup' | 'aria-expanded' | 'aria-controls' | 'aria-description' | 'onClick'>
  & { ref?: Ref<HTMLButtonElement>; toolId?: string; camera?: boolean }) {
  return (
    <AppTooltip title={shortcutHint ? `${label} (${shortcutHint})` : label} placement="left" disableInteractive
      slotProps={{ popper: { container: getGraphicalPortalContainer, modifiers: TOOLTIP_MODIFIERS } }}>
      <IconButton ref={ref} data-canvas-tool={toolId} aria-label={label} aria-pressed={active} aria-disabled={disabled || undefined}
        data-graphical-camera={camera || (toolId && CAMERA_TOOLS.has(toolId)) ? '' : undefined}
        aria-keyshortcuts={shortcuts}
        color={active ? 'success' : 'default'} onClick={disabled ? undefined : onClick}
        sx={{ ...touchTarget, '&[aria-disabled="true"]': { color: 'action.disabled', cursor: 'default' } }} {...buttonProps}>
        {icon}
      </IconButton>
    </AppTooltip>
  );
}

export function GraphicalCanvasTools({
  width, height, fullscreen, onZoom, atZoomLimit, onFit, onFullscreen, onRotate, onTriggerChange,
  warnings, layers, bottomInset = CANVAS_TOOLS_INSET, individualPlants, selectionBox, handTool, history, wideHistoryTarget,
}: CanvasToolsProps) {
  const { t } = useTranslation(['fields', 'common']);
  const theme = useTheme();
  const compact = width < theme.breakpoints.values.lg;
  const historyInWorkspace = Boolean(wideHistoryTarget);
  const availableHeight = height - CANVAS_TOOLS_INSET - bottomInset - (layers ? CANVAS_TOOL_SIZE + CANVAS_TOOLS_GAP : 0);
  const useHorizontalDisclosure = compact && width >= theme.breakpoints.values.sm && availableHeight < 176;
  const menuId = useId();
  const navigationId = useId();
  const [expanded, setExpanded] = useState(false);
  const [wasCompact, setWasCompact] = useState(compact);
  if (wasCompact !== compact) {
    setWasCompact(compact);
    setExpanded(false);
  }
  const compactToolsRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !compactToolsRef.current?.contains(event.target)) {
        if (compactToolsRef.current?.contains(document.activeElement)) {
          triggerRef.current?.focus({ preventScroll: true });
        }
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    return () => document.removeEventListener('pointerdown', dismissOutside, true);
  }, [expanded]);
  const [nextAction, setNextAction] = useState<(() => void) | null>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const zoomButtonRef = useRef<HTMLButtonElement>(null);
  const navigationRef = useRef<HTMLDivElement | null>(null);
  const setNavigation = useCallback((element: HTMLDivElement | null) => {
    const focused = document.activeElement;
    if (!element && focused instanceof HTMLButtonElement && navigationRef.current?.contains(focused)) {
      const toolId = focused.dataset.canvasTool;
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const matching = toolId
          ? navigationRef.current?.querySelector<HTMLButtonElement>(`[data-canvas-tool="${toolId}"]`)
          : undefined;
        (matching ?? triggerRef.current ?? zoomButtonRef.current)?.focus({ preventScroll: true });
      });
    }
    navigationRef.current = element;
  }, []);
  const title = t('graphical.moreTools');

  const rotation: Tool[] = [
    { id: 'rotateLeft', label: t('graphical.rotateLeft'), icon: <RotateLeftIcon fontSize="small" />, action: () => onRotate(-1),
      shortcuts: 'Shift+R', shortcutHint: t('graphical.navigation.rotateLeftShortcut') },
    { id: 'rotateRight', label: t('graphical.rotateRight'), icon: <RotateRightIcon fontSize="small" />, action: () => onRotate(1),
      shortcuts: 'R', shortcutHint: 'R' },
  ];
  const core: Tool[] = [
    { id: 'zoomIn', label: t('graphical.zoomIn'), icon: <AddIcon fontSize="small" />, action: () => onZoom(1), disabled: atZoomLimit?.in },
    { id: 'zoomOut', label: t('graphical.zoomOut'), icon: <RemoveIcon fontSize="small" />, action: () => onZoom(-1), disabled: atZoomLimit?.out },
    { id: 'fitToView', label: t('graphical.fitToView'), icon: <FitScreenIcon fontSize="small" />, action: onFit,
      shortcuts: '0', shortcutHint: '0' },
    { id: 'fullscreen', label: t(fullscreen ? 'graphical.exitFullscreen' : 'graphical.enterFullscreen'),
      icon: fullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />, action: onFullscreen,
      shortcuts: 'F', shortcutHint: 'F' },
  ];
  // Selecting and panning are one exclusive choice: the active tool is pressed (#2345).
  const pointerTools: Tool[] = handTool ? [
    { id: 'selectTool', label: t('graphical.handTool.select'), icon: <PanToolAltOutlinedIcon fontSize="small" />,
      active: !handTool.active, action: () => { if (handTool.active) handTool.toggle(); } },
    { id: 'handTool', label: t('graphical.handTool.pan'), icon: <PanToolOutlinedIcon fontSize="small" />,
      active: handTool.active, action: () => { if (!handTool.active) handTool.toggle(); },
      shortcuts: 'H', shortcutHint: t('graphical.handTool.shortcut') },
  ] : [];
  const handOnCollapsedTrigger = compact && !expanded && Boolean(handTool?.active);
  const pointerToolRow = (divider: 'top' | 'bottom' | 'left') => pointerTools.length > 0 && (
    <Box role="group" aria-label={t('graphical.handTool.group')} sx={{ display: 'flex', justifyContent: 'center',
      ...(divider === 'left' ? { borderLeft: '1px solid' } : divider === 'top' ? { borderTop: '1px solid' } : { borderBottom: '1px solid' }),
      borderColor: 'divider' }}>
      {pointerTools.map(toolButton)}
    </Box>
  );
  const additional: Tool[] = [];
  const selectionTool: Tool | null = selectionBox ? {
    id: 'selectionBox', label: t('graphical.selectionBox.tool'), icon: <HighlightAltIcon fontSize="small" />,
    active: selectionBox.active, action: selectionBox.toggle, disabled: selectionBox.disabled,
  } : null;
  if (selectionTool && !historyInWorkspace) additional.push(selectionTool);
  if (individualPlants) additional.push({
    id: 'individualPlants', label: t(individualPlants.add ? 'individualPlants.addTitle' : 'individualPlants.title'),
    icon: <ParkOutlinedIcon fontSize="small" />, active: individualPlants.active, opensPanel: true,
    action: individualPlants.add ?? individualPlants.toggle,
  });
  const hasMenu = !compact && additional.length > 1;
  const promoted = !compact && additional.length === 1 ? additional[0] : undefined;
  const [hadMenu, setHadMenu] = useState(hasMenu);
  if (hadMenu !== hasMenu) {
    setHadMenu(hasMenu);
    setMenuOpen(false);
  }
  useContextMenuOpenRegistration(hasMenu && menuOpen);

  const toolButton = (tool: Tool) => (
    <CanvasToolButton key={tool.id} toolId={tool.id} label={tool.label} icon={tool.icon} active={tool.active}
      shortcuts={tool.shortcuts} shortcutHint={tool.shortcutHint} onClick={tool.action} disabled={tool.disabled} />
  );
  const historyTools: Tool[] = history ? [
    { id: 'undo', label: t('common:actions.undo'), icon: <UndoIcon fontSize="small" />,
      action: history.onUndo, disabled: !history.canUndo, shortcuts: 'Control+Z Meta+Z' },
    { id: 'redo', label: t('common:actions.redo'), icon: <RedoIcon fontSize="small" />,
      action: history.onRedo, disabled: !history.canRedo,
      shortcuts: 'Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z' },
  ] : [];
  const menuItem = (tool: Tool) => (
    <MenuItem key={tool.id} sx={{ minHeight: { xs: 44, sm: 44 }, whiteSpace: 'normal' }}
      aria-description={tool.active ? t('graphical.toolActive') : undefined}
      onClick={() => {
        setMenuOpen(false);
        if (tool.opensPanel) setNextAction(() => tool.action);
        else tool.action();
      }}>
      <ListItemIcon sx={{ color: tool.active ? 'success.main' : undefined }}>{tool.icon}</ListItemIcon>
      <ListItemText primary={tool.label} />
      {tool.active && <CheckIcon sx={{ ml: 1, color: 'success.main' }} fontSize="small" />}
    </MenuItem>
  );

  return (
    <>
      {wideHistoryTarget ? (history || selectionTool) && createPortal(
        [...historyTools, ...(selectionTool ? [selectionTool] : [])].map(toolButton), wideHistoryTarget,
      ) : history && !compact && (fullscreen || wideHistoryTarget === undefined) && <Paper elevation={3}
          data-graphical-annotation-obstacle sx={{ position: 'absolute', top: 12, left: 12,
          zIndex: 2, display: 'flex', borderRadius: 2, overflow: 'hidden' }}>
          {historyTools.map(toolButton)}
        </Paper>}
      <Stack spacing={1} sx={{ position: 'absolute', top: 12, right: 12, zIndex: 2, alignItems: 'flex-end',
        maxHeight: `calc(100% - ${CANVAS_TOOLS_INSET + bottomInset}px)` }}>
        {layers}
        <Paper elevation={3} ref={compactToolsRef} data-testid="graphical-canvas-tools"
          data-graphical-annotation-obstacle role="group" aria-label={t('graphical.canvasTools')}
          data-graphical-navigation-open={compact && expanded ? '' : undefined}
          onKeyDown={event => {
            if (!compact || !expanded || event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setExpanded(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
          sx={{ borderRadius: 3, overflow: 'auto', minHeight: 0, bgcolor: 'background.paper',
            maxHeight: compact ? Math.max(44, availableHeight) : undefined,
            ...(useHorizontalDisclosure && { display: 'flex', flexDirection: 'row-reverse', alignItems: 'flex-start' }) }}>
          <Box sx={compact
            ? { display: 'flex', flexDirection: 'row-reverse', alignItems: 'flex-start' }
            : { display: 'grid', gridTemplateColumns: 'repeat(2, 44px)', justifyContent: 'center' }}>
            {(compact || hasMenu || promoted) && (
              <CanvasToolButton ref={button => {
                if (!button && triggerRef.current === document.activeElement) {
                  queueMicrotask(() => {
                    if (document.activeElement === document.body) zoomButtonRef.current?.focus({ preventScroll: true });
                  });
                }
                triggerRef.current = button;
                onTriggerChange(button);
              }} label={promoted?.label ?? title}
                // A collapsed compact strip still shows that the hand tool is on.
                icon={promoted?.icon ?? (handOnCollapsedTrigger
                  ? <PanToolOutlinedIcon fontSize="small" /> : <MoreVertIcon fontSize="small" />)} active={promoted?.active}
                aria-description={handOnCollapsedTrigger ? `${t('graphical.handTool.pan')} · ${t('graphical.toolActive')}` : undefined}
                // On compact canvases the trigger only discloses the navigation tools.
                camera={compact}
                aria-haspopup={hasMenu ? 'menu' : undefined}
                aria-expanded={compact ? expanded : hasMenu ? menuOpen : undefined}
                aria-controls={compact ? navigationId : hasMenu && menuOpen ? menuId : undefined}
                onClick={compact ? () => setExpanded(!expanded)
                  : promoted?.action ?? (event => { setAnchor(event.currentTarget); setMenuOpen(true); })} />
            )}
            {warnings}
          </Box>
          {compact ? (
            <Box key="compact" ref={setNavigation} id={navigationId} hidden={!expanded}>
              {expanded && (
                <Box sx={{ display: 'flex', flexDirection: useHorizontalDisclosure ? 'row' : 'column' }}>
                  <Box sx={{ display: 'grid', justifyContent: 'end', ...(useHorizontalDisclosure
                    ? { gridAutoFlow: 'column', gridAutoColumns: '44px' }
                    : { gridTemplateColumns: 'repeat(3, 44px)' }) }}>
                    {[...core, ...rotation, ...additional].map(toolButton)}
                  </Box>
                  {pointerToolRow(useHorizontalDisclosure ? 'left' : 'top')}
                  {history && !historyInWorkspace && <Box sx={{ display: 'flex', alignSelf: 'stretch', justifyContent: 'flex-end',
                    ...(useHorizontalDisclosure ? { borderLeft: '1px solid' } : { borderTop: '1px solid' }),
                    borderColor: 'divider' }}>
                    {historyTools.map(toolButton)}
                  </Box>}
                </Box>
              )}
            </Box>
          ) : (
            <Box key="wide" ref={setNavigation}>
              {pointerToolRow('bottom')}
              <Stack direction="row" sx={{ justifyContent: 'center' }}>{rotation.map(toolButton)}</Stack>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 44px)', justifyContent: 'center' }}>
                <CanvasToolButton ref={zoomButtonRef} toolId={core[0].id} label={core[0].label} icon={core[0].icon}
                  onClick={core[0].action} disabled={core[0].disabled} />
                {core.slice(1).map(toolButton)}
              </Box>
            </Box>
          )}
        </Paper>
      </Stack>
      <Menu open={hasMenu && menuOpen} anchorEl={anchor} onClose={() => setMenuOpen(false)}
        container={getGraphicalPortalContainer()} anchorOrigin={{ vertical: 'top', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { id: menuId, 'aria-label': title }, paper: { sx: { maxWidth: 'calc(100% - 32px)', maxHeight: 'calc(100% - 32px)' } },
          transition: { onExited: () => {
            if (anchor && !anchor.isConnected) zoomButtonRef.current?.focus({ preventScroll: true });
            setNextAction(null);
            nextAction?.();
          } } }}>
        {additional.map(menuItem)}
      </Menu>
    </>
  );
}
