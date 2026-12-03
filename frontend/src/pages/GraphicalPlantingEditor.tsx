import { forwardRef, useId, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';

export const GraphicalPlantingEditor = forwardRef<HTMLElement, {
  title: string;
  label: string;
  count?: string;
  actions: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  collapsedFeedback?: string | null;
  disclosureRef?: RefObject<HTMLButtonElement | null>;
  individual?: boolean;
  initiallyExpanded: boolean;
  testId?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}>(function GraphicalPlantingEditor({
  title, label, count, actions, children, footer, collapsedFeedback, disclosureRef, individual, initiallyExpanded, testId, onKeyDown,
}, ref) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const fieldsId = useId();
  return <Box ref={ref} component="section" aria-label={label} tabIndex={-1}
    data-testid={testId} data-individual-plants-panel={individual || undefined} data-planting-editor
    onKeyDown={onKeyDown}
    sx={theme => ({
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, p: 1,
      minWidth: 0, borderColor: 'divider', borderStyle: 'solid', borderWidth: individual ? 1 : '0 0 1px',
      borderRadius: individual ? 1 : 0, bgcolor: 'background.paper',
      [theme.breakpoints.down('md')]: {
        order: 2, flexShrink: 0, flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch', gap: 0,
        borderRadius: 0, borderWidth: '1px 0 0', paddingBottom: `max(${theme.spacing(1)}, env(safe-area-inset-bottom))`,
        maxHeight: `max(${theme.spacing(12)}, calc(var(--graphic-available-height, 100dvh) * 0.62))`,
      },
    })}>
    <Stack direction="row" sx={theme => ({
      alignItems: 'center', gap: 1, minWidth: 0, flex: individual ? '1 1 100%' : '1 1 160px',
      flexWrap: 'wrap', ...(!individual && { display: 'contents' }), [theme.breakpoints.down('md')]: {
        display: 'flex', flex: '0 0 auto', alignItems: 'center',
      },
    })}>
      <Box sx={{ flex: '1 1 88px', minWidth: 0, order: 0 }}>
        <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere', display: { xs: 'none', md: 'block' } }}>{title}</Typography>
        <Button ref={disclosureRef} type="button" aria-expanded={expanded} aria-controls={fieldsId}
          onClick={() => setExpanded(open => !open)}
          endIcon={expanded ? <ExpandMoreIcon /> : <ExpandLessIcon />}
          sx={{ display: { xs: 'inline-flex', md: 'none' }, minHeight: 44, minWidth: 0, maxWidth: '100%',
            px: 0.5, justifyContent: 'flex-start', textAlign: 'start', overflowWrap: 'anywhere' }}>
          {title}
        </Button>
        {count && <Typography component="span" variant="caption" role="status" sx={{ display: { xs: 'block', md: individual ? 'block' : 'none' } }}>{count}</Typography>}
      </Box>
      <Stack direction="row" useFlexGap sx={{ order: { md: individual ? 0 : 2 }, gap: 0.5, flexWrap: 'wrap', alignItems: 'center', ml: 'auto',
        '& .MuiButton-root': { minHeight: 44, minWidth: { xs: 44, md: undefined }, px: { xs: 1, md: undefined } } }}>{actions}</Stack>
    </Stack>
    {footer && <Box sx={{ width: '100%', order: { md: 3 }, overflowWrap: 'anywhere', maxHeight: { xs: '25dvh', md: 'none' }, overflowY: 'auto' }}>{footer}</Box>}
    {!expanded && collapsedFeedback && <Typography role="status" variant="body2" color="error"
      sx={{ display: { md: 'none' } }}>{collapsedFeedback}</Typography>}
    <Box id={fieldsId} sx={{ display: { xs: expanded ? 'block' : 'none', md: 'block' },
      overflowY: { xs: 'auto', md: 'visible' }, overscrollBehavior: 'contain', minHeight: 0, minWidth: 0,
      flex: { xs: '0 1 auto', md: individual ? '1 1 100%' : '1 1 auto' }, pt: { xs: 1, md: 0 } }}>
      {children}
    </Box>
  </Box>;
});
