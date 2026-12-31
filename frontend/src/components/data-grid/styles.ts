/**
 * Central styling for MUI DataGrid components
 * 
 * This file provides common style objects that can be reused across
 * all DataGrid instances in the application for consistent styling.
 */

import { alpha } from '@mui/material/styles';
import type { Theme } from '@mui/material/styles';
import { highlightFlashAnimationSx, highlightFlashKeyframesSx } from '../feedback/highlightFlashStyles';
import { CALCULATED_COLUMN_CELL_CLASS, CALCULATED_COLUMN_HEADER_CLASS } from './calculatedColumns';
import {
  COUPLED_FIELD_HEADER_END_CLASS,
  COUPLED_FIELD_HEADER_START_CLASS,
} from './coupledFieldHeader';

const EDITING_ROW_BACKGROUND_ALPHA = 0.06;
const DIRTY_CELL_BACKGROUND_ALPHA = 0.08;
const SAVE_ERROR_CELL_BACKGROUND_ALPHA = 0.08;
const FOCUSED_CELL_BACKGROUND_ALPHA = 0.04;
const FOCUSED_CELL_RING_ALPHA = 0.48;
const LINKED_HIGHLIGHT_BACKGROUND_ALPHA = 0.1;
const LINKED_HIGHLIGHT_BORDER_ALPHA = 0.5;
const COUPLED_FIELD_HEADER_TINT_ALPHA_LIGHT = 0.07;
const COUPLED_FIELD_HEADER_TINT_ALPHA_DARK = 0.1;

const getCoupledFieldHeaderTint = (theme: Theme): string => alpha(
  theme.palette.primary.main,
  theme.palette.mode === 'dark' ? COUPLED_FIELD_HEADER_TINT_ALPHA_DARK : COUPLED_FIELD_HEADER_TINT_ALPHA_LIGHT,
);

/**
 * A hard-edge two-stop gradient standing in for "tint the header except for
 * a small gap on this half's own outer edge" — see the usage site for why
 * this is a `backgroundImage` and not an inset pseudo-element. `theme.direction`
 * decides the physical side `start`/`end` resolve to, matching what
 * `insetInlineStart`/`insetInlineEnd` would have picked for the gap.
 */
const getCoupledFieldHeaderTintBackground = (theme: Theme, position: 'start' | 'end'): string => {
  const tint = getCoupledFieldHeaderTint(theme);
  const gap = theme.spacing(1);
  const direction = theme.direction === 'rtl' ? 'to left' : 'to right';
  return position === 'start'
    ? `linear-gradient(${direction}, transparent 0, transparent ${gap}, ${tint} ${gap}, ${tint} 100%)`
    : `linear-gradient(${direction}, ${tint} 0, ${tint} calc(100% - ${gap}), transparent calc(100% - ${gap}), transparent 100%)`;
};
const EDITING_ROW_CELL_SELECTOR = [
  '& .ofp-row-editing .MuiDataGrid-cell',
  '& .ofp-row-editing:hover .MuiDataGrid-cell',
  '& .MuiDataGrid-row--editing .MuiDataGrid-cell',
  '& .MuiDataGrid-row--editing:hover .MuiDataGrid-cell',
].join(', ');
const EDITING_ROW_HOVER_CELL_SELECTOR = [
  '& .ofp-row-editing:hover .MuiDataGrid-cell',
  '& .MuiDataGrid-row--editing:hover .MuiDataGrid-cell',
].join(', ');
// `:not(.MuiDataGrid-row--editing)` keeps these overrides from clobbering the
// (intentional, separate) edit-mode row tint when a row happens to be both
// selected and in edit mode.
const SELECTED_ROW_SELECTOR = '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing)';
const SELECTED_ROW_CELL_SELECTOR = '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing) .MuiDataGrid-cell';
const SELECTED_ROW_FOCUS_CELL_SELECTOR = [
  '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing) .MuiDataGrid-cell:focus',
  '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing) .MuiDataGrid-cell:focus-within',
].join(', ');
const SELECTED_ROW_HOVER_SELECTOR = [
  '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing):hover',
  '& .MuiDataGrid-row.Mui-selected:not(.MuiDataGrid-row--editing):hover .MuiDataGrid-cell',
].join(', ');
const EDITABLE_CELL_SELECTORS = ['.MuiDataGrid-cell--editable', '.MuiDataGrid-cell[aria-readonly="false"]'];
const READ_ONLY_CELL_SELECTORS = [`.${CALCULATED_COLUMN_CELL_CLASS}`, '.MuiDataGrid-cell[aria-readonly="true"]'];

