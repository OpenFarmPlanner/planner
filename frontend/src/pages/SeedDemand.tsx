import { TableExportAction } from '../export/TableExportAction';
import { loadRetryAlertSx } from '../components/loadRetryStyles';
import LoadRetryButton from '../components/LoadRetryButton';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router';
import {
  Alert,
  Box,
  Card,
  CardContent,
  CircularProgress,
  Link,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { SystemStyleObject } from '@mui/system';
import EditIcon from '@mui/icons-material/Edit';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { bedAPI, cropAPI, fieldAPI, locationAPI, plantingPlanAPI } from '../api/api';
import type { Crop, CropSupplierData, SeedDemand } from '../api/types';
import { useTranslation } from '../i18n';
import { ContextMenuActionItem } from '../components/contextMenu/ContextMenuActionItem';
import { AlertSnackbar } from '../components/feedback/AlertSnackbar';
import { ContextMenuIndicator } from '../components/contextMenu/ContextMenuIndicator';
import {
  contextMenuActionsCellSx,
  contextMenuActionsCellTextSx,
  contextMenuActionsOverlaySx,
  contextMenuIndicatorHostSx,
} from '../components/contextMenu/contextMenuIndicatorStyles';
import { CustomContextMenu } from '../components/contextMenu/CustomContextMenu';
import { useRowContextMenuState } from '../components/contextMenu/useRowContextMenuState';
import { ROW_LONG_PRESS_MS, useLongPressTimer } from '../components/contextMenu/useLongPressTimer';
import { useCommandContextTag, useRegisterCommands } from '../commands/useCommandContext';
import { keywordList } from '../commands/keywordList';
import type { CommandSpec } from '../commands/types';
import SortableTableCell from '../crop-library/components/SortableTableCell';
import { SearchHighlightedText } from '../search/SearchHighlightedText';
import { SynonymHintedName } from '../search/SynonymHintedName';
import PageContainer from '../components/layout/PageContainer';
import PageSurface from '../components/layout/PageSurface';
import TableSurface from '../components/layout/TableSurface';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import EmptyStateCard from '../components/project/EmptyStateCard';
import { ContextMenuHint, TableCopyMenuItems, useContextMenuHint } from '../components/data-grid';
import { getFirstMissingProjectSetupStep, getTranslatedProjectSetupActions } from './requirementFlow';
import { closestContextMenuElement, shouldOpenCustomContextMenu, suppressNativeContextMenu } from '../utils/contextMenu';
import {
  getDisplayedPackageCellState,
  getRequiredAmountDiagnostic,
  hasPackageInformation,
  type SeedDemandInputLabelContext,
  type SeedDemandOfferTarget,
} from './seedDemandDiagnostics';
import { formatPackageSelection, formatSeedDemandAmount } from './seedDemandFormat';
import {
  DEFAULT_SEED_DEMAND_SORT,
  pickSeedDemandRows,
  sortSeedDemandRows,
} from './seedDemandSearch';
import {
  SeedDemandMobileSearch,
  SeedDemandSearchEmptyState,
  SeedDemandSearchToolbar,
} from './SeedDemandSearchControls';
import { useHeldTableWidth } from './useHeldTableWidth';
import { useSeedDemandRows } from './useSeedDemandRows';
import { useSeedDemandSearch } from './useSeedDemandSearch';
import {
  SeedDemandAmount,
  SeedDemandBlockers,
  SeedDemandCardField,
  SeedDemandPackages,
  SeedDemandSupplier,
} from './SeedDemandCells';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { CropSupplierOfferEditor } from '../crops/CropSupplierOfferEditor';
import { formatCalendarDate } from '../utils/dateFormat';
import { useMeasurements } from '../hooks/useMeasurements';
import { createMeasurements, type Measurements } from '../utils/measurements';
import type { TFunction } from 'i18next';

// Stable identity so the memos downstream do not see a new array on every
// render while no project is selected.
const EMPTY_SEED_DEMAND_ROWS: SeedDemand[] = [];

const SEED_DEMAND_ITEM_SELECTOR = '[data-seed-demand-crop-id]';

// Phones in portrait, and phones turned to landscape, keep the compact cards.
const compactLayoutQuery = (theme: Theme): string => (
  `${theme.breakpoints.down('sm')}, (max-width: 900px) and (max-height: 500px)`
);

interface OfferEditorState {
  crop: Crop;
  offer?: CropSupplierData;
}

type OfferNotice = 'unavailable' | 'loadError';

const columnDivider = (theme: Theme): string => `1px solid ${theme.palette.divider}`;

// One row per crop; every cell keeps its content between continuous dividers.
const seedDemandTableSx: SxProps<Theme> = {
  // Tighter cells between the phone cards and a full desktop keep all four columns visible.
  '& .MuiTableCell-root': { py: 1, px: { sm: 1, md: 2 }, verticalAlign: 'top', borderBottom: columnDivider },
  '& .MuiTableCell-root:not(:last-of-type)': { borderInlineEnd: columnDivider },
  '& .MuiTableBody-root .MuiTableRow-root:last-of-type .MuiTableCell-root': { borderBottom: 0 },
};

// Long names wrap between words instead of widening the table or being cut off.
const seedDemandCropTextSx: SxProps<Theme> = {
  ...contextMenuActionsCellTextSx,
  maxWidth: '16rem',
  whiteSpace: 'normal',
  overflowWrap: 'break-word',
};

// Room for a short name beside the row's action button, which appears on hover.
const seedDemandCropCellSx: SxProps<Theme> = {
  minWidth: { sm: '6rem', md: '8rem' },
};

const seedDemandBlockersCellSx: SxProps<Theme> = {
  minWidth: { sm: '9rem', md: '14rem' },
  maxWidth: '20rem',
};

const seedDemandSupplierCellSx: SxProps<Theme> = {
  minWidth: { sm: '7rem', md: '12rem' },
  '& > *': { maxWidth: '18rem' },
};

const seedDemandCardSx: SystemStyleObject<Theme> = {
  WebkitTouchCallout: 'none',
  '&:focus-visible': { outline: (theme) => `2px solid ${theme.palette.primary.main}`, outlineOffset: 1 },
};

const seedDemandCardFieldsSx: SxProps<Theme> = {
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  columnGap: 1.5,
  rowGap: 0.75,
  alignItems: 'center',
};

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
  const measurements = useMeasurements();
  const navigate = useNavigate();
  const { activeProjectId, shouldShowProjectRequiredState, missingProjectReason } = useProjectRequirement();
  const { rows: loadedRows, fetchRows, saveSupplier, pendingSuppliers } = useSeedDemandRows();
  const [isFetching, setIsLoading] = useState(true);
  const [fetchError, setError] = useState<string | null>(null);
  const [setupCounts, setSetupCounts] = useState<ProjectSetupCounts>(NO_PROJECT_SETUP);
  const [cropLabels, setCropLabels] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [offerEditor, setOfferEditor] = useState<OfferEditorState | null>(null);
  const [offerNotice, setOfferNotice] = useState<OfferNotice | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [speciesNamesByCropId, setSpeciesNames] = useState<ReadonlyMap<number, readonly string[]>>(() => new Map());
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isOpeningOfferRef = useRef(false);
  // After a save, the row whose refreshed content may no longer contain the link the editor was opened from.
  const focusAfterRefreshRef = useRef<{ cropId: number; rowsBefore: SeedDemand[] } | null>(null);
  const theme = useTheme();
  const isCompactLayout = useMediaQuery(compactLayoutQuery(theme));
  const inputLabelContext = useMemo<SeedDemandInputLabelContext>(
    () => ({ cropLabels, formatDate: formatCalendarDate }),
    [cropLabels],
  );
  // Without a project nothing is fetched, so the page reports an empty,
  // settled state. Derived during render rather than pushed into state from
  // the load effect below, which is what react-hooks/set-state-in-effect
  // flags — and deriving avoids the extra render pass it caused.
  const rows = shouldShowProjectRequiredState ? EMPTY_SEED_DEMAND_ROWS : loadedRows;
  const isLoading = shouldShowProjectRequiredState ? false : isFetching;
  const error = shouldShowProjectRequiredState ? null : fetchError;
  const fieldCount = shouldShowProjectRequiredState ? 0 : setupCounts.fields;
  const search = useSeedDemandSearch({
    rows, speciesNamesByCropId, projectId: activeProjectId, locale: measurements.locale,
  });
  const { visibleRows } = search;
  const { tableRef, heldSx } = useHeldTableWidth(search.isActive);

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
    setSaveFailed(false);
    search.unpin();
    try {
      await fetchRows();
      const [cropsResponse, plansResponse, locationsResponse, fieldsResponse, bedsResponse] = await Promise.all([
        cropAPI.listAll(),
        plantingPlanAPI.list(),
        locationAPI.list(),
        fieldAPI.list(),
        bedAPI.list(),
      ]);
      const crops = cropsResponse.results;
      setCropLabels(new Map(crops.flatMap((crop) => (
        crop.id === undefined ? [] : [[crop.id, formatCropDisplayName(crop)] as const]
      ))));
      setSpeciesNames(new Map(crops.flatMap((crop) => (
        crop.id === undefined ? [] : [[crop.id, crop.crop_species_search_names ?? []] as const]
      ))));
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

  // Reloads the rows without replacing the table by a spinner, so scroll and focus stay.
  const refreshRows = async () => {
    search.pinView();
    try {
      await fetchRows();
    } catch {
      setError(t('seedDemand.loadError'));
    }
  };

  const openOfferEditor = async ({ cropId, offerId }: SeedDemandOfferTarget) => {
    if (isOpeningOfferRef.current) return;
    isOpeningOfferRef.current = true;
    setOfferNotice(null);
    try {
      const crop = (await cropAPI.get(cropId)).data;
      const offer = offerId === 'new' ? undefined : crop.supplier_data?.find((row) => row.id === offerId);
      if (offerId !== 'new' && !offer) {
        setOfferNotice('unavailable');
        await refreshRows();
        return;
      }
      setOfferEditor({ crop, offer });
    } catch {
      setOfferNotice('loadError');
    } finally {
      isOpeningOfferRef.current = false;
    }
  };
  const handleOpenOffer = (target: SeedDemandOfferTarget): void => {
    void openOfferEditor(target);
  };
  const closeOfferEditor = useCallback(() => setOfferEditor(null), []);
  useEffect(() => {
    const pending = focusAfterRefreshRef.current;
    if (!pending || offerEditor || pending.rowsBefore === loadedRows) return;
    focusAfterRefreshRef.current = null;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    document.querySelector<HTMLElement>(`[data-seed-demand-crop-id="${pending.cropId}"]`)?.focus();
  }, [loadedRows, offerEditor]);

  const handleSupplierChange = async (cropId: number, supplierId: number | null) => {
    search.pinView();
    setSaveFailed(false);
    const result = await saveSupplier(cropId, supplierId);
    if (result === 'saveFailed') setSaveFailed(true);
    if (result === 'reloadFailed') setError(t('seedDemand.loadError'));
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

  const getRequiredAmountLabel = useCallback((row: SeedDemand, units: Measurements): string => {
    const diagnostic = getRequiredAmountDiagnostic(row, t);
    if (diagnostic) {
      return diagnostic.displayText;
    }
    return formatSeedDemandAmount(row, t, units) ?? t('seedDemand.requiredAmountUnavailable', {
      reason: t('seedDemand.calculationBlockers.missingData'),
    });
  }, [t]);

  const getPackageLabel = useCallback((row: SeedDemand, units: Measurements): string => {
    switch (getDisplayedPackageCellState(row)) {
      case 'computed':
        return formatPackageSelection(row, t, units);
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

  // Same order as the visible columns.
  const getRowClipboardValues = useCallback((row: SeedDemand, units = measurements): string[] => [
    getCropLabel(row),
    getRequiredAmountLabel(row, units),
    getSupplierLabel(row),
    getPackageLabel(row, units),
  ], [getCropLabel, getPackageLabel, getRequiredAmountLabel, getSupplierLabel, measurements]);

  const getTableClipboardRows = useCallback((records = rows, units = measurements): string[][] => [
    [
      t('seedDemand.columns.crop'),
      t('seedDemand.columns.requiredAmount'),
      t('seedDemand.columns.supplier'),
      t('seedDemand.columns.packages'),
    ],
    ...records.map((row) => getRowClipboardValues(row, units)),
  ], [getRowClipboardValues, measurements, rows, t]);

  const isSeedDemandContextMenuTarget = useCallback((target: EventTarget | null): boolean => (
    shouldOpenCustomContextMenu(target) &&
    closestContextMenuElement(target, SEED_DEMAND_ITEM_SELECTOR) !== null
  ), []);
  const {
    state: contextMenuState,
    listRef: contextMenuListRef,
    open: openContextMenuState,
    close: closeContextMenu,
  } = useRowContextMenuState<SeedDemand>({ isContextMenuTarget: isSeedDemandContextMenuTarget });

  const openContextMenu = useCallback((
    event: MouseEvent<HTMLElement>,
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
    event: TouchEvent<HTMLElement>,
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
  const handleRowTouchEnd = useCallback((event: TouchEvent<HTMLElement>): void => {
    rowLongPressTimer.endTouch(event);
  }, [rowLongPressTimer]);

  const openKeyboardContextMenu = useCallback((
    event: KeyboardEvent<HTMLElement>,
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

  // Shared by table rows and cards: right-click, long press and the keyboard
  // context-menu keys open the same row actions.
  const getItemProps = (row: SeedDemand) => ({
    'data-seed-demand-crop-id': row.crop_id,
    tabIndex: 0,
    onContextMenu: (event: MouseEvent<HTMLElement>) => openContextMenu(event, row),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => openKeyboardContextMenu(event, row),
    onTouchStart: (event: TouchEvent<HTMLElement>) => handleRowTouchStart(event, row),
    onTouchMove: handleRowTouchMove,
    onTouchEnd: handleRowTouchEnd,
    onTouchCancel: handleRowTouchMove,
  });

  const handleSupplierSelection = (cropId: number, supplierId: number | null): void => {
    void handleSupplierChange(cropId, supplierId);
  };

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

  const commands = useMemo<CommandSpec[]>(() => [{
    id: 'seedDemand.focusSearch',
    label: t('navigation:commandPalette.allPageShortcuts.seedDemand.search'),
    group: 'navigation',
    keywords: keywordList(t as TFunction, 'crops:commands.keywords.search'),
    shortcutHint: '/',
    keys: { key: '/' },
    contextTags: ['seedDemand'],
    isEnabled: () => searchInputRef.current !== null,
    action: () => searchInputRef.current?.focus(),
  }], [t]);
  useRegisterCommands('seed-demand-page', commands);

  const showSearch = !isLoading && !error && canCalculateSeedDemand && rows.length > 0;
  // The search row sticks under the phone app bar, so the app bar has to stick too.
  const hasStickySearch = showSearch && isCompactLayout;
  useEffect(() => {
    if (!hasStickySearch) return undefined;
    document.body.classList.add('sticky-app-bar');
    return () => document.body.classList.remove('sticky-app-bar');
  }, [hasStickySearch]);

  const exportAction = (
    <TableExportAction projectId={activeProjectId} title={t('seedDemand.title')}
      load={async ({ scope, list }) => {
        const fresh = await list<SeedDemand>('/seed-demand/');
        // "Current view" follows the shown rows, "All records" the default order.
        const records = scope === 'view'
          ? pickSeedDemandRows(fresh, visibleRows.map((row) => row.crop_id))
          : sortSeedDemandRows(fresh, DEFAULT_SEED_DEMAND_SORT, measurements.locale);
        return getTableClipboardRows(records, createMeasurements('metric', measurements.locale, t as TFunction));
      }} />
  );

  const renderCropName = (row: SeedDemand) => {
    const synonym = search.matches.get(row.crop_id)?.synonym;
    const link = (
      <Link component={RouterLink} to={`/app/crops?cropId=${row.crop_id}`} underline="hover">
        <SearchHighlightedText text={getCropLabel(row)} terms={search.terms} />
      </Link>
    );
    return synonym ? <SynonymHintedName synonym={synonym}>{link}</SynonymHintedName> : link;
  };

  const renderSupplier = (row: SeedDemand) => (
    <SeedDemandSupplier
      row={row}
      onChange={handleSupplierSelection}
      onOpenOffer={handleOpenOffer}
      savingSupplierId={pendingSuppliers.has(row.crop_id) ? pendingSuppliers.get(row.crop_id) : undefined}
    />
  );

  const noResults = (
    <EmptyStateCard
      title={t('seedDemand.emptyStates.noResultsTitle')}
      description={t('seedDemand.emptyStates.noResultsDescription')}
    />
  );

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
      {/* Cards use the full width; the table keeps its content width. */}
      <PageSurface variant={isCompactLayout ? 'standardCenteredPage' : 'contentFit'}>

        {showSearch && isCompactLayout && (
          <SeedDemandMobileSearch search={search} searchInputRef={searchInputRef} exportAction={exportAction} />
        )}
        {!isLoading && !error && !showSearch && (
          <Box sx={{ width: '100%', textAlign: 'right' }}>{exportAction}</Box>
        )}
        <AlertSnackbar
          open={saveFailed}
          onClose={() => setSaveFailed(false)}
          severity="error"
          message={t('seedDemand.saveError')}
        />
        {offerNotice && (
          <Alert severity={offerNotice === 'loadError' ? 'error' : 'info'} onClose={() => setOfferNotice(null)} sx={{ mb: 1.25 }}>
            {offerNotice === 'loadError' ? t('seedDemand.offerLoadError') : t('seedDemand.offerUnavailable')}
          </Alert>
        )}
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

        {!isLoading && !error && canCalculateSeedDemand && isCompactLayout && (
          rows.length === 0 ? noResults : visibleRows.length === 0 ? <SeedDemandSearchEmptyState search={search} /> : (
            <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {visibleRows.map((row) => {
                const amount = formatSeedDemandAmount(row, t, measurements);
                return (
                  <Card
                    key={row.crop_id}
                    component="li"
                    variant="outlined"
                    {...getItemProps(row)}
                    sx={[seedDemandCardSx, contextMenuIndicatorHostSx]}
                  >
                    <CardContent sx={{ px: 1.5, py: 1.25, '&:last-child': { pb: 1.25 } }}>
                      <Stack spacing={1}>
                        <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                          <Typography component="div" variant="subtitle1" sx={{ flex: 1, minWidth: 0, fontWeight: 600, lineHeight: 1.3, overflowWrap: 'break-word' }}>
                            {renderCropName(row)}
                          </Typography>
                          {amount !== null && (
                            <SeedDemandAmount row={row} sx={{ typography: 'subtitle1', fontWeight: 600, lineHeight: 1.3 }} />
                          )}
                          <ContextMenuIndicator
                            label={t('common:actions.actions')}
                            onClick={(event) => openInlineActionMenu(event, row)}
                            sx={{ my: -0.75, '@media (hover: none)': { display: 'none' } }}
                          />
                        </Stack>
                        <SeedDemandBlockers row={row} labelContext={inputLabelContext} onOpenOffer={handleOpenOffer} />
                        <Box sx={seedDemandCardFieldsSx}>
                          <SeedDemandCardField label={t('seedDemand.columns.supplier')}>
                            {renderSupplier(row)}
                          </SeedDemandCardField>
                          {hasPackageInformation(row) && (
                            <SeedDemandCardField label={t('seedDemand.columns.packages')}>
                              <SeedDemandPackages row={row} compact onOpenOffer={handleOpenOffer} />
                            </SeedDemandCardField>
                          )}
                        </Box>
                      </Stack>
                    </CardContent>
                  </Card>
                );
              })}
            </Stack>
          )
        )}

        {!isLoading && !error && canCalculateSeedDemand && !isCompactLayout && (
          <>
          {showSearch && (
            <SeedDemandSearchToolbar search={search} searchInputRef={searchInputRef} exportAction={exportAction} />
          )}
          <TableSurface sizingMode="contentFit">
          <TableContainer>
            <Table ref={tableRef} sx={[seedDemandTableSx as SystemStyleObject<Theme>, heldSx]}>
            <TableHead>
              <TableRow>
                <SortableTableCell column="crop" sort={search.sort} onSortChange={search.setSort}>
                  {t('seedDemand.columns.crop')}
                </SortableTableCell>
                <TableCell align="right">{t('seedDemand.columns.requiredAmount')}</TableCell>
                <SortableTableCell column="supplier" sort={search.sort} onSortChange={search.setSort}>
                  {t('seedDemand.columns.supplier')}
                </SortableTableCell>
                <TableCell>{t('seedDemand.columns.packages')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {visibleRows.map((row) => {
                const hasAmount = formatSeedDemandAmount(row, t, measurements) !== null;
                return (
                  <TableRow
                    key={row.crop_id}
                    hover
                    {...getItemProps(row)}
                    sx={{ WebkitTouchCallout: 'none' }}
                  >
                    <TableCell sx={seedDemandCropCellSx}>
                      <Box sx={contextMenuActionsCellSx}>
                        <Box sx={seedDemandCropTextSx}>
                          {renderCropName(row)}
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
                    <TableCell align={hasAmount ? 'right' : 'left'}>
                      {hasAmount ? <SeedDemandAmount row={row} /> : (
                        <Box sx={seedDemandBlockersCellSx}>
                          <SeedDemandBlockers row={row} labelContext={inputLabelContext} onOpenOffer={handleOpenOffer} />
                        </Box>
                      )}
                    </TableCell>
                    <TableCell sx={seedDemandSupplierCellSx}>
                      {renderSupplier(row)}
                    </TableCell>
                    <TableCell sx={{ position: 'relative' }}>
                      <SeedDemandPackages row={row} onOpenOffer={handleOpenOffer} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
            </Table>
            {rows.length === 0 ? <Box sx={{ p: 2 }}>{noResults}</Box> : null}
            {rows.length > 0 && visibleRows.length === 0 ? <SeedDemandSearchEmptyState search={search} /> : null}
          </TableContainer>
          </TableSurface>
          </>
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
          tableRows={getTableClipboardRows(visibleRows)}
          includeDivider
          onClose={closeContextMenu}
        />
      </CustomContextMenu>
      {offerEditor && (
        <CropSupplierOfferEditor
          crop={offerEditor.crop}
          crops={[offerEditor.crop]}
          offer={offerEditor.offer}
          onSaved={() => {
            if (offerEditor.crop.id !== undefined) {
              focusAfterRefreshRef.current = { cropId: offerEditor.crop.id, rowsBefore: loadedRows };
            }
            void refreshRows();
          }}
          onClose={closeOfferEditor}
        />
      )}
    </PageContainer>
  );
}
