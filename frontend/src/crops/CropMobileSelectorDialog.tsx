import type { ReactNode } from 'react';
import { useEffect, useMemo } from 'react';
import {
  Box,
  Dialog,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Typography,
} from '@mui/material';
import type { TFunction } from 'i18next';

import type { Crop } from '../api/api';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { getCropDisplayName } from './cropDisplay';
import {
  buildCropHierarchy,
  getFirstVarietyItem,
  getVarietyCropIdsByParent,
  type CropHierarchyItemKind,
} from './cropHierarchy';
import { flattenTreeRows } from '../components/hierarchy/utils/treeRows';
import { useExpandedState } from '../components/hierarchy/hooks/useExpandedState';
import { projectViewStateKey } from '../utils/viewStateStorage';
import { CropHierarchyExpandToggle } from './CropHierarchyExpandToggle';
import {
  CROP_LIBRARY_STATUS_ICON_SLOT,
  MOBILE_ROW_MIN_HEIGHT,
  MOBILE_TOUCH_TARGET_SIZE,
  mobileCropChevronButtonSx,
} from './cropHierarchyRowSx';
import { HighlightedText } from '../components/HighlightedText';
import { useSearchExpandedGroups } from './useSearchExpandedGroups';
import { CropBulkSelectionActions, CropBulkSelectionRow } from './CropBulkSelectionControls';
import { handleCropHierarchyExpandKey, useCropListKeyboardNavigation } from './useCropListKeyboardNavigation';
import type { ProjectCropSelection } from './useProjectCropSelection';
import { CropLibraryStatusCircle } from './CropLibraryStatusIcon';
import { resolveCropLibraryStatus } from './cropLibraryAction';

const EMPTY_MATCHED_GROUP_ROW_IDS: ReadonlySet<string> = new Set();

interface CropMobileSelectorDialogProps {
  open: boolean;
  onClose: () => void;
  /** The shared search/filter control rendered above the list. */
  selectorControl: ReactNode;
  crops: Crop[];
  projectId?: number | null;
  selectedCropId: number | undefined;
  selectedSpeciesViewKey?: string | null;
  onSelect: (crop: Crop, itemKind: CropHierarchyItemKind, speciesKey: string) => void;
  /** Lower-cased search needle: marks the hits and opens the groups they sit in. */
  highlightQuery?: string;
  /** Row ids of the Kultur groups the running search hit. */
  matchedGroupRowIds?: ReadonlySet<string>;
  bulkSelection?: ProjectCropSelection;
  bulkVisibleCropIds?: number[];
  onResetColors?: () => void;
  /** Shows each row's crop library status, as the desktop list does. */
  showLibraryStatus?: boolean;
  t: TFunction<'crops'>;
}

/**
 * Presentational full-screen crop picker for the unified mobile layout.
 * State (open flag, filtered crops, selected crop) and the select
 * handler live in CropDetail.tsx; this component only renders.
 */
