import type { ReactElement } from 'react';
import type { GridColDef, GridRenderCellParams } from '@mui/x-data-grid';
import { Box } from '@mui/material';
import type { TFunction } from 'i18next';
import type { HierarchyRow } from './utils/types';
import {
  CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
  CULTIVATION_ENVIRONMENT_OPTIONS,
  INLINE_SITE_CONDITION_FIELDS,
  SITE_CONDITION_OPTIONS,
  type InlineSiteConditionField,
} from './utils/siteConditions';
import {
  getInheritedSourceLabel,
  getSiteConditionFieldHelp,
  getSiteConditionFieldLabel,
  getSiteConditionValueLabel,
} from './siteConditionLabels';
import { INHERIT_VALUE, SiteConditionEditCell, type SiteConditionOption } from './SiteConditionEditCell';
import { FullCellTooltip, FULL_CELL_TOOLTIP_CELL_CLASS } from '../data-grid/FullCellTooltip';
import { widthForHeaderTitles } from '../data-grid/columnHeaderWidth';
import { NON_BLOCKING_TOOLTIP_PROPS } from './hierarchyColumnShared';

function buildEditOptions(
  t: TFunction,
  row: HierarchyRow,
  field: InlineSiteConditionField,
): SiteConditionOption[] {
  // A location has no parent, so clearing its value means "not specified".
  const inheritLabel = row.type === 'location'
    ? t('hierarchy:siteConditions.notSpecified')
    : t('hierarchy:siteConditions.inheritOption', {
      value: getSiteConditionValueLabel(t, field, row.inheritedSiteConditions?.[field]?.value),
    });
  return [
    { value: INHERIT_VALUE, label: inheritLabel },
    ...SITE_CONDITION_OPTIONS[field].map((value) => ({
      value,
      label: getSiteConditionValueLabel(t, field, value),
    })),
  ];
}

function buildCultivationEnvironmentEditOptions(t: TFunction): SiteConditionOption[] {
  return [
    { value: INHERIT_VALUE, label: t('hierarchy:siteConditions.notSpecified') },
    ...CULTIVATION_ENVIRONMENT_OPTIONS.map((value) => ({
      value,
      label: getSiteConditionValueLabel(t, CULTIVATION_ENVIRONMENT_COLUMN_FIELD, value),
    })),
  ];
}

function renderSiteConditionCell(
  params: GridRenderCellParams<HierarchyRow>,
  field: InlineSiteConditionField,
  t: TFunction,
): ReactElement | null {
  if (params.row.type === 'plantingPlan') return null;
  const effective = params.row.effectiveSiteConditions?.[field];
  const inheritedFrom = getInheritedSourceLabel(t, effective, params.row.type);
  const label = effective?.value ? getSiteConditionValueLabel(t, field, effective.value) : '—';
  const content = (
    <Box
      component="span"
      data-testid={`site-condition-${field}`}
      data-inherited={inheritedFrom ? 'true' : undefined}
      sx={{
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: inheritedFrom || !effective?.value ? 'text.secondary' : 'text.primary',
      }}
    >
      {label}
    </Box>
  );
  if (!inheritedFrom) {
    return content;
  }
  return (
    <FullCellTooltip
      title={inheritedFrom}
      cellHasFocus={params.hasFocus}
      {...NON_BLOCKING_TOOLTIP_PROPS}
    >
      {content}
    </FullCellTooltip>
  );
}

function renderCultivationEnvironmentCell(
  params: GridRenderCellParams<HierarchyRow>,
  t: TFunction,
): ReactElement | null {
  if (params.row.type === 'plantingPlan') return null;
  if (params.row.type === 'location') {
    return (
      <Box
        component="span"
        data-testid={`site-condition-${CULTIVATION_ENVIRONMENT_COLUMN_FIELD}`}
        sx={{
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          color: 'text.secondary',
        }}
      >
        —
      </Box>
    );
  }
  const effective = params.row.effectiveCultivationEnvironment;
  const value = params.row.type === 'field'
    ? (params.row.cultivation_environment ?? effective?.value ?? null)
    : (effective?.value ?? null);
  const inheritedFrom = params.row.type === 'bed'
    ? getInheritedSourceLabel(t, effective, 'bed')
    : null;
  const label = value ? getSiteConditionValueLabel(t, CULTIVATION_ENVIRONMENT_COLUMN_FIELD, value) : '—';
  const content = (
    <Box
      component="span"
      data-testid={`site-condition-${CULTIVATION_ENVIRONMENT_COLUMN_FIELD}`}
      data-inherited={inheritedFrom ? 'true' : undefined}
      sx={{
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: inheritedFrom || !value ? 'text.secondary' : 'text.primary',
      }}
    >
      {label}
    </Box>
  );
  if (!inheritedFrom) {
    return content;
  }
  return (
    <FullCellTooltip
      title={inheritedFrom}
      cellHasFocus={params.hasFocus}
      {...NON_BLOCKING_TOOLTIP_PROPS}
    >
      {content}
    </FullCellTooltip>
  );
}

