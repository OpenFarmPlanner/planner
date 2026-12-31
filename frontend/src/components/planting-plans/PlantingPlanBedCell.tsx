import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import { Alert, Box, IconButton, Popover, Typography } from '@mui/material';
import type { GridRowId } from '@mui/x-data-grid';

import type { RotationFinding, RotationStatus } from '../../api/types';
import { useTranslation } from '../../i18n';
import { SearchHighlightedText } from '../../search/SearchHighlightedText';
import { isContextMenuDismissGestureInProgress } from '../../utils/contextMenu';
import { AppTooltip } from '../AppTooltip';
import { isTextClipped } from '../textClipping';
import { isAnyContextMenuOpen } from '../contextMenu/contextMenuOpenState';
import { useDialogEditCellOpenRequest, useDialogEditRowEditing } from '../data-grid/DialogEditCellContext';
import { useGridEditCellError } from '../data-grid/GridEditErrorContext';
import { dismissGridTooltipForEdit, useGridTooltipScope } from '../data-grid/gridTooltipState';
import { BED_PATH_SEPARATOR, type BedPickerOption, type BedPickerResult, type HistoricalAreaKind } from './bedPickerOptions';
import { InlineBedPicker, type IndividualPickerChoices } from './InlineBedPicker';
import { RotationCheckPanel } from './rotation/RotationCheckPanel';
import { ReadOnlyRotationWarning, RotationStatusIcon } from './rotation/RotationStatusIcon';
import { getMissingDataLines, getTableRotationStatus } from './rotation/rotationCopy';
import type { RotationInput } from './rotation/useRotationQueries';

interface PlantingPlanBedCellProps {
  rowId: GridRowId;
  field: string;
  hasFocus: boolean;
  readOnly: boolean;
  /** Disables accepting rotation warnings; defaults to `readOnly`. */
  rotationReadOnly?: boolean;
  editing?: boolean;
  /** `historical` names the kind of a retained area removed in the selected season (#2130). */
  path: { locationName: string; fieldName: string; name: string; historical?: HistoricalAreaKind | null };
  options: BedPickerResult[];
  selected?: BedPickerOption;
  /** The plan's own retained area, shown in the picker as its current, non-selectable value. */
  historical?: BedPickerResult;
  rotation: RotationInput & {
    status: RotationStatus | null;
    findings?: RotationFinding[] | null;
    cultureLabel: string;
  };
  onSelect: (bedId: number, freeAreaSqm: number | null) => Promise<boolean>;
  onAccept: (accepted: boolean) => Promise<void>;
  endAdornment?: ReactNode;
  individualChoices?: IndividualPickerChoices;
}

