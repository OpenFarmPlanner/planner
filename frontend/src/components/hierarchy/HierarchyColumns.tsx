/**
 * Column definitions for hierarchy grid
 */

import type { FocusEvent, ReactElement, KeyboardEvent, MouseEvent, PointerEvent, TouchEvent } from 'react';
import { GridEditInputCell } from '@mui/x-data-grid';
import type {
  GridColDef,
  GridRenderCellParams,
  GridRenderEditCellParams,
} from '@mui/x-data-grid';
import type { TFunction } from 'i18next';
import { Box } from '@mui/material';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import type { HierarchyRow } from './utils/types';
import {
  calculateAreaValue,
  formatDimensionDisplayValue,
  getDimensionRowState,
  isDimensionCellIncomplete,
  type DimensionCellType,
} from './utils/dimensionCellState';
import { NotesCell } from '../data-grid/NotesCell';
import { getHierarchyNameTextOffsetPx, renderNameCell } from './hierarchyNameCell';
import {
  NON_BLOCKING_TOOLTIP_PROPS,
  type HierarchyColumnOptions,
  type NameCellCallbacks,
} from './hierarchyColumnShared';
import { getPlainExcerpt } from '../data-grid/markdown';
import { CALCULATED_COLUMN_CELL_CLASS, getCalculatedColumnProps } from '../data-grid/calculatedColumns';
import { HierarchyLevelButtons } from './HierarchyLevelToggle';
import { FullCellTooltip, FULL_CELL_TOOLTIP_CELL_CLASS } from '../data-grid/FullCellTooltip';
import { cellHintUnderlineSx } from '../data-grid/styles';
import { dataGridHeaderLabelSx } from '../data-grid/dataGridHeaderLabelSx';
import { widthForHeaderTitles } from '../data-grid/columnHeaderWidth';
import { PLANNED_PLANT_COUNT_FIELD } from './utils/plantingPlanHierarchyRows';
import { describePlannedPlantCount, formatPlannedPlantQuantity } from './utils/plannedPlantCount';
import { AppTooltip } from '../AppTooltip';
import { formatLocalizedNumberForInput, getActiveFormattingLocale } from '../../utils/numberLocalization';
import { bedDimensionInputFormat } from './utils/bedDimensions';
import { DEFAULT_GRAPHICAL_ROTATION, isGraphicalLengthHorizontal } from '../../pages/graphicalLayoutUtils';

export interface HierarchyColumnWidths {
  name: number;
  area: number;
  dimensions: number;
  notes: number;
}

export const DEFAULT_HIERARCHY_COLUMN_WIDTHS: HierarchyColumnWidths = {
  name: 280,
  area: 120,
  dimensions: 130,
  notes: 220,
};

// Header room beside the title: the dimension headers carry an icon, the
// calculated area header does not.
const DIMENSION_HEADER_ALLOWANCE = 50;
const AREA_HEADER_ALLOWANCE = 30;
const NOTES_MIN_WIDTH = 108;

// A new bed row can start prefilled ("Beet hinzufügen" copies the last bed's
// dimensions and counts its name up). The first focus of each new-row cell
// selects its value so typing replaces it and Enter/Tab keep it; refocusing
// a cell later keeps the caret like any edited value. `params.row` already
// carries the draft, so "first focus" is tracked per row id and field (new
// row ids are unique transient ids).
const focusedNewRowCells = new Set<string>();
const selectPrefilledValueOnFocus = (params: GridRenderEditCellParams<HierarchyRow>) => {
  if (!params.row.isNew) {
    return undefined;
  }
  const cellKey = `${String(params.id)}:${params.field}`;
  return (event: FocusEvent<HTMLElement>): void => {
    if (focusedNewRowCells.has(cellKey)) {
      return;
    }
    focusedNewRowCells.add(cellKey);
    if (event.target instanceof HTMLInputElement && event.target.value !== '') {
      event.target.select();
    }
  };
};

// Keeps the tree indentation while the name is edited, so the input text
// starts where the name stood in view mode instead of at the cell edge.
const renderNameEditInputCell = (
  params: GridRenderEditCellParams<HierarchyRow>,
): ReactElement => (
  <GridEditInputCell
    {...params}
    debounceMs={0}
    onFocus={selectPrefilledValueOnFocus(params)}
    sx={{ pl: `${getHierarchyNameTextOffsetPx(params.row.level ?? 0)}px` }}
  />
);
const renderDecimalEditInputCell = (
  params: GridRenderEditCellParams<HierarchyRow>,
): ReactElement => (
  <GridEditInputCell
    {...params}
    value={typeof params.value === 'number'
      ? formatLocalizedNumberForInput(
          params.value, getActiveFormattingLocale(), params.row.type === 'bed' ? bedDimensionInputFormat : undefined,
        )
      : params.value}
    debounceMs={0}
    onFocus={selectPrefilledValueOnFocus(params)}
    slotProps={{ root: { slotProps: { htmlInput: { inputMode: 'decimal' } } } }}
  />
);