export function CropMobileSelectorDialog({
  open,
  onClose,
  selectorControl,
  crops,
  projectId,
  selectedCropId,
  selectedSpeciesViewKey = null,
  onSelect,
  highlightQuery,
  matchedGroupRowIds = EMPTY_MATCHED_GROUP_ROW_IDS,
  bulkSelection,
  bulkVisibleCropIds,
  onResetColors,
  showLibraryStatus = false,
  t,
}: CropMobileSelectorDialogProps) {
  useOverlayHistory({
    open,
    onClose,
    historyKey: 'openFarmPlannerCropSelector',
  });
  const {
    expandedRows,
    toggleExpand,
    ensureExpanded,
    collapse,
  } = useExpandedState(projectViewStateKey('projectCropLibraryMobile', projectId));
  const hierarchyItems = useMemo(() => buildCropHierarchy(crops), [crops]);
  // The group holding the selected Sorte: kept open so the selected row can
  // never drop out of the list while the detail view still shows it.
  const selectedVarietyGroupRowIds = useMemo(() => {
    const selectedVariety = hierarchyItems.find((item) => (
      item.kind === 'variety'
      && item.crop?.id === selectedCropId
      && selectedSpeciesViewKey !== item.speciesKey
    ));
    return selectedVariety?.parentId ? new Set([selectedVariety.parentId]) : new Set<string>();
  }, [hierarchyItems, selectedCropId, selectedSpeciesViewKey]);
  useEffect(() => {
    selectedVarietyGroupRowIds.forEach((rowId) => ensureExpanded(rowId));
  }, [ensureExpanded, selectedVarietyGroupRowIds]);
  useSearchExpandedGroups({
    matchedGroupRowIds,
    isExpanded: (rowId) => expandedRows.has(rowId),
    ensureExpanded,
    collapse,
    keepExpandedRowIds: selectedVarietyGroupRowIds,
  });
  const varietyCropIdsByRow = useMemo(() => getVarietyCropIdsByParent(hierarchyItems), [hierarchyItems]);
  const visibleRows = useMemo(
    () => flattenTreeRows(hierarchyItems, { expandedIds: expandedRows }),
    [expandedRows, hierarchyItems],
  );
  const bulkSelecting = Boolean(bulkSelection?.selected);
  const navigableRows = useMemo(() => visibleRows.map(({ node }) => node), [visibleRows]);
  const listNavigation = useCropListKeyboardNavigation({
    items: navigableRows,
    selectedId: selectedCropId === undefined ? undefined : navigableRows.find(node => node.crop?.id === selectedCropId)?.id,
    getId: node => node.id,
  });

  return (
    <Dialog fullScreen open={open} onClose={onClose}>
      <DialogTitle>{t('selectCrop')}</DialogTitle>
      <DialogContent sx={{ px: 1.5, pb: 2 }}>
        {selectorControl}
        {bulkSelection && bulkVisibleCropIds ? (
          <CropBulkSelectionActions selection={bulkSelection} onOpenPreview={onClose} visibleIds={bulkVisibleCropIds}
            onResetColors={onResetColors} />
        ) : null}
        {visibleRows.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, py: 2 }}>
            {t('noOptionsEnhanced')}
          </Typography>
        ) : null}
        <List {...listNavigation.getListProps()} dense role={bulkSelecting ? 'list' : 'listbox'} aria-label={t('title')}
          sx={{ py: 0.5, px: 0.25, overflowY: 'auto' }}>
          {visibleRows.map(({ node, depth, hasChildren }) => {
            const crop = node.crop;
            // A species row with no dedicated varietyless entry has nothing of its own
            // to select — but it always has at least one variety underneath it, so
            // tapping it selects that first variety instead of doing nothing. Mirrors
            // the public crop library's mobile selector (PublicCropMobileSelectorDialog.tsx).
            const firstVarietyCrop = !crop
              ? getFirstVarietyItem(hierarchyItems, node.id)?.crop ?? null
              : null;
            const isClickable = crop?.id !== undefined || firstVarietyCrop !== null;
            const rowLabel = node.kind === 'species'
              ? node.label
              : node.label || (crop ? getCropDisplayName(crop) : '');
            const isRowSelected = Boolean(
              crop?.id !== undefined
              && selectedCropId === crop.id
              && (node.kind === 'species'
                ? selectedSpeciesViewKey === node.speciesKey || !(crop.variety || '').trim()
                : selectedSpeciesViewKey !== node.speciesKey),
            );
            const selectRow = () => {
              if (crop) {
                onSelect(crop, node.kind, node.speciesKey);
              } else if (firstVarietyCrop) {
                ensureExpanded(node.id);
                onSelect(firstVarietyCrop, 'variety', node.speciesKey);
              }
            };
            const expanded = expandedRows.has(node.id);
            const toggleRow = () => toggleExpand(node.id);
            const itemProps = listNavigation.getItemProps(node);
            const libraryStatus = showLibraryStatus && crop ? resolveCropLibraryStatus(crop, t) : null;
            const statusRowLabel = libraryStatus ? `${rowLabel}, ${libraryStatus.tooltip}` : undefined;
            return (
              <CropBulkSelectionRow key={`mobile-${node.id}`} selection={bulkSelection} crop={crop}
                groupCropIds={varietyCropIdsByRow.get(node.id)} groupLabel={rowLabel}>
                <Box component={bulkSelecting ? 'div' : 'li'} role={bulkSelecting ? undefined : 'presentation'}
                  sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
                  <ListItemButton
                    {...itemProps}
                    role={isClickable ? (bulkSelecting ? 'button' : 'option') : 'presentation'}
                    aria-label={statusRowLabel ?? (node.kind === 'species' ? node.label : undefined)}
                    aria-selected={isClickable && !bulkSelecting ? isRowSelected : undefined}
                    aria-current={bulkSelecting && isRowSelected ? 'true' : undefined}
                    aria-expanded={hasChildren ? expanded : undefined}
                    selected={isRowSelected}
                    disabled={!isClickable}
                    onKeyDown={(event) => {
                      itemProps.onKeyDown(event);
                      if (hasChildren) handleCropHierarchyExpandKey(event, expanded, toggleRow);
                    }}
                    onClick={selectRow}
                    onDoubleClick={(event) => {
                      if (!hasChildren) {
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                      toggleRow();
                    }}
                    sx={{
                      borderRadius: 1.25,
                      mb: 0.375,
                      pl: `calc(${0.75 + depth * 0.85}rem)`,
                      minHeight: MOBILE_ROW_MIN_HEIGHT,
                    }}
                  >
                    <CropHierarchyExpandToggle
                      hasChildren={hasChildren}
                      isExpanded={expanded}
                      onToggle={toggleRow}
                      tabIndex={-1}
                      expandLabel={t('hierarchy.expandCrop')}
                      collapseLabel={t('hierarchy.collapseCrop')}
                      sx={mobileCropChevronButtonSx}
                      placeholderWidth={MOBILE_TOUCH_TARGET_SIZE}
                    />
                    <ListItemText
                      primary={highlightQuery
                        ? <HighlightedText text={rowLabel} query={highlightQuery} />
                        : rowLabel}
                      slotProps={{
                        primary: {
                          sx: { fontSize: '0.95rem', fontWeight: node.kind === 'species' ? 700 : 500, overflowWrap: 'anywhere' },
                        },
                      }} />
                    {libraryStatus ? (
                      // Status only: a tap selects the row like anywhere else.
                      <Box component="span" role="img" aria-label={libraryStatus.tooltip}
                        data-testid="crop-list-library-status" data-status={libraryStatus.visual}
                        sx={{ display: 'inline-flex', justifyContent: 'center', width: CROP_LIBRARY_STATUS_ICON_SLOT, flexShrink: 0, ml: 1 }}>
                        <CropLibraryStatusCircle visual={libraryStatus.visual} />
                      </Box>
                    ) : null}
                  </ListItemButton>
                </Box>
              </CropBulkSelectionRow>
            );
          })}
        </List>
      </DialogContent>
    </Dialog>
  );
}