export function PlantingPlanBedCell({
  rowId, field, hasFocus, readOnly, rotationReadOnly, editing = false, path, options, selected, historical, rotation,
  onSelect, onAccept, endAdornment, individualChoices,
}: PlantingPlanBedCellProps) {
  const { t } = useTranslation('plantingPlans');
  const tooltipScope = useGridTooltipScope();
  const cellError = useGridEditCellError(rowId, field);
  const isRowEditingInGrid = useDialogEditRowEditing(rowId);
  const cellRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const rotationButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const pendingSelectionRef = useRef(false);
  const [editor, setEditor] = useState<{ anchor: HTMLElement; initialQuery: string } | null>(null);
  const [conflictAnchor, setConflictAnchor] = useState<HTMLButtonElement | null>(null);
  const [savingBed, setSavingBed] = useState(false);
  const [pendingAcceptance, setPendingAcceptance] = useState<boolean | null>(null);
  const [saveError, setSaveError] = useState(false);
  const conflictId = useId();

  const openEditor = useCallback((initialQuery = ''): void => {
    const anchor = cellRef.current;
    if (readOnly || !anchor || pendingSelectionRef.current
      || isAnyContextMenuOpen() || isContextMenuDismissGestureInProgress()) return;
    setEditor((opened) => opened ?? { anchor, initialQuery });
  }, [readOnly]);
  useDialogEditCellOpenRequest(rowId, field, openEditor);

  const closeEditor = useCallback((restoreFocus: boolean): void => {
    dismissGridTooltipForEdit(tooltipScope);
    restoreFocusRef.current = restoreFocus;
    setEditor(null);
  }, [tooltipScope]);
  useLayoutEffect(() => {
    if (!editor && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      textRef.current?.focus({ preventScroll: true });
    }
  }, [editor]);

  const submitBed = async (bedId: number, freeAreaSqm: number | null): Promise<boolean> => {
    if (pendingSelectionRef.current) return false;
    pendingSelectionRef.current = true;
    setSavingBed(true);
    try {
      return await onSelect(bedId, freeAreaSqm);
    } finally {
      pendingSelectionRef.current = false;
      setSavingBed(false);
    }
  };

  const prefix = [path.locationName, path.fieldName].filter(Boolean).join(BED_PATH_SEPARATOR);
  const removedSuffix = path.historical ? t(`historicalAreaSuffix.${path.historical}`) : '';
  const shrinkName = Boolean(removedSuffix && path.name);
  const isPlaceholder = !path.name && !prefix;
  const areaPath = [[prefix, path.name].filter(Boolean).join(BED_PATH_SEPARATOR), removedSuffix].filter(Boolean).join(' ');
  const status = getTableRotationStatus(rotation.status, rotation.findings);
  const rotationLocked = rotationReadOnly ?? readOnly;
  const showRotation = !rotationLocked && !savingBed && (status === 'conflict' || status === 'accepted' || status === 'info');
  const showEditChrome = Boolean((editing || isRowEditingInGrid) && !readOnly && !editor);
  const label = showRotation ? t(`bedPicker.rotation.${status}`) : '';
  const statusTooltip = status === 'info'
    ? getMissingDataLines(rotation.findings, t, rotation.cultureLabel).join(' ')
    : label;

  const setAcceptance = async (accepted: boolean): Promise<void> => {
    if (pendingAcceptance !== null) return;
    setSaveError(false);
    setPendingAcceptance(accepted);
    try {
      await onAccept(accepted);
    } catch {
      setSaveError(true);
    } finally {
      setPendingAcceptance(null);
    }
  };

  return (
    <Box
      ref={cellRef}
      sx={{
        display: 'flex',
        minWidth: 0,
        width: '100%',
        height: '100%',
        alignItems: 'center',
        gap: 0.25,
        ...(showEditChrome ? {
          boxSizing: 'border-box',
          pl: 1.25,
          pr: 0.75,
          border: '1px solid',
          borderColor: cellError.errorMessage ? 'error.main' : 'primary.main',
          borderRadius: 1,
          cursor: 'pointer',
        } : {}),
      }}
    >
      {editor ? (
        <InlineBedPicker
          {...editor}
          options={options}
          selected={selected}
          historical={historical}
          rotation={rotation}
          onClose={closeEditor}
          onSelect={submitBed}
          individual={individualChoices}
        />
      ) : (
        <>
          <AppTooltip
            title={areaPath}
            // The full path only when part of it is cut off (#2373).
            isEligible={isTextClipped}
            open={conflictAnchor ? false : undefined}
            cellHasFocus={hasFocus}
            describeChild
            disableInteractive
          >
            <Box
              component="span"
              ref={textRef}
              tabIndex={hasFocus ? 0 : -1}
              onKeyDown={(event) => {
                if (event.key === 'Tab' && !event.shiftKey && rotationButtonRef.current) {
                  event.preventDefault();
                  event.stopPropagation();
                  rotationButtonRef.current.focus();
                }
              }}
              sx={{
                flex: 1,
                minWidth: 0,
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                overflow: 'hidden',
                whiteSpace: 'nowrap',
                outline: 'none',
              }}
            >
              {prefix && (
                <Typography component="span" variant="body2" color="text.secondary" noWrap sx={{ minWidth: 0 }}>
                  <SearchHighlightedText text={prefix} />
                </Typography>
              )}
              {prefix && path.name && <Box component="span" aria-hidden sx={{ mx: 0.5, color: 'text.secondary' }}>›</Box>}
              {/* A long removed name yields to its suffix, which stays visible. */}
              <Typography component="span" variant="body2" noWrap={shrinkName || isPlaceholder}
                sx={{
                  fontWeight: path.name ? 500 : 400,
                  flexShrink: shrinkName || isPlaceholder ? 1 : 0,
                  minWidth: shrinkName ? '3ch' : isPlaceholder ? 0 : undefined,
                }}>
                {path.name ? <SearchHighlightedText text={path.name} /> : !prefix && t('placeholders.selectArea')}
              </Typography>
              {removedSuffix && (
                <Typography component="span" variant="body2" color="text.secondary" sx={{ flexShrink: 0, ml: 0.5 }}>
                  {` ${removedSuffix}`}
                </Typography>
              )}
            </Box>
          </AppTooltip>
          {endAdornment}
          {rotationLocked && (status === 'conflict' || status === 'info') && (
            <ReadOnlyRotationWarning status={status} findings={rotation.findings} cultureLabel={rotation.cultureLabel} tabIndex={hasFocus ? 0 : -1} />
          )}
          {showRotation && (
            <AppTooltip title={statusTooltip}>
              <IconButton
                ref={rotationButtonRef}
                aria-label={label}
                aria-haspopup="dialog"
                aria-expanded={Boolean(conflictAnchor)}
                aria-controls={conflictAnchor ? conflictId : undefined}
                tabIndex={hasFocus ? 0 : -1}
                data-testid="rotation-status-button"
                onClick={(event) => {
                  event.stopPropagation();
                  setSaveError(false);
                  setConflictAnchor(event.currentTarget);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === 'Tab' && event.shiftKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    textRef.current?.focus();
                  } else if (event.key === 'Enter' || event.key === ' ') {
                    event.stopPropagation();
                  }
                }}
                sx={{ width: 32, minHeight: 32, flexShrink: 0, '@media (pointer: coarse)': { width: 44, minHeight: 44 } }}
              >
                <RotationStatusIcon status={status} fontSize="small" sx={status === 'accepted' ? { color: 'text.secondary' } : undefined} />
              </IconButton>
            </AppTooltip>
          )}
          {showEditChrome && (
            <ArrowDropDownIcon
              aria-hidden="true"
              data-testid="bed-cell-dropdown-arrow"
              sx={{ color: 'action.active', flexShrink: 0, pointerEvents: 'none' }}
            />
          )}
        </>
      )}
      {conflictAnchor && (
        <Popover
          open
          data-grid-view-control
          anchorEl={conflictAnchor}
          onClose={() => {
            if (pendingAcceptance !== null) return;
            setConflictAnchor(null);
          }}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          slotProps={{
            paper: {
              id: conflictId,
              role: 'dialog',
              'aria-label': label,
              'data-grid-view-control': true,
              sx: { width: 'min(460px, calc(100vw - 32px))', p: 1.5 },
            } as Record<string, unknown>,
          }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Box aria-busy={pendingAcceptance !== null}>
            <RotationCheckPanel
              input={rotation}
              bedLabel={path.name}
              cultureLabel={rotation.cultureLabel}
              acceptance={rotationLocked ? undefined : {
                accepted: pendingAcceptance ?? (status === 'accepted'),
                persisted: null,
                disabled: pendingAcceptance !== null,
                onChange: (value) => void setAcceptance(value),
              }}
              showConflictActions
            />
            {saveError && <Alert severity="error" sx={{ mt: 1 }}>{t('errors.save')}</Alert>}
          </Box>
        </Popover>
      )}
    </Box>
  );
}