/** Returns true when a dimension edit cell value is non-empty but invalid (non-numeric or negative). */
/** Empty clears the value; a location's optional dimensions must be positive. */
export const isDimensionEditValueInvalid = (value: unknown, requirePositive = false): boolean => {
  if (value === null || value === undefined) return false;
  const str = typeof value === 'string' ? value.trim() : String(value);
  if (str === '') return false;
  const parsed = Number.parseFloat(str.replace(',', '.'));
  return !Number.isFinite(parsed) || parsed < 0 || (requirePositive && parsed === 0);
};

const getDimensionCellClassName = (row: HierarchyRow, type: DimensionCellType): string => {
  if (row.type === 'location') {
    // Optional, so an empty location dimension is not flagged as missing.
    return '';
  }
  const rowState = getDimensionRowState(row);
  if (!rowState) {
    return CALCULATED_COLUMN_CELL_CLASS;
  }
  if (!rowState || !isDimensionCellIncomplete(type, rowState)) {
    return '';
  }
  return `ofp-hierarchy-cell-missing-dimension ${FULL_CELL_TOOLTIP_CELL_CLASS}`;
};

const getNotesCellClassName = (): string => '';

// Read at call time: the columns are rebuilt with a new `t` on a language
// switch, so the cells follow the active UI language.
const formatDimensionCellValue = (value: unknown): string => (
  formatDimensionDisplayValue(value, getActiveFormattingLocale())
);

const renderDimensionCell = (
  params: GridRenderCellParams<HierarchyRow>,
  type: DimensionCellType,
  t: TFunction,
): ReactElement => {
  const rowState = getDimensionRowState(params.row);
  const displayValue = params.formattedValue ?? params.value;
  const hasDisplayValue = displayValue !== null && displayValue !== undefined && String(displayValue).trim() !== '';

  if (!rowState || !isDimensionCellIncomplete(type, rowState)) {
    return <Box component="span">{hasDisplayValue ? String(displayValue) : ''}</Box>;
  }

  return (
    <FullCellTooltip
      title={t('hierarchy:messages.missingDimensionsCellTooltip')}
      cellHasFocus={params.hasFocus}
      {...NON_BLOCKING_TOOLTIP_PROPS}
    >
      <Box
        component="span"
        sx={{
          width: '100%',
          minWidth: 0,
          display: 'inline-flex',
          alignItems: 'center',
          lineHeight: 1.2,
        }}
      >
        <Box
          component="span"
          sx={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: hasDisplayValue ? 'text.primary' : 'text.secondary',
            ...cellHintUnderlineSx,
          }}
          data-testid="cell-hint"
        >
          {hasDisplayValue ? String(displayValue) : '—'}
        </Box>
      </Box>
    </FullCellTooltip>
  );
};

const renderCalculatedValueCell = (
  params: GridRenderCellParams<HierarchyRow>, t: TFunction,
): ReactElement | null => {
  if (params.row.type === 'plantingPlan') return null;
  const status = params.row.geometryStatus;
  if (status === 'retired' || status === 'not_yet_available') {
    // Out of use in the selected season (#1634): the status, not a size.
    return <Box component="span" sx={{ color: 'text.secondary' }}>
      {t(`hierarchy:geometryStatus.${status}`)}</Box>;
  }
  const displayValue = params.formattedValue ?? params.value;
  const hasDisplayValue = displayValue !== null && displayValue !== undefined && String(displayValue).trim() !== '';

  if (status === 'unknown') {
    return <Box component="span" title={hasDisplayValue ? t('hierarchy:geometryStatus.currentReference') : undefined}>
      {hasDisplayValue ? `${String(displayValue)} · ${t('hierarchy:geometryStatus.reference')}`
        : t('hierarchy:geometryStatus.unknown')}
    </Box>;
  }
  return <Box component="span">{hasDisplayValue ? String(displayValue) : '—'}</Box>;
};

