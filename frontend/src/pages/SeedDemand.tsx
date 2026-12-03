import { TableExportAction } from '../export/TableExportAction';
import { loadRetryAlertSx } from '../components/loadRetryStyles';
import LoadRetryButton from '../components/LoadRetryButton';
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router';
import {
  Alert,
  Box,
  CircularProgress,
  FormControl,
  Link,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import EditIcon from '@mui/icons-material/Edit';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined';
import WarningAmberOutlinedIcon from '@mui/icons-material/WarningAmberOutlined';
import { bedAPI, cropAPI, fieldAPI, locationAPI, plantingPlanAPI, seedDemandAPI } from '../api/api';
import type { SeedDemand } from '../api/types';
import { useTranslation } from '../i18n';
import { ContextMenuActionItem } from '../components/contextMenu/ContextMenuActionItem';
import { ContextMenuIndicator } from '../components/contextMenu/ContextMenuIndicator';
import { contextMenuActionsCellSx, contextMenuActionsCellTextSx, contextMenuActionsOverlaySx } from '../components/contextMenu/contextMenuIndicatorStyles';
import { CustomContextMenu } from '../components/contextMenu/CustomContextMenu';
import { useRowContextMenuState } from '../components/contextMenu/useRowContextMenuState';
import { ROW_LONG_PRESS_MS, useLongPressTimer } from '../components/contextMenu/useLongPressTimer';
import { useCommandContextTag } from '../commands/useCommandContext';
import PageContainer from '../components/layout/PageContainer';
import PageSurface from '../components/layout/PageSurface';
import TableSurface from '../components/layout/TableSurface';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import EmptyStateCard from '../components/project/EmptyStateCard';
import { ContextMenuHint, FullCellTooltip, TableCopyMenuItems, useContextMenuHint } from '../components/data-grid';
import { getFirstMissingProjectSetupStep, getTranslatedProjectSetupActions } from './requirementFlow';
import { closestContextMenuElement, shouldOpenCustomContextMenu, suppressNativeContextMenu } from '../utils/contextMenu';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import {
  getPackageBlockerTooltip,
  getPackageCellState,
  getRequiredAmountDiagnostic,
  hasPackageCellTooltip,
  seedDemandInputPath,
} from './seedDemandDiagnostics';
import {
  formatPackageSelection,
  formatRequiredSeedAmount,
  formatUnit,
} from './seedDemandFormat';
import { formatCropDisplayName } from '../crops/cropDisplay';

// Stable identity so the memos downstream do not see a new array on every
// render while no project is selected.
const EMPTY_SEED_DEMAND_ROWS: SeedDemand[] = [];

/**
 * What the project has set up, which is what decides whether a seed demand can
 * be calculated at all and, if not, which setup step to point the user at.
 * One value rather than six, because all six describe the same load.
 */
interface ProjectSetupCounts {
  crops: number;
  plans: number;
  locations: number;
  fields: number;
  beds: number;
  cropsWithSeedData: boolean;
}

const NO_PROJECT_SETUP: ProjectSetupCounts = {
  crops: 0,
  plans: 0,
  locations: 0,
  fields: 0,
  beds: 0,
  cropsWithSeedData: false,
};

export default function SeedDemandPage() {
  useCommandContextTag('seedDemand');
  const { t } = useTranslation(['crops', 'common', 'plantingPlans']);
  const navigate = useNavigate();
  const { activeProjectId, shouldShowProjectRequiredState, missingProjectReason } = useProjectRequirement();
  const [loadedRows, setRows] = useState<SeedDemand[]>([]);
  const [isFetching, setIsLoading] = useState(true);
  const [fetchError, setError] = useState<string | null>(null);
  const [setupCounts, setSetupCounts] = useState<ProjectSetupCounts>(NO_PROJECT_SETUP);
  // Without a project nothing is fetched, so the page reports an empty,
  // settled state. Derived during render rather than pushed into state from
  // the load effect below, which is what react-hooks/set-state-in-effect
  // flags — and deriving avoids the extra render pass it caused.
  const rows = shouldShowProjectRequiredState ? EMPTY_SEED_DEMAND_ROWS : loadedRows;
  const isLoading = shouldShowProjectRequiredState ? false : isFetching;
  const error = shouldShowProjectRequiredState ? null : fetchError;
  const fieldCount = shouldShowProjectRequiredState ? 0 : setupCounts.fields;

  const hasPlans = setupCounts.plans > 0;
  const hasSeedData = setupCounts.cropsWithSeedData;
  const canCalculateSeedDemand = setupCounts.locations > 0 && fieldCount > 0
    && setupCounts.beds > 0 && setupCounts.crops > 0 && hasPlans && (hasSeedData || rows.length > 0);
  const {
    showContextMenuHint,
    closeContextMenuHint,
    markContextMenuHintUsed,
    showTouchContextMenuHint,
    closeTouchContextMenuHint,
    markTouchContextMenuHintUsed,
  } = useContextMenuHint({
    enabled: !shouldShowProjectRequiredState && canCalculateSeedDemand,
    isLoading,
    hasRows: rows.length > 0,
  });
  const rowLongPressTimer = useLongPressTimer(ROW_LONG_PRESS_MS);
  const firstMissingSetupStep = getFirstMissingProjectSetupStep({
    hasFields: fieldCount > 0,
    hasBeds: setupCounts.beds > 0,
    hasCrops: setupCounts.crops > 0,
    hasPlans,
  });
  const missingRequirement = useMemo(() => {
    if (firstMissingSetupStep === 'fields') {
      return {
        title: t('seedDemand.progressive.fields.title'),
        description: t('seedDemand.progressive.fields.description'),
        actions: getTranslatedProjectSetupActions(firstMissingSetupStep, t),
      };
    }
    if (firstMissingSetupStep === 'beds') {
      return {
        title: t('seedDemand.progressive.beds.title'),
        description: t('seedDemand.progressive.beds.description'),
        actions: getTranslatedProjectSetupActions(firstMissingSetupStep, t),
      };
    }
    if (firstMissingSetupStep === 'crops') {
      return {
        title: t('seedDemand.progressive.crops.title'),
        description: t('seedDemand.progressive.crops.description'),
        actions: getTranslatedProjectSetupActions(firstMissingSetupStep, t),
      };
    }
    if (firstMissingSetupStep === 'plans') {
      return {
        title: t('seedDemand.progressive.plans.title'),
        description: t('seedDemand.progressive.plans.description'),
        actions: getTranslatedProjectSetupActions(firstMissingSetupStep, t),
      };
    }
    if (!hasSeedData) {
      return {
        title: t('seedDemand.progressive.seedData.title'),
        description: (
          <>
            <Typography variant="body2">{t('seedDemand.progressive.seedData.description')}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
              {t('seedDemand.progressive.seedData.hint')}
            </Typography>
          </>
        ),
        actions: [{ label: t('seedDemand.progressive.seedData.action'), to: '/app/crops' }],
      };
    }
    return null;
  }, [firstMissingSetupStep, hasSeedData, t]);

  const loadRows = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await seedDemandAPI.list();
      setRows(response.data.results ?? []);
      const [cropsResponse, plansResponse, locationsResponse, fieldsResponse, bedsResponse] = await Promise.all([
        cropAPI.listAll(),
        plantingPlanAPI.list(),
        locationAPI.list(),
        fieldAPI.list(),
        bedAPI.list(),
      ]);
      const crops = cropsResponse.results;
      setSetupCounts({
        crops: crops.length,
        plans: plansResponse.data.results.filter(plan => !plan.carried_over).length,
        locations: locationsResponse.data.results.length,
        fields: fieldsResponse.data.results.length,
        beds: bedsResponse.data.results.length,
        cropsWithSeedData: crops.some((crop) => (
          crop.seed_rate_value !== null
          || crop.seed_rate_direct_value !== null
          || crop.seed_rate_pre_cultivation_value !== null
        )),
      });
    } catch {
      setError(t('seedDemand.loadError'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSupplierChange = async (cropId: number, supplierId: number | null) => {
    setIsLoading(true);
    setError(null);
    try {
      await seedDemandAPI.saveSupplierSelection(cropId, supplierId);
      await loadRows();
    } catch {
      setError(t('seedDemand.saveError'));
      setIsLoading(false);
    }
  };

  const getCropLabel = useCallback((row: SeedDemand): string => (
    formatCropDisplayName(row)
  ), []);

  const getSupplierLabel = useCallback((row: SeedDemand): string => {
    const supplierOptions = row.supplier_options ?? [];
    if (supplierOptions.length === 0) {
      return t('seedDemand.noSupplierAvailable');
    }
    const selectedSupplier = supplierOptions.find((option) => option.supplier_id === row.selected_supplier_id);
    if (selectedSupplier) {
      return selectedSupplier.supplier_name;
    }
    if (supplierOptions.length > 1) {
      return t('seedDemand.selectSupplier');
    }
    return supplierOptions[0]?.supplier_name ?? row.supplier ?? '';
  }, [t]);

  const getRequiredAmountLabel = useCallback((row: SeedDemand): string => {
    const diagnostic = getRequiredAmountDiagnostic(row, t);
    if (diagnostic) {
      return diagnostic.displayText;
    }
    if (row.required_amount_value === null) {
      return t('seedDemand.requiredAmountUnavailable', {
        reason: t('seedDemand.calculationBlockers.missingData'),
      });
    }
    return `${formatRequiredSeedAmount(row.required_amount_value)} ${formatUnit(row.required_amount_unit ?? 'g', t)}`;
  }, [t]);

  const renderRequiredAmountCell = useCallback((row: SeedDemand) => {
    const diagnostic = getRequiredAmountDiagnostic(row, t);
    if (!diagnostic) {
      return <Typography variant="body2">{getRequiredAmountLabel(row)}</Typography>;
    }

    return (
      <Box sx={{ display: 'grid', gap: 0.5, overflowWrap: 'anywhere' }}>
        {diagnostic.reasons.map(({ label, inputs }, index) => (
          <Typography key={index} variant="body2" component="div" color="text.secondary">
            {inputs.length === 1 ? <Link component={RouterLink} to={seedDemandInputPath(inputs[0])}>
              {label}
            </Link> : label}
            {inputs.length > 1 && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {inputs.map(input => (
                <Link key={seedDemandInputPath(input)} component={RouterLink} to={seedDemandInputPath(input)}>
                  {'plan_id' in input ? t('fields:graphical.cropLayout.planNumber', { id: input.plan_id })
                    : [t('seedDemand.inputCrop', { id: input.crop_id }),
                      input.field === 'row_spacing_m' && t('detail.fields.rowSpacing'),
                      input.field === 'distance_within_row_m' && t('detail.fields.distanceWithinRow'),
                    ].filter(Boolean).join(' · ')}
                </Link>
              ))}
            </Box>}
          </Typography>
        ))}
      </Box>
    );
  }, [getRequiredAmountLabel, t]);

  const getPackageLabel = useCallback((row: SeedDemand): string => {
    switch (getPackageCellState(row)) {
      case 'computed':
        return formatPackageSelection(row, t);
      case 'chooseSupplier':
      case 'unavailableRequirement':
        return '—';
      case 'notConfigured':
        return t('seedDemand.noPackagesAvailable');
      case 'calculationError':
      default:
        return t('seedDemand.noPackageCalculationPossible');
    }
  }, [t]);

  const renderPackageCell = useCallback((row: SeedDemand) => {
    const options = row.supplier_options ?? [];
    const selected = options.length === 1 ? options[0] : options.find(option => option.supplier_id === row.selected_supplier_id);
    const offerId = selected?.offer_id;
    const state = offerId && row.seed_packages?.length === 0 ? 'notConfigured' : getPackageCellState(row);
    const tooltip = getPackageBlockerTooltip(row, t);

    switch (state) {
      case 'computed':
        return <Typography variant="body2">{formatPackageSelection(row, t)}</Typography>;
      case 'chooseSupplier':
        return (
          <FullCellTooltip title={tooltip} describeChild focusable triggerSx={{ px: 2 }}>
            <Typography variant="body2" color="text.secondary">—</Typography>
          </FullCellTooltip>
        );
      case 'unavailableRequirement':
        return (
          <FullCellTooltip title={tooltip} describeChild focusable triggerSx={{ px: 2 }}>
            <Typography variant="body2" color="text.secondary">—</Typography>
          </FullCellTooltip>
        );
      case 'notConfigured':
        if (!offerId) return <Typography variant="body2">{t('seedDemand.noPackagesAvailable')}</Typography>;
        return (
          <FullCellTooltip title={tooltip} describeChild triggerSx={{ px: 2 }}>
            <Link
              component={RouterLink}
              to={`/app/crops?cropId=${row.crop_id}&offer=${offerId}`}
              underline="hover"
              variant="body2"
              color="textSecondary"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
            >
              <Inventory2OutlinedIcon fontSize="inherit" />
              {t('seedDemand.noPackagesAvailable')}
            </Link>
          </FullCellTooltip>
        );
      case 'calculationError':
      default:
        return (
          <FullCellTooltip title={tooltip} describeChild focusable triggerSx={{ px: 2 }}>
            <Typography
              variant="body2"
              color="warning.main"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
            >
              <WarningAmberOutlinedIcon fontSize="inherit" />
              {t('seedDemand.noPackageCalculationPossible')}
            </Typography>
          </FullCellTooltip>
        );
    }
  }, [t]);

  const getRowClipboardValues = useCallback((row: SeedDemand): string[] => [
    getCropLabel(row),
    getSupplierLabel(row),
    getRequiredAmountLabel(row),
    getPackageLabel(row),
  ], [getCropLabel, getPackageLabel, getRequiredAmountLabel, getSupplierLabel]);

  const getTableClipboardRows = useCallback((records = rows): string[][] => [
    [
      t('seedDemand.columns.crop'),
      t('seedDemand.columns.supplier'),
      t('seedDemand.columns.requiredAmount'),
      t('seedDemand.columns.packages'),
    ],
    ...records.map(getRowClipboardValues),
  ], [getRowClipboardValues, rows, t]);

  const isSeedDemandContextMenuTarget = useCallback((target: EventTarget | null): boolean => (
    shouldOpenCustomContextMenu(target) &&
    closestContextMenuElement(target, 'tr[data-seed-demand-crop-id]') !== null
  ), []);
  const {
    state: contextMenuState,
    listRef: contextMenuListRef,
    open: openContextMenuState,
    close: closeContextMenu,
  } = useRowContextMenuState<SeedDemand>({ isContextMenuTarget: isSeedDemandContextMenuTarget });

  const openContextMenu = useCallback((
    event: MouseEvent<HTMLTableRowElement>,
    row: SeedDemand,
  ): void => {
    if (!isSeedDemandContextMenuTarget(event.target)) {
      return;
    }
    suppressNativeContextMenu(event);
    markContextMenuHintUsed();
    openContextMenuState(row, event.clientX + 2, event.clientY - 6, event.currentTarget);
  }, [isSeedDemandContextMenuTarget, markContextMenuHintUsed, openContextMenuState]);

  const handleRowTouchStart = useCallback((
    event: TouchEvent<HTMLTableRowElement>,
    row: SeedDemand,
  ): void => {
    if (event.touches.length !== 1 || !isSeedDemandContextMenuTarget(event.target)) {
      return;
    }
    const touch = event.touches[0];
    const originElement = event.currentTarget;
    rowLongPressTimer.start(() => {
      markTouchContextMenuHintUsed();
      openContextMenuState(row, touch.clientX + 2, touch.clientY - 6, originElement);
    });
  }, [isSeedDemandContextMenuTarget, markTouchContextMenuHintUsed, openContextMenuState, rowLongPressTimer]);

  const handleRowTouchMove = useCallback((): void => {
    rowLongPressTimer.clear();
  }, [rowLongPressTimer]);

  // Suppresses the trailing click after a long press fired, so it doesn't
  // also run whatever tap behavior the row's interactive contents have
  // (crop link, supplier select) right on top of the context menu the
  // long press just opened.
  const handleRowTouchEnd = useCallback((event: TouchEvent<HTMLTableRowElement>): void => {
    rowLongPressTimer.endTouch(event);
  }, [rowLongPressTimer]);

  const openKeyboardContextMenu = useCallback((
    event: KeyboardEvent<HTMLTableRowElement>,
    row: SeedDemand,
  ): void => {
    const shouldOpenContextMenu = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
    if (!shouldOpenContextMenu) {
      return;
    }

    suppressNativeContextMenu(event);
    markContextMenuHintUsed();
    const rowRect = event.currentTarget.getBoundingClientRect();
    openContextMenuState(
      row,
      rowRect.left + Math.min(240, rowRect.width),
      rowRect.top + 12,
      event.currentTarget,
    );
  }, [markContextMenuHintUsed, openContextMenuState]);

  const openInlineActionMenu = useCallback((event: MouseEvent<HTMLButtonElement>, row: SeedDemand): void => {
    event.preventDefault();
    event.stopPropagation();
    markContextMenuHintUsed();
    const rect = event.currentTarget.getBoundingClientRect();
    openContextMenuState(row, rect.right - 8, rect.top + 12, event.currentTarget);
  }, [markContextMenuHintUsed, openContextMenuState]);

  const openCrop = useCallback((row: SeedDemand): void => {
    navigate(`/app/crops?cropId=${row.crop_id}`);
  }, [navigate]);

  const editCrop = useCallback((row: SeedDemand): void => {
    navigate(`/app/crops?cropId=${row.crop_id}&action=edit`);
  }, [navigate]);

  const handleContextMenuOpenCrop = useCallback((): void => {
    if (!contextMenuState) {
      return;
    }
    const { key: row } = contextMenuState;
    closeContextMenu();
    openCrop(row);
  }, [closeContextMenu, contextMenuState, openCrop]);

  const handleContextMenuEditCrop = useCallback((): void => {
    if (!contextMenuState) {
      return;
    }
    const { key: row } = contextMenuState;
    closeContextMenu();
    editCrop(row);
  }, [closeContextMenu, contextMenuState, editCrop]);

  useEffect(() => {
    if (shouldShowProjectRequiredState) {
      return;
    }
    void loadRows();
  }, [shouldShowProjectRequiredState]);

  if (shouldShowProjectRequiredState && missingProjectReason) {
    return (
      <PageContainer variant="standardCenteredPage">
        <PageSurface variant="contentFit">
          <ProjectRequiredState reason={missingProjectReason} />
        </PageSurface>
      </PageContainer>
    );
  }

  return (
    <PageContainer variant="standardCenteredPage">
      <PageSurface variant="contentFit">

        {!isLoading && !error && <Box sx={{ width: '100%', textAlign: 'right' }}>
          <TableExportAction projectId={activeProjectId} title={t('seedDemand.title')}
            load={async ({ list }) => getTableClipboardRows(await list<SeedDemand>('/seed-demand/'))} />
        </Box>}
        {isLoading && <CircularProgress />}
        {error && <Alert severity="error" sx={loadRetryAlertSx} action={<LoadRetryButton disabled={isLoading} onClick={() => { void loadRows(); }} />}>{error}</Alert>}

        {!isLoading && !error && !canCalculateSeedDemand && (
          <EmptyStateCard
            title={missingRequirement?.title ?? t('seedDemand.emptyStates.requirementsTitle')}
            description={missingRequirement?.description ?? t('seedDemand.emptyStates.requirementsDescription')}
            actions={missingRequirement?.actions ?? []}
          />
        )}

        {!isLoading && !error && canCalculateSeedDemand && showContextMenuHint ? (
          <ContextMenuHint
            variant="desktop"
            message={t('common:messages.contextMenuTableHint')}
            onClose={closeContextMenuHint}
            sx={{ mb: 1.25 }}
          />
        ) : null}

        {!isLoading && !error && canCalculateSeedDemand && showTouchContextMenuHint ? (
          <ContextMenuHint
            variant="touch"
            message={t('common:messages.contextMenuTableHintTouch')}
            onClose={closeTouchContextMenuHint}
            sx={{ mb: 1.25 }}
          />
        ) : null}

        {!isLoading && !error && canCalculateSeedDemand && (
          <TableSurface sizingMode="contentFit">
          <TableContainer>
            <Table
              sx={{
                '& .MuiTableCell-root': { py: 1 },
                '@media (max-width: 599px)': {
                  display: 'block',
                  '& thead': { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' },
                  '& tbody': { display: 'block' },
                  '& tbody tr': { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', borderBottom: 1, borderColor: 'divider' },
                  '& tbody td': { display: 'block', minWidth: 0, border: 0, px: 1, overflowWrap: 'anywhere', textAlign: 'start' },
                  '& .ofp-full-cell-tooltip-trigger': { position: 'static', px: 0 },
                  '& .MuiSelect-select': { whiteSpace: 'normal', textOverflow: 'clip' },
                  '& tbody td::before': { content: 'attr(data-label)', display: 'block', typography: 'caption', color: 'text.secondary' },
                },
              }}
            >
            <TableHead>
              <TableRow>
                <TableCell>{t('seedDemand.columns.crop')}</TableCell>
                <TableCell>{t('seedDemand.columns.supplier')}</TableCell>
                <TableCell align="right">
                  {t('seedDemand.columns.requiredAmount')}
                </TableCell>
                <TableCell>{t('seedDemand.columns.packages')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => {
                const supplierOptions = row.supplier_options ?? [];
                const supplierCount = supplierOptions.length;
                const supplierOptionValues = new Set(supplierOptions.map((option) => String(option.supplier_id)));
                const selectedSupplierValue = row.selected_supplier_id !== null && row.selected_supplier_id !== undefined
                  ? String(row.selected_supplier_id)
                  : '';
                const selectValue = supplierOptionValues.has(selectedSupplierValue) ? selectedSupplierValue : '';
                const singleSupplierOption = supplierCount === 1 ? supplierOptions[0] : null;

                return (
                  <TableRow
                    key={row.crop_id}
                    data-seed-demand-crop-id={row.crop_id}
                    hover
                    tabIndex={0}
                    onContextMenu={(event) => openContextMenu(event, row)}
                    onKeyDown={(event) => openKeyboardContextMenu(event, row)}
                    onTouchStart={(event) => handleRowTouchStart(event, row)}
                    onTouchMove={handleRowTouchMove}
                    onTouchEnd={handleRowTouchEnd}
                    onTouchCancel={handleRowTouchMove}
                    sx={{
                      WebkitTouchCallout: 'none',
                    }}
                  >
                    <TableCell data-label={t('seedDemand.columns.crop')}>
                      <Box
                        sx={contextMenuActionsCellSx}
                      >
                        <Box
                          sx={contextMenuActionsCellTextSx}
                        >
                          <Link component={RouterLink} to={`/app/crops?cropId=${row.crop_id}`} underline="hover">
                            {getCropLabel(row)}
                          </Link>
                        </Box>
                        <Box
                          className="seed-demand-row-actions"
                          sx={contextMenuActionsOverlaySx('tr:hover &', 'tr:focus-within &')}
                        >
                          <ContextMenuIndicator
                            label={t('common:actions.actions')}
                            onClick={(event) => openInlineActionMenu(event, row)}
                          />
                        </Box>
                      </Box>
                    </TableCell>
                    <TableCell data-label={t('seedDemand.columns.supplier')}>
                      {supplierCount > 1 ? (
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                          <FormControl size="small" sx={{ minWidth: 0, maxWidth: '100%' }}>
                            <Select
                              fullWidth
                              inputProps={{ 'aria-label': t('seedDemand.columns.supplier') }}
                              value={selectValue}
                              sx={{
                                '& .MuiSelect-select': { py: 0.75 },
                              }}
                              onChange={(event) => {
                                const selectedValue = String(event.target.value ?? '');
                                void handleSupplierChange(
                                  row.crop_id,
                                  selectedValue ? Number(selectedValue) : null,
                                );
                              }}
                              displayEmpty
                            >
                              {selectValue === '' ? <MenuItem value="">{t('seedDemand.selectSupplier')}</MenuItem> : null}
                              {supplierOptions.map((option) => (
                                <MenuItem key={option.supplier_id} value={String(option.supplier_id)}>
                                  {option.supplier_name}
                                </MenuItem>
                              ))}
                            </Select>
                          </FormControl>
                        </Box>
                      ) : supplierCount === 1 && singleSupplierOption ? (
                        // Only one supplier is assigned, so there is nothing to
                        // choose: show it as text rather than a disabled select.
                        <Typography variant="body2" data-testid={`seed-demand-supplier-${row.crop_id}`}>
                          {singleSupplierOption.supplier_name}
                        </Typography>
                      ) : (
                        <Link component={RouterLink} to={`/app/crops?cropId=${row.crop_id}&offer=new`}
                          underline="hover" variant="body2">
                          <span aria-hidden="true">+ </span>{t('seedDemand.assignSupplierAction')}
                        </Link>
                      )}
                    </TableCell>
                    <TableCell data-label={t('seedDemand.columns.requiredAmount')} align="right">
                      {renderRequiredAmountCell(row)}
                    </TableCell>
                    <TableCell data-label={t('seedDemand.columns.packages')} sx={hasPackageCellTooltip(row) ? { position: 'relative' } : undefined}>
                      {renderPackageCell(row)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            </Table>
            {rows.length === 0 ? (
              <Box sx={{ p: 2 }}>
                <EmptyStateCard
                  title={t('seedDemand.emptyStates.noResultsTitle')}
                  description={t('seedDemand.emptyStates.noResultsDescription')}
                />
              </Box>
            ) : null}
          </TableContainer>
          </TableSurface>
        )}
      </PageSurface>

      <CustomContextMenu
        open={contextMenuState !== null}
        onClose={closeContextMenu}
        keyboardNavigation
        listRef={contextMenuListRef}
        mouseX={contextMenuState?.mouseX}
        mouseY={contextMenuState?.mouseY}
      >
        <ContextMenuActionItem
          label={t('seedDemand.contextMenu.openCrop')}
          icon={<OpenInNewIcon fontSize="small" />}
          onClick={handleContextMenuOpenCrop}
        />
        <ContextMenuActionItem
          label={t('seedDemand.contextMenu.editCrop')}
          icon={<EditIcon fontSize="small" />}
          onClick={handleContextMenuEditCrop}
        />
        <TableCopyMenuItems
          rowValues={contextMenuState ? getRowClipboardValues(contextMenuState.key) : null}
          tableRows={getTableClipboardRows()}
          includeDivider
          onClose={closeContextMenu}
        />
      </CustomContextMenu>
    </PageContainer>
  );
}
