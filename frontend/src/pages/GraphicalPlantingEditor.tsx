import { forwardRef, useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Stack, Typography } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { GRAPHIC_CONTROL_LAYOUT_EVENT } from './useGraphicalStageSize';

export const GraphicalPlantingEditor = forwardRef<HTMLElement, {
  title: string;
  label: string;
  count?: ReactNode;
  target?: string;
  summary?: ReactNode;
  /** Keep the summary pinned above an independently scrolling body on desktop (#2485). */
  stickySummary?: boolean;
  summaryTestId?: string;
  actions: ReactNode;
  children: ReactNode;
  /** Contextual actions and tasks rendered below the editing fields in embedded mode (#2485). */
  afterFields?: ReactNode;
  footer?: ReactNode;
  collapsedFeedback?: string | null;
  disclosureRef?: RefObject<HTMLButtonElement | null>;
  individual?: boolean;
  initiallyExpanded: boolean;
  stableActions?: boolean;
  primaryControl?: (expand: () => void) => ReactNode;
  testId?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  /** Part of the selection inspector (#2349), which already names the object and owns its actions. */
  embedded?: boolean;
  /** Quiet save status shown beside the summary line (#2715). */
  status?: ReactNode;
  /**
   * The docked sidebar's header (#2715): title and actions move there, where they stay visible while
   * the content scrolls. `null` waits for the header to mount; `undefined` keeps them in the editor.
   */
  headerTarget?: HTMLElement | null;
  /** Counts rejected saves (#2711): each one opens the fields so the invalid one can be focused. */
  expandRequest?: number;
}>(function GraphicalPlantingEditor({
  title, label, count, target, summary, stickySummary = false, summaryTestId, actions, children, afterFields, footer,
  collapsedFeedback, disclosureRef, individual, initiallyExpanded, stableActions, primaryControl, testId, onKeyDown, embedded,
  status, headerTarget, expandRequest = 0,
}, ref) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const [handledRequest, setHandledRequest] = useState(expandRequest);
  if (handledRequest !== expandRequest) {
    setHandledRequest(expandRequest);
    setExpanded(true);
  }
  const panelRef = useRef<HTMLElement | null>(null);
  const setPanelRef = useCallback((node: HTMLElement | null) => {
    panelRef.current = node;
    if (typeof ref === 'function') {
      ref(node);
    } else if (ref) {
      ref.current = node;
    }
  }, [ref]);
  useLayoutEffect(() => {
    panelRef.current?.dispatchEvent(new Event(GRAPHIC_CONTROL_LAYOUT_EVENT));
  }, [expanded]);
  const fieldsId = useId();
  if (embedded) {
    if (stickySummary) {
      return <Box ref={setPanelRef} component="section" aria-label={label} tabIndex={-1} data-testid={testId} data-planting-editor
        onKeyDown={onKeyDown}
        sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, minWidth: 0 }}>
        {summary && <Box data-testid="graphic-planting-summary"
          sx={{ flexShrink: 0, px: 1.5, pb: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
          {summary}
        </Box>}
        <Box data-testid="graphic-planting-scroll"
          sx={{
            flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain',
            px: 1.5, py: 1, display: 'flex', flexDirection: 'column', gap: 1,
          }}>
          {footer && <Box sx={{ overflowWrap: 'anywhere' }} data-testid="graphic-planting-status">{footer}</Box>}
          {primaryControl && <Box>{primaryControl(() => undefined)}</Box>}
          <Box data-testid="graphic-planting-properties" sx={{ minWidth: 0 }}>{children}</Box>
          {afterFields}
        </Box>
      </Box>;
    }
    return <Box ref={setPanelRef} component="section" aria-label={label} tabIndex={-1} data-testid={testId} data-planting-editor
      onKeyDown={onKeyDown} sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      {summary && <Box data-testid="graphic-planting-summary">{summary}</Box>}
      {footer && <Box sx={{ overflowWrap: 'anywhere' }} data-testid="graphic-planting-status">{footer}</Box>}
      {primaryControl && <Box>{primaryControl(() => undefined)}</Box>}
      <Box data-testid="graphic-planting-properties" sx={{ minWidth: 0 }}>{children}</Box>
      {afterFields}
    </Box>;
  }
  const inSidebarHeader = headerTarget !== undefined;
  const summaryLine = (count || status) && (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
      {count && <Typography component="span" variant="caption" role="status"
        sx={{ display: 'block', overflowWrap: 'anywhere' }}>{count}</Typography>}
      {status}
    </Box>
  );
  return <Box ref={setPanelRef} component="section" aria-label={label} tabIndex={-1}
    data-testid={testId} data-individual-plants-panel={individual || undefined} data-planting-editor
    onKeyDown={onKeyDown}
    sx={theme => ({
      display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, p: 1,
      borderColor: 'divider', borderStyle: 'solid', borderWidth: individual ? 1 : '0 0 1px',
      borderRadius: individual ? 1 : 0, bgcolor: 'background.paper',
      [theme.breakpoints.down('md')]: {
        order: 2, flexShrink: 0,
        borderRadius: 0, borderWidth: '1px 0 0', paddingBottom: `max(${theme.spacing(1)}, env(safe-area-inset-bottom))`,
        maxHeight: `max(${theme.spacing(12)}, calc(var(--graphic-available-height, var(--graphic-small-viewport-height, 100svh)) * 0.62))`,
        '@media (max-height: 500px)': {
          maxHeight: `max(${theme.spacing(12)}, calc(var(--graphic-available-height, var(--graphic-small-viewport-height, 100svh)) * 0.74))`,
        },
      },
    })}>
    {inSidebarHeader && headerTarget && createPortal(<>
      <Typography component="h2" variant="subtitle2"
        sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Typography>
      <Stack direction="row" useFlexGap sx={{ gap: 0.5, flexShrink: 0, alignItems: 'center',
        '& .MuiButton-root': { minHeight: 44 } }}>{actions}</Stack>
    </>, headerTarget)}
    {inSidebarHeader ? (target || summaryLine) && <Box sx={{ minWidth: 0, pb: 0.5 }}>
      {target && <Typography component="span" variant="caption" data-testid="planting-target"
        sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}>{target}</Typography>}
      {summaryLine}
    </Box> : <Stack direction="row" sx={theme => ({
      alignItems: 'center', gap: 0.5, flexShrink: 0, flexWrap: 'wrap', minWidth: 0,
      ...(stableActions && { display: { xs: 'contents', md: 'flex' }, flexDirection: 'column-reverse', alignItems: 'stretch' }),
      [theme.breakpoints.up('md')]: { pb: 0.5 },
      [theme.breakpoints.down('md')]: {
        '@media (max-height: 500px)': {
          display: 'flex', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.25,
        },
      },
    })}>
      <Box data-testid={summaryTestId} sx={theme => ({
        flex: stableActions ? '0 1 auto' : '1 1 88px', minWidth: 0, order: 0,
        [theme.breakpoints.down('md')]: {
          '@media (max-height: 500px)': {
            flex: '1 1 180px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0,
          },
        },
      })}>
        <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere', display: { xs: 'none', md: 'block' } }}>{title}</Typography>
        <Button ref={disclosureRef} type="button" aria-expanded={expanded} aria-controls={fieldsId}
          onClick={() => setExpanded(open => !open)}
          endIcon={expanded ? <ExpandMoreIcon /> : <ExpandLessIcon />}
          sx={{ display: { xs: 'inline-flex', md: 'none' }, minHeight: 44, minWidth: 0, maxWidth: '100%',
            px: 0.5, justifyContent: 'flex-start', textAlign: 'start', overflowWrap: 'anywhere' }}>
          {title}
        </Button>
        {target && <Typography component="span" variant="caption" data-testid="planting-target"
          sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}>{target}</Typography>}
        {summaryLine}
      </Box>
      <Stack direction="row" useFlexGap sx={theme => ({
        gap: 0.5, flexWrap: 'wrap', alignItems: 'center', ml: 'auto',
        ...(stableActions && { order: { xs: 1, md: 0 }, flexShrink: 0 }),
        [theme.breakpoints.down('md')]: {
          '@media (max-height: 500px)': { order: 0 },
        },
        '& .MuiButton-root': { minHeight: 44, minWidth: { xs: 44, md: undefined }, px: { xs: 1, md: undefined } },
      })}>{actions}</Stack>
    </Stack>}
    {stickySummary && summary && <Box data-testid="graphic-planting-summary"
      sx={{ flexShrink: 0, pb: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
      {summary}
    </Box>}
    {primaryControl && <Box sx={{ flexShrink: 0 }}>{primaryControl(() => setExpanded(true))}</Box>}
    {footer && <Box sx={{ flexShrink: 0, pt: 0.5, pb: 0.25, overflowWrap: 'anywhere',
      maxHeight: { xs: 'calc(100% - 56px)', md: '45%' }, overflowY: 'auto' }}
      data-testid="graphic-planting-status">{footer}</Box>}
    {!expanded && collapsedFeedback && <Typography role="status" variant="body2" color="error"
      sx={{ display: { md: 'none' } }}>{collapsedFeedback}</Typography>}
    <Box id={fieldsId} data-testid="graphic-planting-properties"
      sx={{ display: { xs: expanded ? 'block' : 'none', md: 'block' }, overflowY: 'auto',
        overscrollBehavior: 'contain', minHeight: 0, minWidth: 0, flex: '0 1 auto', pt: 1 }}>
      {!stickySummary && summary && <Box data-testid="graphic-planting-summary" sx={{ mb: 1 }}>{summary}</Box>}
      {children}
    </Box>
  </Box>;
});
