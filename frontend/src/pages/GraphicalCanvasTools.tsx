import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Box, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Paper, Stack, useTheme, type IconButtonProps } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import CheckIcon from '@mui/icons-material/Check';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import HighlightAltIcon from '@mui/icons-material/HighlightAlt';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowLeftIcon from '@mui/icons-material/KeyboardArrowLeft';
import KeyboardArrowRightIcon from '@mui/icons-material/KeyboardArrowRight';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ParkOutlinedIcon from '@mui/icons-material/ParkOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import RotateLeftIcon from '@mui/icons-material/RotateLeft';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import { AppTooltip } from '../components/AppTooltip';
import { useContextMenuOpenRegistration } from '../components/contextMenu/contextMenuOpenState';
import { useTranslation } from '../i18n';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

const touchTarget = { width: 44, height: 44, borderRadius: 0 };

interface CanvasToolsProps {
  width: number;
  height: number;
  fullscreen: boolean;
  onZoom: (direction: -1 | 1) => void;
  atZoomLimit?: { in: boolean; out: boolean };
  onFit: () => void;
  onFullscreen: () => void;
  onRotate: (direction: -1 | 1) => void;
  onPan: (direction: 'up' | 'down' | 'left' | 'right') => void;
  onTriggerChange: (button: HTMLButtonElement | null) => void;
  warnings: ReactNode;
  layers?: ReactNode;
  bottomInset?: number;
  individualPlants?: { active: boolean; toggle: () => void; add?: () => void };
  /** The selection-box tool of Edit graphic (#1779). */
  selectionBox?: { active: boolean; toggle: () => void };
}

interface Tool {
  label: string;
  icon: ReactNode;
  action: () => void;
  active?: boolean;
  disabled?: boolean;
  opensPanel?: boolean;
}

function CanvasToolButton({ label, icon, active, disabled, ref, onClick, fullscreenAction, ...buttonProps }: Pick<Tool, 'label' | 'icon' | 'active' | 'disabled'>
  & Pick<IconButtonProps, 'aria-haspopup' | 'aria-expanded' | 'aria-controls' | 'onClick'>
  & { ref?: Ref<HTMLButtonElement>; fullscreenAction?: boolean }) {
  return (
    <AppTooltip title={label} placement="left" disableInteractive
      slotProps={{ popper: { container: getGraphicalPortalContainer } }}>
      <IconButton ref={ref} data-graphical-fullscreen={fullscreenAction ? '' : undefined} aria-label={label} aria-pressed={active} aria-disabled={disabled || undefined}
        color={active ? 'success' : 'default'} onClick={disabled ? undefined : onClick}
        sx={{ ...touchTarget, '&[aria-disabled="true"]': { color: 'action.disabled', cursor: 'default' } }} {...buttonProps}>
        {icon}
      </IconButton>
    </AppTooltip>
  );
}

export function GraphicalCanvasTools({
  width, height, fullscreen, onZoom, atZoomLimit, onFit, onFullscreen, onRotate, onPan, onTriggerChange,
  warnings, layers, bottomInset = 12, individualPlants, selectionBox,
}: CanvasToolsProps) {
  const { t } = useTranslation('fields');
  const theme = useTheme();
  const compact = width < theme.breakpoints.values.lg;
  const availableHeight = height - 12 - bottomInset - (layers ? 52 : 0);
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
      const label = focused.getAttribute('aria-label');
      const fullscreenAction = focused.hasAttribute('data-graphical-fullscreen');
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const matching = Array.from(navigationRef.current?.querySelectorAll('button') ?? []).find(button => (
          fullscreenAction ? button.hasAttribute('data-graphical-fullscreen') : button.getAttribute('aria-label') === label
        ));
        (matching ?? triggerRef.current ?? zoomButtonRef.current)?.focus({ preventScroll: true });
      });
    }
    navigationRef.current = element;
  }, []);
  const title = t('graphical.moreTools');

  const rotation: Tool[] = [
    { label: t('graphical.rotateLeft'), icon: <RotateLeftIcon fontSize="small" />, action: () => onRotate(-1) },
    { label: t('graphical.rotateRight'), icon: <RotateRightIcon fontSize="small" />, action: () => onRotate(1) },
  ];
  const pan: Tool[] = [
    { label: t('graphical.panUp'), icon: <KeyboardArrowUpIcon fontSize="small" />, action: () => onPan('up') },
    { label: t('graphical.panLeft'), icon: <KeyboardArrowLeftIcon fontSize="small" />, action: () => onPan('left') },
    { label: t('graphical.panRight'), icon: <KeyboardArrowRightIcon fontSize="small" />, action: () => onPan('right') },
    { label: t('graphical.panDown'), icon: <KeyboardArrowDownIcon fontSize="small" />, action: () => onPan('down') },
  ];
  const core: Tool[] = [
    { label: t('graphical.zoomIn'), icon: <AddIcon fontSize="small" />, action: () => onZoom(1), disabled: atZoomLimit?.in },
    { label: t('graphical.zoomOut'), icon: <RemoveIcon fontSize="small" />, action: () => onZoom(-1), disabled: atZoomLimit?.out },
    { label: t('graphical.fitToView'), icon: <FitScreenIcon fontSize="small" />, action: onFit },
    { label: t(fullscreen ? 'graphical.exitFullscreen' : 'graphical.enterFullscreen'),
      icon: fullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />, action: onFullscreen },
  ];
  const additional: Tool[] = [];
  if (selectionBox) additional.push({
    label: t('graphical.selectionBox.tool'), icon: <HighlightAltIcon fontSize="small" />,
    active: selectionBox.active, action: selectionBox.toggle,
  });
  if (individualPlants) additional.push({
    label: t(individualPlants.add ? 'individualPlants.addTitle' : 'individualPlants.title'),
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
    <CanvasToolButton key={tool === core[3] ? 'fullscreen' : tool.label} fullscreenAction={tool === core[3]} label={tool.label} icon={tool.icon} active={tool.active} onClick={tool.action} disabled={tool.disabled} />
  );
  const menuItem = (tool: Tool) => (
    <MenuItem key={tool.label} sx={{ minHeight: { xs: 44, sm: 44 }, whiteSpace: 'normal' }}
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
      <Stack spacing={1} sx={{ position: 'absolute', top: 12, right: 12, zIndex: 2, alignItems: 'flex-end',
        maxHeight: `calc(100% - ${12 + bottomInset}px)` }}>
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
                icon={promoted?.icon ?? <MoreVertIcon fontSize="small" />} active={promoted?.active}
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
                <Box sx={{ display: 'grid', justifyContent: 'end', ...(useHorizontalDisclosure
                  ? { gridAutoFlow: 'column', gridAutoColumns: '44px' }
                  : { gridTemplateColumns: 'repeat(3, 44px)' }) }}>
                  {[...core, ...rotation, ...additional].map(toolButton)}
                </Box>
              )}
            </Box>
          ) : (
            <Box key="wide" ref={setNavigation}>
              <Stack sx={{ alignItems: 'center' }}>
                <Stack direction="row">{rotation.map(toolButton)}</Stack>
                {toolButton(pan[0])}
                <Stack direction="row">{pan.slice(1, 3).map(toolButton)}</Stack>
                {toolButton(pan[3])}
              </Stack>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 44px)', justifyContent: 'center' }}>
                <CanvasToolButton ref={zoomButtonRef} label={core[0].label} icon={core[0].icon}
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
