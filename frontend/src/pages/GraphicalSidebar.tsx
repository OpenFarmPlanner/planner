import { useId, type ReactNode, type Ref } from 'react';
import { Box, Button, IconButton, Stack } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

/** The width of the docked sidebar and of its collapsed rail. */
export const GRAPHICAL_SIDEBAR_WIDTH = 320;
export const GRAPHICAL_SIDEBAR_RAIL_WIDTH = 52;

export interface GraphicalSidebarAction {
  id: string;
  label: string;
  icon: ReactNode;
  onClick: () => void;
}

const touchTarget = { width: 44, height: 44 } as const;

/**
 * The one contextual sidebar of the Graphic workspace in both modes (#1993): the mode's creation
 * actions, then the inspector or editor of the selection. Wide layouts dock it to the right of the
 * drawing; it collapses to a rail that keeps the creation actions. Narrow layouts show the same
 * content as a non-modal bottom sheet below the drawing, compact until it is expanded. Collapsing
 * only hides the content: an open draft and its typed values stay as they are.
 */
export function GraphicalSidebar({
  variant, expanded, onExpandedChange, actions, children, hasContent, plantingEditor = false, stickyInspector = false, contentRef, sheetRef,
  onHeaderTarget,
}: {
  variant: 'side' | 'sheet';
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  actions: readonly GraphicalSidebarAction[];
  children?: ReactNode;
  /** Whether the content area has something to show (a selection, an editor). */
  hasContent: boolean;
  plantingEditor?: boolean;
  /** Desktop inspector owns its own scrolling region below a pinned heading and summary (#2485). */
  stickyInspector?: boolean;
  contentRef?: Ref<HTMLDivElement>;
  /** Measures the bottom sheet, whose height the drawing gives up. */
  sheetRef?: Ref<HTMLElement>;
  /**
   * The docked header's slot for an editor's title and one trailing action (#2715). It stays outside
   * the scrolling content, so it is always visible, and is only mounted while the sidebar is expanded.
   */
  onHeaderTarget?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation('fields');
  const contentId = useId();
  const actionButtons = actions.map(action => (
    <Button key={action.id} variant="outlined" color="success" startIcon={action.icon} onClick={action.onClick}
      data-sidebar-action={action.id} sx={{ minHeight: 44, flexShrink: 0, whiteSpace: 'nowrap' }}>
      {action.label}
    </Button>
  ));

  if (variant === 'sheet') {
    if (!actions.length && !hasContent) return null;
    const toggleLabel = t(expanded ? 'graphical.sidebar.collapseSheet' : 'graphical.sidebar.expandSheet');
    return (
      <Box ref={sheetRef} component="section" aria-label={t('graphical.sidebar.label')} data-graphical-sidebar
        data-testid="graphical-sidebar" data-variant="sheet" data-expanded={expanded}
        sx={theme => ({
          order: 2, flexShrink: 0, minWidth: 0, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'background.paper',
          paddingBottom: `env(safe-area-inset-bottom)`, display: 'flex', flexDirection: 'column',
          maxHeight: `max(${theme.spacing(12)}, calc(var(--graphic-available-height, var(--graphic-small-viewport-height, 100svh)) * ${expanded ? 0.6 : 0.4}))`,
        })}>
        {(actions.length > 0 || hasContent) && (
          <Stack direction="row" useFlexGap sx={{ alignItems: 'center', gap: 1, px: 1, py: 0.5, flexWrap: 'wrap' }}>
            {actionButtons}
            {hasContent && (
              <AppTooltip title={toggleLabel} slotProps={{ popper: { container: getGraphicalPortalContainer } }}>
                <IconButton aria-label={toggleLabel} aria-expanded={expanded} aria-controls={contentId}
                  onClick={() => onExpandedChange(!expanded)} sx={{ ...touchTarget, ml: 'auto' }}>
                  {expanded ? <ExpandMoreIcon /> : <ExpandLessIcon />}
                </IconButton>
              </AppTooltip>
            )}
          </Stack>
        )}
        <Box ref={contentRef} id={contentId} data-graphical-sidebar-content
          sx={{ minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', '&:empty': { display: 'none' },
            maxHeight: expanded ? undefined : theme => theme.spacing(15) }}>
          {children}
        </Box>
      </Box>
    );
  }

  const toggleLabel = t(expanded ? 'graphical.sidebar.collapse' : 'graphical.sidebar.expand');
  const toggle = (
    <AppTooltip title={toggleLabel} placement="left" slotProps={{ popper: { container: getGraphicalPortalContainer } }}>
      <IconButton aria-label={toggleLabel} aria-expanded={expanded} aria-controls={contentId}
        data-testid="graphical-sidebar-toggle" onClick={() => onExpandedChange(!expanded)}
        sx={{ ...touchTarget, flexShrink: 0 }}>
        {expanded ? <ChevronRightIcon /> : <ChevronLeftIcon />}
      </IconButton>
    </AppTooltip>
  );
  return (
    // Absolutely filled, so the sidebar's own content never grows the drawing's row.
    <Box component="aside" aria-label={t('graphical.sidebar.label')} data-graphical-sidebar data-graphical-annotation-obstacle
      data-testid="graphical-sidebar" data-variant="side" data-expanded={expanded}
      sx={{ position: 'relative', alignSelf: 'stretch', minHeight: 0, minWidth: 0 }}>
      <Box sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
        border: '1px solid', borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' }}>
        {expanded ? (
          // The collapse arrow leads in every state, so it neither jumps nor sits beside the editor's action (#2715).
          <Stack direction="row" useFlexGap sx={{ alignItems: 'center', gap: 1, p: 1, flexWrap: 'wrap', flexShrink: 0 }}>
            {toggle}
            {actionButtons}
            <Box ref={onHeaderTarget} data-testid="graphical-sidebar-header"
              sx={{ flex: '1 1 0', minWidth: 0, display: 'flex', alignItems: 'center', gap: 1, '&:empty': { display: 'none' } }} />
          </Stack>
        ) : (
          <Stack sx={{ alignItems: 'center', gap: 0.5, py: 0.5 }}>
            {toggle}
            {actions.map(action => (
              <AppTooltip key={action.id} title={action.label} placement="left"
                slotProps={{ popper: { container: getGraphicalPortalContainer } }}>
                <IconButton aria-label={action.label} color="success" onClick={action.onClick} data-sidebar-action={action.id}
                  sx={touchTarget}>{action.icon}</IconButton>
              </AppTooltip>
            ))}
          </Stack>
        )}
        <Box ref={contentRef} id={contentId} data-graphical-sidebar-content hidden={!expanded}
          sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain',
            ...(plantingEditor && expanded && {
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
              '& > [data-planting-editor]': { flex: '1 1 auto', minHeight: 0 },
            }),
            ...(stickyInspector && expanded && {
              display: 'flex', flexDirection: 'column', overflow: 'hidden',
              '& > [data-testid="graphical-inspector"]': {
                flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column',
              },
            }),
            borderTop: hasContent ? '1px solid' : 0, borderColor: 'divider' }}>
          {children}
        </Box>
      </Box>
    </Box>
  );
}