const cellBackgroundSelector = (cells: string[], prefix = '& ', suffix = ''): string => (
  cells.map(cell => `${prefix}${cell}${suffix}`).join(', ')
);
const SELECTED_ROW_CELL_PREFIX = `${SELECTED_ROW_SELECTOR} `;
const SELECTED_ROW_EDITABLE_CELL_SELECTOR = cellBackgroundSelector(EDITABLE_CELL_SELECTORS, SELECTED_ROW_CELL_PREFIX);
const SELECTED_ROW_EDITABLE_CELL_HOVER_SELECTOR = cellBackgroundSelector(EDITABLE_CELL_SELECTORS, SELECTED_ROW_CELL_PREFIX, ':hover');
const SELECTED_ROW_READ_ONLY_CELL_SELECTOR = cellBackgroundSelector(READ_ONLY_CELL_SELECTORS, SELECTED_ROW_CELL_PREFIX);
const SELECTED_ROW_READ_ONLY_CELL_HOVER_SELECTOR = cellBackgroundSelector(READ_ONLY_CELL_SELECTORS, `${SELECTED_ROW_SELECTOR}:hover `);

const getPrimaryOverlay = (theme: Theme, opacity: number): string =>
  alpha(theme.palette.primary.main, opacity);

const getDataGridCellFocusRing = (theme: Theme): string =>
  `inset 0 0 0 2px ${alpha(theme.palette.primary.main, FOCUSED_CELL_RING_ALPHA)}`;

const EDIT_CELL_OUTLINE_SELECTOR = [
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-notchedOutline',
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline',
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline',
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-root.Mui-error .MuiOutlinedInput-notchedOutline',
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-root.Mui-error:hover .MuiOutlinedInput-notchedOutline',
  '& .MuiDataGrid-cell--editing .MuiOutlinedInput-root.Mui-error.Mui-focused .MuiOutlinedInput-notchedOutline',
].join(', ');

const NORMAL_EDITING_CELL_SELECTOR = [
  '& .MuiDataGrid-cell--editing',
  '& .MuiDataGrid-cell--editing:focus',
  '& .MuiDataGrid-cell--editing:focus-within',
  '& .MuiDataGrid-cell--editing.Mui-error',
  '& .MuiDataGrid-cell--editing.Mui-error:focus',
  '& .MuiDataGrid-cell--editing.Mui-error:focus-within',
].join(', ');

/**
 * The subtle dotted underline that tells a table value has a record-specific
 * hint on hover or focus (a timing finding, a plan/actual comparison, why a
 * value is missing). It marks available information, not a warning or a
 * deviation: deviation stays bold (#1391), warnings keep their icon.
 */
export const cellHintUnderlineSx = {
  textDecorationLine: 'underline',
  textDecorationStyle: 'dotted',
  textDecorationColor: (theme: Theme) => theme.palette.info.main,
  textDecorationThickness: 2,
  textUnderlineOffset: 3,
} as const;

/** Marks a cell that a double click, Enter, F2 or typing would edit (desktop only). */
export const EDITABLE_CELL_CLASS = 'ofp-cell-editable';

/** Marks an edited cell whose value was rejected on save. */
export const SAVE_ERROR_CELL_CLASS = 'ofp-cell-save-error';

/** Marks an unlocked dialog-edited cell (e.g. bed) while its row is in edit mode. */
export const DIALOG_EDIT_ACTIVE_CELL_CLASS = 'ofp-cell-dialog-editing';

/**
 * Common styles for MUI DataGrid components
 */