/** Optional parcel cultivation-environment column, hidden until enabled in Columns (#2504). */
export function createCultivationEnvironmentColumn(t: TFunction): GridColDef<HierarchyRow> {
  const headerName = getSiteConditionFieldLabel(t, CULTIVATION_ENVIRONMENT_COLUMN_FIELD);
  const valueLabels = CULTIVATION_ENVIRONMENT_OPTIONS.map((value) =>
    getSiteConditionValueLabel(t, CULTIVATION_ENVIRONMENT_COLUMN_FIELD, value));
  return {
    field: CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
    headerName,
    width: widthForHeaderTitles([headerName, ...valueLabels], {
      baseWidth: 120,
      allowance: 20,
      maxWidth: 240,
    }),
    editable: true,
    sortable: false,
    valueGetter: (_value, row: HierarchyRow) => (
      row.type === 'field' ? (row.cultivation_environment ?? INHERIT_VALUE) : INHERIT_VALUE
    ),
    valueFormatter: (_value, row: HierarchyRow) => {
      if (row.type === 'plantingPlan') return '';
      if (row.type === 'location') return '—';
      const value = row.type === 'field'
        ? (row.cultivation_environment ?? row.effectiveCultivationEnvironment?.value ?? null)
        : (row.effectiveCultivationEnvironment?.value ?? null);
      return value ? getSiteConditionValueLabel(t, CULTIVATION_ENVIRONMENT_COLUMN_FIELD, value) : '—';
    },
    cellClassName: (params) => (
      params.row.type === 'bed' && params.row.effectiveCultivationEnvironment?.value
        ? FULL_CELL_TOOLTIP_CELL_CLASS
        : ''
    ),
    renderCell: (params) => renderCultivationEnvironmentCell(params, t),
    renderEditCell: (params) => (
      <SiteConditionEditCell {...params} options={buildCultivationEnvironmentEditOptions(t)} />
    ),
  };
}

/** The optional site-condition columns, hidden until enabled in the Columns panel. */
export function createSiteConditionColumns(t: TFunction): GridColDef<HierarchyRow>[] {
  return [
    createCultivationEnvironmentColumn(t),
    ...INLINE_SITE_CONDITION_FIELDS.map((field): GridColDef<HierarchyRow> => {
      const headerName = getSiteConditionFieldLabel(t, field);
      const valueLabels = SITE_CONDITION_OPTIONS[field].map(value => getSiteConditionValueLabel(t, field, value));
      return {
        field,
        headerName,
        description: getSiteConditionFieldHelp(t, field),
        width: widthForHeaderTitles([headerName, ...valueLabels], {
          baseWidth: 104,
          allowance: 20,
          maxWidth: 240,
        }),
        editable: true,
        sortable: false,
        valueGetter: (_value, row: HierarchyRow) => row[field] ?? INHERIT_VALUE,
        valueFormatter: (_value, row: HierarchyRow) => {
          if (row.type === 'plantingPlan') return '';
          const value = row.effectiveSiteConditions?.[field]?.value;
          return value ? getSiteConditionValueLabel(t, field, value) : '—';
        },
        // The inherited-source tooltip covers the whole cell (FullCellTooltip).
        cellClassName: () => FULL_CELL_TOOLTIP_CELL_CLASS,
        renderCell: (params) => renderSiteConditionCell(params, field, t),
        renderEditCell: (params) => (
          <SiteConditionEditCell {...params} options={buildEditOptions(t, params.row, field)} />
        ),
      };
    }),
  ];
}
