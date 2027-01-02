import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { Field } from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import { isAdditiveClick } from '../../../utils/platform';
import { hasPersistedEntityId } from '../utils/hierarchyUtils';
import type { HierarchyRow } from '../utils/types';

interface SelectableArea {
  kind: 'field' | 'bed';
  id: number;
  locationId: number;
}

interface AreaSelection {
  scope: string;
  kind: SelectableArea['kind'];
  locationId: number;
  ids: ReadonlySet<number>;
  /** Started from the row menu: a tap then adds or removes a row, as in Graphic. */
  tapsSelect: boolean;
}

// Not `isInteractiveCellTarget`: the focused grid cell itself has a tab stop.
const ROW_CONTROL_SELECTOR = 'button, a[href], input, select, textarea, [role="button"], [role="menuitem"]';
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"]';
const NO_ROWS: HierarchyRow[] = [];

/** The saved parcel or bed a row stands for; null for every other row. */
export function selectableArea(row: HierarchyRow, fields: readonly Field[]): SelectableArea | null {
  if ((row.type !== 'field' && row.type !== 'bed') || row.isNew) return null;
  const id = row.type === 'field' ? row.fieldId : row.bedId;
  const fieldId = row.type === 'field' ? row.fieldId : row.field ?? row.fieldId;
  const locationId = row.locationId ?? fields.find((field) => field.id === fieldId)?.location;
  if (typeof id !== 'number' || !hasPersistedEntityId(id) || typeof locationId !== 'number') return null;
  return { kind: row.type, id, locationId };
}

interface UseHierarchyAreaSelectionParams {
  /** The rows the table shows; a selected row that is hidden does not count. */
  rows: HierarchyRow[];
  fields: readonly Field[];
  /** Project and season: the selection ends when either changes. */
  scope: string;
  /** The row picked last, which a first modifier click takes along (as in Graphic). */
  currentRowIdRef: React.RefObject<string | number | null>;
  /** The id of the row in edit mode, or null. */
  editingRowId: () => string | null;
}

/**
 * Several parcels or beds of one site in the table, picked like in Graphic:
 * Ctrl/⌘/Shift+click, or "Select several" in the row menu and then taps.
 */
export function useHierarchyAreaSelection({
  rows, fields, scope, currentRowIdRef, editingRowId,
}: UseHierarchyAreaSelectionParams) {
  const { t } = useTranslation('hierarchy');
  const [state, setState] = useState<AreaSelection | null>(null);
  const pointerType = useRef('');
  if (state && state.scope !== scope) setState(null);

  const selectedRows = useMemo(() => {
    if (!state) return NO_ROWS;
    return rows.filter((row) => {
      const area = selectableArea(row, fields);
      return area !== null && area.kind === state.kind && area.locationId === state.locationId
        && state.ids.has(area.id);
    });
  }, [fields, rows, state]);
  const selectedRowIds = useMemo(() => new Set(selectedRows.map((row) => row.id)), [selectedRows]);
  const clear = useCallback(() => setState(null), []);

  const pick = (row: HierarchyRow, fromMenu: boolean): void => {
    const area = selectableArea(row, fields);
    if (!area) return;
    const fits = (other: SelectableArea) => other.kind === area.kind && other.locationId === area.locationId;
    const chosen = selectedRows.flatMap((selected) => selectableArea(selected, fields) ?? []);
    if (chosen.length && !fits(chosen[0])) {
      showGlobalSnackbar({ severity: 'info', message: t('selection.sameKindAndSite') });
      return;
    }
    const ids = new Set(chosen.map((selected) => selected.id));
    if (!chosen.length && !fromMenu) {
      const current = rows.find((candidate) => candidate.id === currentRowIdRef.current);
      const previous = current ? selectableArea(current, fields) : null;
      if (previous && fits(previous) && previous.id !== area.id) ids.add(previous.id);
    }
    if (ids.has(area.id) && !fromMenu) ids.delete(area.id);
    else ids.add(area.id);
    const tapsSelect = fromMenu || (chosen.length > 0 && Boolean(state?.tapsSelect));
    setState(ids.size ? { scope, kind: area.kind, locationId: area.locationId, ids, tapsSelect } : null);
  };

  const rowAt = (target: EventTarget): HierarchyRow | null => {
    if (!(target instanceof Element) || target.closest(ROW_CONTROL_SELECTOR)) return null;
    if (!target.closest('[role="gridcell"]')) return null;
    const rowId = target.closest<HTMLElement>('[role="row"][data-id]')?.dataset.id;
    return rows.find((row) => String(row.id) === rowId) ?? null;
  };

  /** The row a click or tap adds to or drops from the selection; null for a plain one. */
  const pickedRow = (event: React.MouseEvent): HierarchyRow | null => {
    const tap = pointerType.current === 'touch' && selectedRows.length > 0 && Boolean(state?.tapsSelect);
    if (event.button !== 0 || (!tap && !isAdditiveClick(event))) return null;
    const row = rowAt(event.target);
    // Inside the edited row, a modifier click stays with the editor.
    return row && String(row.id) !== editingRowId() && selectableArea(row, fields) ? row : null;
  };

  const handlePointerDown = (event: React.PointerEvent): void => {
    pointerType.current = event.pointerType;
  };
  /**
   * Keeps the cell focus and the browser's text selection out of a selecting
   * click; true tells the table to end an open edit, as no focus change will.
   */
  const handleMouseDown = (event: React.MouseEvent): boolean => {
    if (!pickedRow(event)) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const handleClick = (event: React.MouseEvent): void => {
    const row = pickedRow(event);
    if (row) {
      event.preventDefault();
      event.stopPropagation();
      pick(row, false);
    } else if (rowAt(event.target) && !isAdditiveClick(event)) {
      clear();
    }
  };
  const handleDoubleClick = (event: React.MouseEvent): void => {
    if (pickedRow(event)) event.stopPropagation();
  };

  const hasSelection = selectedRows.length > 0;
  useEffect(() => {
    if (!hasSelection) return undefined;
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || editingRowId() !== null) return;
      if (event.target instanceof Element && event.target.closest(OVERLAY_SELECTOR)) return;
      clear();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [clear, editingRowId, hasSelection]);

  return {
    selectedRows,
    selectedRowIds,
    /** The row menu's "Select several": adds the row and lets taps select further ones. */
    selectFromMenu: (row: HierarchyRow) => pick(row, true),
    clear,
    handlePointerDown,
    handleMouseDown,
    handleClick,
    handleDoubleClick,
  };
}