export const dataGridSx = {
  border: '1px solid',
  borderColor: 'surface.surfaceSoftBorder',
  borderRadius: 3,
  backgroundColor: 'surface.surfaceBackground',
  boxShadow: 1,
  '& .MuiDataGrid-columnHeaders': {
    backgroundColor: 'surface.surfaceSubtleBackground',
    borderBottom: '1px solid',
    borderBottomColor: 'surface.surfaceSoftBorder',
  },
  '& .MuiDataGrid-columnHeader:focus, & .MuiDataGrid-columnHeader:focus-within': {
    outline: 'none',
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  // Coupled-field header pairs (see coupledFieldHeader.ts): a subtle primary
  // tint across both halves' headers only — the same "tint the header, not
  // the cells below" pattern as the calculated columns' grey header
  // (CALCULATED_COLUMN_HEADER_CLASS), just with the primary colour instead of
  // grey. A gap on each half's outer edge keeps neighbouring columns/pairs
  // visually separate; the two halves' inner edges reach the column boundary
  // so the tint reads as one continuous patch spanning both headers. This is
  // a plain `backgroundImage` hard-edge gradient rather than an absolutely
  // positioned pseudo-element on purpose: MUI's column auto-sizing measures
  // header content via `ResizeObserver`, and an extra generated box in the
  // header was visibly destabilizing that measurement (the header and the
  // toolbar's "Spalten" button jittered by a pixel on every render). A
  // background is a paint-only layer with no box of its own, so it can't
  // feed back into that observer.
  [`& .MuiDataGrid-columnHeader.${COUPLED_FIELD_HEADER_START_CLASS}`]: {
    backgroundImage: (theme: Theme) => getCoupledFieldHeaderTintBackground(theme, 'start'),
  },
  [`& .MuiDataGrid-columnHeader.${COUPLED_FIELD_HEADER_END_CLASS}`]: {
    backgroundImage: (theme: Theme) => getCoupledFieldHeaderTintBackground(theme, 'end'),
  },
  '& .MuiDataGrid-row': {
    minHeight: 44,
  },
  // A row the user just created, moved to the top (`pinCreatedRowsToTop`).
  '& .ofp-row-created .MuiDataGrid-cell': highlightFlashAnimationSx,
  ...highlightFlashKeyframesSx,
  '& .MuiDataGrid-row:hover': {
    backgroundColor: 'surface.surfaceHoverBackground',
  },
  [`& .MuiDataGrid-cell.${EDITABLE_CELL_CLASS}`]: {
    cursor: 'text',
  },
  '& .MuiDataGrid-row:hover .MuiDataGrid-cell': {
    backgroundColor: 'surface.surfaceHoverBackground',
  },
  '& .MuiDataGrid-cell': {
    borderColor: 'surface.surfaceSoftBorder',
    transition: 'background-color 0.15s ease, box-shadow 0.15s ease',
  },
  '& .MuiDataGrid-cell.ofp-cell-full-tooltip': {
    position: 'relative',
  },
  [cellBackgroundSelector(EDITABLE_CELL_SELECTORS)]: {
    bgcolor: (theme: Theme) =>
      theme.palette.mode === 'dark'
        ? theme.palette.action.selected
        : (theme.palette.surface?.surfaceBackground ?? theme.palette.background.paper),
    cursor: 'pointer',
  },
  [cellBackgroundSelector(EDITABLE_CELL_SELECTORS, '& ', ':hover')]: {
    backgroundColor: 'surface.surfaceHoverBackground',
  },
  '& .MuiDataGrid-cell--editing': {
    overflow: 'hidden',
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, EDITING_ROW_BACKGROUND_ALPHA),
  },
  [NORMAL_EDITING_CELL_SELECTOR]: {
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  [`& .MuiDataGrid-cell.${DIALOG_EDIT_ACTIVE_CELL_CLASS}`]: {
    padding: 0,
    overflow: 'hidden',
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, EDITING_ROW_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
    cursor: 'pointer',
  },
  [`& .MuiDataGrid-cell.${DIALOG_EDIT_ACTIVE_CELL_CLASS}:focus, & .MuiDataGrid-cell.${DIALOG_EDIT_ACTIVE_CELL_CLASS}:focus-within`]: {
    overflow: 'hidden',
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  '& .MuiDataGrid-cell--editing .MuiInputBase-root': {
    minHeight: '100%',
    height: 'auto',
    alignItems: 'center',
  },
  [EDIT_CELL_OUTLINE_SELECTOR]: {
    borderColor: (theme: Theme) => `${theme.palette.primary.main} !important`,
  },
  '& .MuiDataGrid-cell.Mui-error': {
    boxShadow: 'none',
  },
  '& .MuiDataGrid-cell--editing .MuiFormLabel-root.Mui-error': {
    color: 'text.secondary',
  },
  '& .MuiDataGrid-cell--editing .MuiFormHelperText-root.Mui-error': {
    color: 'text.secondary',
  },
  '& .MuiDataGrid-cell--editing .MuiInputBase-root.Mui-error .MuiSvgIcon-root': {
    color: 'action.active',
  },
  '& .MuiDataGrid-cell--editing .MuiInputBase-root.Mui-error::before, & .MuiDataGrid-cell--editing .MuiInputBase-root.Mui-error::after': {
    borderColor: (theme: Theme) => `${theme.palette.primary.main} !important`,
  },
  '& .MuiDataGrid-cell--editing .MuiInputBase-input': {
    lineHeight: 1.4,
    paddingTop: 1,
    paddingBottom: 1,
  },
  '& .MuiDataGrid-cell--editing .MuiSelect-select': {
    minHeight: 'unset !important',
    display: 'flex',
    alignItems: 'center',
    lineHeight: 1.4,
    paddingTop: 1,
    paddingBottom: 1,
  },
  '& .MuiDataGrid-cell:focus, & .MuiDataGrid-cell:focus-within': {
    outline: 'none',
    overflow: 'visible',
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, FOCUSED_CELL_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  '& .MuiDataGrid-columnHeaderTitleContainer': {
    minWidth: 0,
  },
  '& .ofp-cell-error': {
    boxShadow: 'none',
  },
  '& .MuiDataGrid-row:hover .ofp-cell-error': {
    boxShadow: 'none',
  },
  '& .MuiDataGrid-cell.ofp-cell-error:focus, & .MuiDataGrid-cell.ofp-cell-error:focus-within': {
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  '& .ofp-cell-dirty': {
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, DIRTY_CELL_BACKGROUND_ALPHA),
  },
  '& .MuiDataGrid-row:hover .ofp-cell-dirty': {
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, DIRTY_CELL_BACKGROUND_ALPHA),
  },
  // A coupled-field partner cell that was just recomputed live while its
  // sibling is being edited (see PlantingPlans.tsx's live-link handlers).
  // `secondary` keeps this clearly distinct from the `primary`-based focus
  // ring on the cell the user is actually typing into.
  '& .MuiDataGrid-cell.ofp-cell-linked-highlight': {
    backgroundColor: (theme: Theme) => alpha(theme.palette.secondary.main, LINKED_HIGHLIGHT_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => `inset 0 0 0 2px ${alpha(theme.palette.secondary.main, LINKED_HIGHLIGHT_BORDER_ALPHA)}`,
  },
  '& .MuiDataGrid-row:hover .ofp-cell-linked-highlight': {
    backgroundColor: (theme: Theme) => alpha(theme.palette.secondary.main, LINKED_HIGHLIGHT_BACKGROUND_ALPHA),
  },
  '& .ofp-row-editing, & .MuiDataGrid-row--editing': {
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, EDITING_ROW_BACKGROUND_ALPHA),
  },
  [EDITING_ROW_CELL_SELECTOR]: {
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, EDITING_ROW_BACKGROUND_ALPHA),
  },
  [`& .${CALCULATED_COLUMN_HEADER_CLASS}`]: {
    backgroundColor: 'action.disabledBackground',
    color: 'text.primary',
  },
  [`& .${CALCULATED_COLUMN_HEADER_CLASS}:hover`]: {
    backgroundColor: 'action.disabledBackground',
  },
  [cellBackgroundSelector(READ_ONLY_CELL_SELECTORS)]: {
    backgroundColor: 'action.disabledBackground',
    color: 'text.primary',
  },
  // Translucent, so it lies over the hover background of the row: the cell stays
  // recognizable as locked and turns slightly darker with the row (#3225).
  [cellBackgroundSelector(READ_ONLY_CELL_SELECTORS, '& .MuiDataGrid-row:hover ')]: {
    backgroundColor: 'action.disabledBackground',
  },
  [EDITING_ROW_HOVER_CELL_SELECTOR]: {
    backgroundColor: (theme: Theme) => getPrimaryOverlay(theme, EDITING_ROW_BACKGROUND_ALPHA),
  },
  // Cells whose value was rejected by a save attempt: show the themed error
  // outline and tint while the row stays in edit mode so the user can see which
  // cell to correct (never on untouched draft cells before a save attempt).
  [`& .MuiDataGrid-row--editing .MuiDataGrid-cell.${SAVE_ERROR_CELL_CLASS}, & .ofp-row-editing .MuiDataGrid-cell.${SAVE_ERROR_CELL_CLASS}`]: {
    backgroundColor: (theme: Theme) => alpha(theme.palette.error.main, SAVE_ERROR_CELL_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => `inset 0 0 0 2px ${theme.palette.error.main}`,
  },
  [`& .MuiDataGrid-row--editing:hover .MuiDataGrid-cell.${SAVE_ERROR_CELL_CLASS}, & .ofp-row-editing:hover .MuiDataGrid-cell.${SAVE_ERROR_CELL_CLASS}`]: {
    backgroundColor: (theme: Theme) => alpha(theme.palette.error.main, SAVE_ERROR_CELL_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => `inset 0 0 0 2px ${theme.palette.error.main}`,
  },
  [`& .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS}, & .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS}:focus, & .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS}:focus-within`]: {
    backgroundColor: (theme: Theme) => alpha(theme.palette.error.main, SAVE_ERROR_CELL_BACKGROUND_ALPHA),
    boxShadow: (theme: Theme) => `inset 0 0 0 2px ${theme.palette.error.main}`,
  },
  [`& .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS} .MuiOutlinedInput-notchedOutline, & .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS} .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline, & .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS} .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline`]: {
    borderColor: (theme: Theme) => `${theme.palette.error.main} !important`,
  },
  [`& .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS} .MuiInputBase-root.Mui-error::before, & .MuiDataGrid-cell--editing.${SAVE_ERROR_CELL_CLASS} .MuiInputBase-root.Mui-error::after`]: {
    borderColor: (theme: Theme) => `${theme.palette.error.main} !important`,
  },
  // Row "selection" here only tracks which row keyboard shortcuts (delete,
  // duplicate, etc.) act on — it is not a visible multi-select feature, so a
  // selected row must look identical to any other row except while actually
  // hovered or its cell is focused. The rules below undo MUI DataGrid's
  // built-in persistent `.Mui-selected` background, then restore the
  // specific backgrounds (calculated column, editable cell, hover) that a
  // plain cell would otherwise still have.
  [SELECTED_ROW_SELECTOR]: {
    backgroundColor: 'transparent',
  },
  [SELECTED_ROW_CELL_SELECTOR]: {
    backgroundColor: 'transparent',
  },
  [SELECTED_ROW_FOCUS_CELL_SELECTOR]: {
    backgroundColor: 'transparent',
    boxShadow: (theme: Theme) => getDataGridCellFocusRing(theme),
  },
  [SELECTED_ROW_HOVER_SELECTOR]: {
    backgroundColor: 'surface.surfaceHoverBackground',
  },
  [SELECTED_ROW_EDITABLE_CELL_SELECTOR]: {
    bgcolor: (theme: Theme) =>
      theme.palette.mode === 'dark'
        ? theme.palette.action.selected
        : (theme.palette.surface?.surfaceBackground ?? theme.palette.background.paper),
  },
  [SELECTED_ROW_EDITABLE_CELL_HOVER_SELECTOR]: {
    backgroundColor: 'surface.surfaceHoverBackground',
  },
  [SELECTED_ROW_READ_ONLY_CELL_SELECTOR]: {
    backgroundColor: 'action.disabledBackground',
    color: 'text.primary',
  },
  [SELECTED_ROW_READ_ONLY_CELL_HOVER_SELECTOR]: {
    backgroundColor: 'action.disabledBackground',
  },
};

/**
 * Common styles for footer containers in DataGrid
 */
export const dataGridFooterSx = {
  p: 1,
  display: 'flex',
  justifyContent: 'center',
  flexWrap: 'wrap',
  gap: 1,
  borderTop: '1px solid',
  borderColor: 'divider',
  position: 'sticky',
  bottom: 0,
  backgroundColor: 'surface.surfaceBackground',
  zIndex: 2,
};

/**
 * Subtle, row-like "add" action shown in the DataGrid footer — deliberately not
 * styled as a primary/contained button so it reads as a table affordance rather
 * than competing with the page's main call-to-action button.
 */
export const dataGridAddRowButtonSx = {
  color: 'text.secondary',
  textTransform: 'none',
  fontWeight: 400,
  justifyContent: 'flex-start',
  minHeight: 44,
  minWidth: 44,
  px: 1.5,
  borderRadius: 1,
  '&:hover': {
    backgroundColor: 'surface.surfaceHoverBackground',
    color: 'primary.main',
  },
};

/**
 * Common styles for delete action IconButtons
 */
export const deleteIconButtonSx = {
  color: 'error.main',
  '&:hover': {
    backgroundColor: (theme: Theme) => alpha(theme.palette.error.main, 0.08),
  },
};