export function createHierarchyColumns(
  onToggleExpand: (rowId: string | number) => void,
  onAddBed: (fieldId: number) => void,
  onDeleteBed: (bedId: number) => void,
  onAddField: (locationId?: number) => void,
  onDeleteField: (fieldId: number) => void,
  onDeleteLocationOrCreatePlantingPlan: ((locationId: number) => void) | ((bedId: number) => void),
  onCreatePlantingPlanOrOpenNotes: ((bedId: number) => void) | ((rowId: string | number, field: string) => void),
  onOpenContextMenuOrT: ((
    event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement> | TouchEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    row: HierarchyRow,
  ) => void) | TFunction,
  onOpenNotesOrColumnWidths?: ((rowId: string | number, field: string) => void) | Partial<HierarchyColumnWidths>,
  tOrColumnWidths?: TFunction | Partial<HierarchyColumnWidths>,
  columnWidths?: Partial<HierarchyColumnWidths>,
  options: HierarchyColumnOptions = {},
): GridColDef<HierarchyRow>[] {
  const usesLegacySignature = typeof onOpenNotesOrColumnWidths !== 'function' && typeof tOrColumnWidths !== 'function';
  const onDeleteLocation = usesLegacySignature
    ? (): void => undefined
    : onDeleteLocationOrCreatePlantingPlan as (locationId: number) => void;
  const onCreatePlantingPlan = usesLegacySignature
    ? onDeleteLocationOrCreatePlantingPlan as (bedId: number) => void
    : onCreatePlantingPlanOrOpenNotes as (bedId: number) => void;
  const onOpenContextMenu = usesLegacySignature
    ? (): void => undefined
    : onOpenContextMenuOrT as (
      event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement> | TouchEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
      row: HierarchyRow,
    ) => void;
  const onOpenNotes = usesLegacySignature
    ? onCreatePlantingPlanOrOpenNotes as (rowId: string | number, field: string) => void
    : onOpenNotesOrColumnWidths as (rowId: string | number, field: string) => void;
  const t = (usesLegacySignature ? onOpenContextMenuOrT : tOrColumnWidths) as TFunction;
  const resolvedColumnWidths = (usesLegacySignature ? onOpenNotesOrColumnWidths : columnWidths) as Partial<HierarchyColumnWidths> | undefined;
  const configuredWidths: HierarchyColumnWidths = {
    ...DEFAULT_HIERARCHY_COLUMN_WIDTHS,
    ...resolvedColumnWidths,
  };
  // Longer French and Spanish titles widen these columns; German and English
  // titles fit the configured widths, which therefore stay unchanged.
  const widths: HierarchyColumnWidths = {
    ...configuredWidths,
    dimensions: widthForHeaderTitles([t('columns.length'), t('columns.width')], {
      baseWidth: configuredWidths.dimensions,
      allowance: DIMENSION_HEADER_ALLOWANCE,
      maxWidth: configuredWidths.dimensions + 40,
    }),
    area: widthForHeaderTitles([t('hierarchy:columns.area')], {
      baseWidth: configuredWidths.area,
      allowance: AREA_HEADER_ALLOWANCE,
      maxWidth: configuredWidths.area + 40,
    }),
  };

  const callbacks: NameCellCallbacks = {
    onToggleExpand,
    onAddBed,
    onDeleteBed,
    onAddField,
    onDeleteField,
    onDeleteLocation,
    onCreatePlantingPlan,
    onOpenContextMenu,
    onOpenContextMenuFromButton: options.onOpenContextMenuFromButton,
  };

  // Captured in a local so the type stays narrowed (non-undefined) inside
  // the "name" column's renderHeader closure below — re-reading
  // options.levelToggle there would widen back to the optional field type.
  const { levelToggle } = options;
  const lengthHorizontal = isGraphicalLengthHorizontal(options.graphicalRotation ?? DEFAULT_GRAPHICAL_ROTATION);
  const LengthIcon = lengthHorizontal ? SwapHorizIcon : SwapVertIcon;
  const WidthIcon = lengthHorizontal ? SwapVertIcon : SwapHorizIcon;

  return [
    {
      field: 'name',
      headerName: t('hierarchy:columns.name'),
      width: widths.name,
      // The tree and its row actions live in this column: never hideable.
      hideable: false,
      editable: true,
      renderEditCell: renderNameEditInputCell,
      renderCell: (params) => renderNameCell(params, callbacks, t, options),
      preProcessEditCellProps: (params) => {
        const hasError = !params.props.value || params.props.value.trim() === '';
        return { ...params.props, error: hasError };
      },
      ...(levelToggle ? {
        renderHeader: () => (
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
              minWidth: 0,
              gap: 1.5,
            }}
          >
            <Box component="span" sx={dataGridHeaderLabelSx}>{t('hierarchy:columns.name')}</Box>
            <HierarchyLevelButtons {...levelToggle} />
          </Box>
        ),
      } : {}),
    },
    {
      field: 'length_m',
      headerName: t('columns.length'),
      renderHeader: () => (
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
          <LengthIcon fontSize="small" aria-hidden="true" />
          <Box component="span" sx={dataGridHeaderLabelSx}>{t('columns.length')}</Box>
        </Box>
      ),
      width: widths.dimensions,
      type: 'string',
      editable: true,
      renderEditCell: renderDecimalEditInputCell,
      valueGetter: (_value, row: HierarchyRow) => row.length_m,
      valueFormatter: formatDimensionCellValue,
      cellClassName: (params) => getDimensionCellClassName(params.row, 'length'),
      renderCell: (params) => renderDimensionCell(params, 'length', t),
      preProcessEditCellProps: (params) => ({
        ...params.props,
        error: isDimensionEditValueInvalid(params.props.value, params.row.type === 'location'),
      }),
    },
    {
      field: 'width_m',
      headerName: t('columns.width'),
      renderHeader: () => (
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
          <WidthIcon fontSize="small" aria-hidden="true" />
          <Box component="span" sx={dataGridHeaderLabelSx}>{t('columns.width')}</Box>
        </Box>
      ),
      width: widths.dimensions,
      type: 'string',
      editable: true,
      renderEditCell: renderDecimalEditInputCell,
      valueGetter: (_value, row: HierarchyRow) => row.width_m,
      valueFormatter: formatDimensionCellValue,
      cellClassName: (params) => getDimensionCellClassName(params.row, 'width'),
      renderCell: (params) => renderDimensionCell(params, 'width', t),
      preProcessEditCellProps: (params) => ({
        ...params.props,
        error: isDimensionEditValueInvalid(params.props.value, params.row.type === 'location'),
      }),
    },
    {
      field: 'area_sqm',
      headerName: t('hierarchy:columns.area'),
      width: widths.area,
      type: 'string',
      ...getCalculatedColumnProps<HierarchyRow>({
        headerName: t('hierarchy:columns.area'),
        tooltip: t('hierarchy:tooltips.calculatedArea'),
      }),
      valueGetter: (_value, row: HierarchyRow) => calculateAreaValue(row),
      valueFormatter: formatDimensionCellValue,
      renderCell: (params: GridRenderCellParams<HierarchyRow>) => renderCalculatedValueCell(params, t),
    },
    {
      field: PLANNED_PLANT_COUNT_FIELD,
      headerName: t('hierarchy:columns.plants'),
      type: 'number',
      width: widthForHeaderTitles([t('hierarchy:columns.plants')], { baseWidth: 128, allowance: 30, maxWidth: 240 }),
      sortable: false,
      ...getCalculatedColumnProps<HierarchyRow>({
        headerName: t('hierarchy:columns.plants'),
        tooltip: t('hierarchy:plantCounts.help'),
      }),
      renderCell: ({ row, hasFocus }) => {
        const count = row.plannedPlantCount;
        if (!count) return null;
        const locale = getActiveFormattingLocale();
        const value = formatPlannedPlantQuantity(count, locale);
        if (!count.hasUnknown) return value;
        return <AppTooltip title={describePlannedPlantCount(count, t, locale)} cellHasFocus={hasFocus} describeChild>
          <Box component="span">{value ? `${value} + …` : '—'}</Box>
        </AppTooltip>;
      },
    },
    {
      field: 'notes',
      headerName: t('common:fields.notes'),
      width: widths.notes,
      minWidth: resolvedColumnWidths?.notes ?? NOTES_MIN_WIDTH,
      flex: 1,
      editable: false,
      cellClassName: () => getNotesCellClassName(),
      renderCell: (params) => {
        if (params.row.type === 'plantingPlan') return null;
        const value = (params.value as string) || '';
        const hasValue = value.trim().length > 0;
        const excerpt = hasValue ? getPlainExcerpt(value, 120) : '';

        return (
          <Box
            sx={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center' }}
            onClick={() => onOpenNotes(params.id, 'notes')}
          >
            <NotesCell
              hasValue={hasValue}
              excerpt={excerpt}
              rawValue={value}
              onOpen={() => onOpenNotes(params.id, 'notes')}
            />
          </Box>
        );
      },
    },
  ];
}
