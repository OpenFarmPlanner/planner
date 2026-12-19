import { forwardRef, type KeyboardEvent, type ReactNode } from 'react';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import RedoIcon from '@mui/icons-material/Redo';
import UndoIcon from '@mui/icons-material/Undo';

import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { GraphicalParentAreaLink, type GraphicalParentArea } from './GraphicalParentAreaLink';

/**
 * A selection-dependent toolbar above the Graphic drawing area (#1776): the
 * selected object's name, its editable values and the actions that apply.
 * It is only rendered while something is selected, sits outside the canvas
 * so it never covers the object or its handles, and wraps on narrow screens.
 */
export const GraphicalContextToolbar = forwardRef<HTMLElement, {
  /** The accessible name of the toolbar region. */
  label: string;
  /** The visible name of the selected object. */
  title: string;
  /** Containing area link (e.g. parcel of a selected bed, #2742), always visible across breakpoints. */
  parentArea?: GraphicalParentArea;
  /** A short secondary text below the title; hidden on phones and in short landscape. */
  hint?: string | null;
  /** Full-width neutral notice rendered above the inputs (always visible across breakpoints, #2631). */
  banner?: ReactNode;
  testId?: string;
  children?: ReactNode;
  /** The actions, aligned to the end. */
  actions: ReactNode;
  /** A full-width row below, such as an error. */
  footer?: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}>(function GraphicalContextToolbar({ label, title, parentArea, hint, banner, testId, children, actions, footer, onKeyDown }, ref) {
  return (
    <Box ref={ref} component="section" aria-label={label} data-testid={testId} onKeyDown={onKeyDown}
      sx={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 1,
        px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'background.paper',
      }}>
      {/* The name gives way first; on phones the values move to a row below name and actions. */}
      <Box sx={{ order: 1, minWidth: 96, flex: '1 1 0', maxWidth: children ? { sm: 280 } : undefined }}>
        <Typography component="h2" variant="subtitle2" noWrap={Boolean(children)} title={title}>{title}</Typography>
        {parentArea && <GraphicalParentAreaLink parent={parentArea} />}
        {hint && <Typography variant="caption" color="text.secondary" component="p" sx={{
          display: { xs: 'none', md: 'block' }, '@media (max-height: 500px)': { display: 'none' },
        }}>{hint}</Typography>}
      </Box>
      {children && <Box sx={{ order: { xs: 3, sm: 2 }, flex: { xs: '1 1 100%', sm: '0 0 auto' }, minWidth: 0, maxWidth: '100%' }}>
        {children}
      </Box>}
      {/* Actions wrap instead of overflowing when several do not fit beside the name. */}
      <Stack direction="row" spacing={1} useFlexGap
        sx={{ order: { xs: 2, sm: 3 }, ml: 'auto', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        {actions}
      </Stack>
      {banner && <Box sx={{ order: 4, flex: '1 1 100%', minWidth: 0 }}>{banner}</Box>}
      {footer && <Box sx={{ order: 5, flex: '1 1 100%' }}>{footer}</Box>}
    </Box>
  );
});

/**
 * Undo and redo of an unsaved draft in a contextual toolbar (#1780), the same steps as
 * Ctrl/⌘+Z and Ctrl/⌘+Y. Phones keep the actions in one row: Undo only, Redo stays on the keyboard.
 */
export function DraftHistoryButtons({ canUndo, canRedo, disabled = false, onUndo, onRedo, compactRedo = false, showMobileRedo = false }: {
  canUndo: boolean;
  canRedo: boolean;
  disabled?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  compactRedo?: boolean;
  showMobileRedo?: boolean;
}) {
  const { t } = useTranslation('common');
  return <>
    <AppTooltip title={t('actions.undo')}>
      <span><IconButton aria-label={t('actions.undo')} aria-keyshortcuts="Control+Z Meta+Z"
        disabled={!canUndo || disabled} onClick={onUndo} sx={{ width: 44, height: 44 }}>
        <UndoIcon fontSize="small" /></IconButton></span>
    </AppTooltip>
    <AppTooltip title={t('actions.redo')}>
      <Box component="span" sx={{ display: { xs: showMobileRedo || (compactRedo && canRedo) ? 'inline-flex' : 'none', sm: 'inline-flex' } }}>
        <IconButton aria-label={t('actions.redo')} aria-keyshortcuts="Control+Y Meta+Shift+Z"
          disabled={!canRedo || disabled} onClick={onRedo} sx={{ width: 44, height: 44 }}>
          <RedoIcon fontSize="small" /></IconButton>
      </Box>
    </AppTooltip>
  </>;
}
