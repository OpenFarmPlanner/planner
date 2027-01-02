import { alpha } from '@mui/material/styles';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router';
import { Trans } from 'react-i18next';
import { useTranslation } from '../../i18n';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import type { PublicCrop, PublicCropBatchImportResult } from '../../api/types';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import ArrowBackOutlinedIcon from '@mui/icons-material/ArrowBackOutlined';
import SpaOutlinedIcon from '@mui/icons-material/SpaOutlined';
import { useOverlayHistory } from '../../hooks/useOverlayHistory';
import { PublicCropHierarchyList } from '../../crops/PublicCropHierarchyList';
import { CropLibraryStatusCircle } from '../../crops/CropLibraryStatusIcon';
import { MOBILE_TOUCH_TARGET_SIZE } from '../../crops/cropHierarchyRowSx';
import { usePlantFamilies } from '../../crops/plantFamilies';
import { CropSearchFilterButton, CropSearchToolbar } from '../../crops/CropSearchToolbar';
import { formatAnnualHarvestWindow } from '../../crops/annualHarvestWindow';
import { findSpeciesCrop } from '../../crops/cropHierarchy';
import {
  GROWTH_DURATION_FIELDS, growthDurationLabelKey, publicCropGrowthDurationTypes,
} from '../../crops/growthDurations';
import { filterCropGroupsForSearch } from '../../crops/cropGroupSearch';
import {
  normalizePublicCropSearchQuery,
  publicCropMatchesSearchQuery,
} from '../../crops/publicCropSearchMatch';
import { getPublicCropDescription, getPublicCropTitle } from '../publicCropDisplay';
import { DetailSection } from '../../components/layout/DetailPrimitives';
import { LocalizedMarkdownNotes } from './LocalizedMarkdownNotes';
import { PublicCropFiltersPopover } from './PublicCropFiltersPopover';
import { PublicCropBatchImportDialog } from './PublicCropBatchImportDialog';
import { PublicCropBatchActions, PublicCropBatchSelectButton } from './PublicCropBatchSelection';
import { usePublicCropBatchSelection } from '../hooks/usePublicCropBatchSelection';
import { usePublicCropVarietyCounts } from '../hooks/usePublicCropVarietyCounts';
import { getPublicCropImportAction, PUBLIC_CROP_IMPORT_LABELS } from '../publicCropImportActions';
import { PublicCropLinkStatus, PublicCropVarietySummary } from './PublicCropImportMetadata';
import {
  EMPTY_PUBLIC_CROP_FILTERS,
  countActivePublicCropFilters,
  getPublicCropFilterOptions,
  matchesPublicCropFilters,
  type PublicCropFilterState,
} from '../publicCropFilters';
import { useMeasurements } from '../../hooks/useMeasurements';

interface PublicCropLibraryDialogProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  crops: PublicCrop[];
  importingId: number | null;
  initialSelectedId?: number | null;
  initialQuery?: string;
  onClose: () => void;
  onSearch: (query: string) => void;
  onImport: (crop: PublicCrop) => void;
  onImportVarieties?: (crop: PublicCrop) => void;
  activeProjectId?: number | null;
  onBatchComplete?: (result: PublicCropBatchImportResult) => Promise<void>;
  /** Whether the page shows a dialog it opened from an entry (variety import, link to an existing crop) on top. */
  stackedDialogOpen?: boolean;
  onCloseStackedDialog?: () => void;
  /** Whether something was imported since the dialog opened; leaving it then undoes nothing. */
  hasImported?: boolean;
}

const previewBadgeSx = {
  height: 22,
  color: 'text.secondary',
  borderColor: 'divider',
  fontSize: '0.72rem',
} as const;

const PUBLIC_CROP_LIBRARY_HISTORY_KEY = 'openFarmPlannerPublicCropLibrary';
const PUBLIC_CROP_LIBRARY_DETAIL_HISTORY_KEY = 'openFarmPlannerPublicCropLibraryDetail';
const PUBLIC_CROP_LIBRARY_STACKED_DIALOG_HISTORY_KEY = 'openFarmPlannerPublicCropLibraryStackedDialog';
const PUBLIC_CROP_LIBRARY_FILTER_HISTORY_KEY = 'openFarmPlannerPublicCropLibraryFilter';
const FULL_LIBRARY_PATH = '/app/crop-library';

function LibraryEmptyState({
  title,
  description,
  secondaryDescription,
  compact = false,
}: {
  title: string;
  description: ReactNode;
  secondaryDescription?: ReactNode;
  compact?: boolean;
}) {
  return (
    <Box
      sx={{
        height: '100%',
        minHeight: compact ? 180 : 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        px: compact ? 2 : 3,
        py: compact ? 3 : 4,
      }}
    >
      <Box
        sx={{
          width: compact ? 40 : 48,
          height: compact ? 40 : 48,
          borderRadius: '50%',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          mb: compact ? 1.25 : 1.5,
          color: 'success.main',
          bgcolor: 'success.50',
          border: '1px solid',
          borderColor: 'success.200',
        }}
      >
        <SpaOutlinedIcon fontSize={compact ? 'small' : 'medium'} />
      </Box>
      <Typography variant="subtitle1" sx={{ fontWeight: 700, mb: 0.75, color: 'text.primary', textWrap: 'balance' }}>
        {title}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: compact ? 360 : 420, lineHeight: 1.6 }}>
        {description}
      </Typography>
      {secondaryDescription ? (
        <Typography
          variant="caption"
          component="p"
          color="text.secondary"
          sx={{
            maxWidth: compact ? 360 : 420,
            mt: 1.5,
            lineHeight: 1.6,
          }}
        >
          {secondaryDescription}
        </Typography>
      ) : null}
    </Box>
  );
}

export function PublicCropLibraryDialog({
  open,
  loading,
  error,
  crops,
  importingId,
  initialSelectedId = null,
  initialQuery = '',
  onClose,
  onSearch,
  onImport,
  onImportVarieties,
  activeProjectId,
  onBatchComplete,
  stackedDialogOpen = false,
  onCloseStackedDialog,
  hasImported = false,
}: PublicCropLibraryDialogProps) {
  const { t, i18n } = useTranslation('crops');
  const measurements = useMeasurements();
  const plantFamilies = usePlantFamilies();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isSpeciesView, setIsSpeciesView] = useState(false);
  const [filters, setFilters] = useState<PublicCropFilterState>(EMPTY_PUBLIC_CROP_FILTERS);
  const [filterAnchorEl, setFilterAnchorEl] = useState<HTMLElement | null>(null);
  const isFilterPopoverOpen = Boolean(filterAnchorEl);
  const closeFilterPopover = () => setFilterAnchorEl(null);
  const activeFilterCount = countActivePublicCropFilters(filters);
  const [mobileStep, setMobileStep] = useState<'list' | 'detail'>('list');
  const [focusSelectedResult, setFocusSelectedResult] = useState(false);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const useMobileFilterLayout = useMediaQuery(theme.breakpoints.down('md'));
  useEffect(() => {
    if (open) {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) {
          return;
        }
        setQuery(initialQuery);
        setSelectedId(initialSelectedId);
        setIsSpeciesView(false);
        setFilters(EMPTY_PUBLIC_CROP_FILTERS);
        setFilterAnchorEl(null);
        setMobileStep(initialSelectedId ? 'detail' : 'list');
        setFocusSelectedResult(false);
      });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [initialQuery, initialSelectedId, open]);

  useEffect(() => {
    if (!open) {
      queueMicrotask(() => {
        setQuery('');
        setSelectedId(null);
        setIsSpeciesView(false);
        setFilters(EMPTY_PUBLIC_CROP_FILTERS);
        setFilterAnchorEl(null);
        setMobileStep('list');
        setFocusSelectedResult(false);
      });
    }
  }, [open]);

  const normalizedSearchQuery = normalizePublicCropSearchQuery(query);
  const filterOptions = useMemo(() => getPublicCropFilterOptions(crops), [crops]);
  const filterMatchingCrops = useMemo(
    () => crops.filter((entry) => matchesPublicCropFilters(
      entry, filters, measurements, filterOptions.plantHealthValues, filterOptions.generalEntries,
    )),
    [crops, filters, filterOptions.plantHealthValues, filterOptions.generalEntries, measurements],
  );
  const matchesSearchQuery = useCallback(
    (entry: PublicCrop, searchQuery: string) => publicCropMatchesSearchQuery(entry, searchQuery, {
      getPlantFamilyName: plantFamilies.getName,
    }),
    [plantFamilies.getName],
  );
  const filteredCrops = useMemo(
    () => filterCropGroupsForSearch({
      crops,
      filterMatchingCrops,
      normalizedSearchQuery,
      matchesSearchQuery,
    }).filteredCrops,
    [crops, filterMatchingCrops, matchesSearchQuery, normalizedSearchQuery],
  );

  const batch = usePublicCropBatchSelection(onBatchComplete ? activeProjectId : null, filteredCrops);
  const clearBatchSelection = batch.clear;
  const closeDialog = useCallback((): void => {
    clearBatchSelection();
    onClose();
  }, [clearBatchSelection, onClose]);

  const isMobileDetailStep = useMobileFilterLayout && mobileStep === 'detail';
  const returnToResults = useCallback((): void => {
    setFocusSelectedResult(true);
    setMobileStep('list');
  }, []);

  const leaveOverlayHistory = useOverlayHistory({
    open,
    onClose: closeDialog,
    historyKey: PUBLIC_CROP_LIBRARY_HISTORY_KEY,
    enabled: useMobileFilterLayout,
  });
  // The detail step stacks its own entry on the dialog's, so Back returns to
  // the results first and closes the dialog only from the list.
  useOverlayHistory({
    open: open && isMobileDetailStep,
    onClose: returnToResults,
    historyKey: PUBLIC_CROP_LIBRARY_DETAIL_HISTORY_KEY,
  });
  // A dialog the page opens from an entry has no entry of its own, so it
  // stacks one here: Back closes it first and leaves the entry underneath.
  useOverlayHistory({
    open: open && stackedDialogOpen,
    onClose: () => onCloseStackedDialog?.(),
    historyKey: PUBLIC_CROP_LIBRARY_STACKED_DIALOG_HISTORY_KEY,
    enabled: useMobileFilterLayout,
  });
  useOverlayHistory({
    open: open && isFilterPopoverOpen,
    onClose: closeFilterPopover,
    historyKey: PUBLIC_CROP_LIBRARY_FILTER_HISTORY_KEY,
    enabled: useMobileFilterLayout,
  });

  const navigate = useNavigate();
  const fullLibraryPath = query.trim()
    ? `${FULL_LIBRARY_PATH}?${new URLSearchParams({ q: query })}`
    : FULL_LIBRARY_PATH;
  // The link keeps its href for new tabs; a plain click leaves the dialog's
  // history entries first, so Back from the full library returns to the page.
  const openFullLibrary = (event: MouseEvent<HTMLAnchorElement>): void => {
    closeDialog();
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    leaveOverlayHistory(() => navigate(fullLibraryPath));
  };

  useEffect(() => {
    if (loading || (initialSelectedId && selectedId === initialSelectedId && crops.length === 0)) {
      return;
    }
    if (!selectedId || filteredCrops.some((entry) => entry.id === selectedId)) {
      return undefined;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      setSelectedId((currentSelectedId) => (currentSelectedId === selectedId ? null : currentSelectedId));
    });
    return () => {
      cancelled = true;
    };
  }, [crops.length, filteredCrops, initialSelectedId, loading, selectedId]);

  const selectedCrop = useMemo(
    () => filteredCrops.find((entry) => entry.id === selectedId) ?? null,
    [filteredCrops, selectedId],
  );
  const isGeneralCrop = Boolean(selectedCrop && !selectedCrop.variety?.trim());
  const { counts: varietyCounts, retry: retryVarietyCounts } = usePublicCropVarietyCounts(open ? selectedCrop : null, activeProjectId);
  const varietySummaryRef = useRef<HTMLDivElement>(null);
  const primaryImport = getPublicCropImportAction(selectedCrop, onImportVarieties ? varietyCounts?.unlinked : 0);
  const hasSeparateUpdate = primaryImport === 'varieties' && !selectedCrop?.project_import_status?.is_up_to_date;
  const compactUpdateActions = isMobile && hasSeparateUpdate;
  const isCheckingVarieties = primaryImport === 'culture' && varietyCounts === undefined;
  const importPrimary = () => {
    if (!selectedCrop) return;
    if (onImportVarieties && (primaryImport === 'varieties' || (primaryImport === 'culture' && varietyCounts?.total !== 0))) {
      onImportVarieties(selectedCrop);
    } else {
      onImport(selectedCrop);
    }
  };
  const selectedParent = useMemo(() => findSpeciesCrop(selectedCrop, crops), [selectedCrop, crops]);
  const growthDurationTypes = selectedCrop ? publicCropGrowthDurationTypes(selectedCrop, selectedParent) : [];
  const isPerennial = (
    selectedCrop?.recommended_planning_type || selectedParent?.recommended_planning_type
  ) === 'perennial';
  const annualWindow = selectedCrop?.annual_harvest_window || selectedParent?.annual_harvest_window;
  const firstHarvestDelay = selectedCrop?.first_harvest_delay_years ?? selectedParent?.first_harvest_delay_years;

  const selectCropFromList = useCallback((crop: PublicCrop, kind: 'species' | 'variety'): void => {
    setSelectedId(crop.id);
    setIsSpeciesView(kind === 'species');
    setMobileStep('detail');
    setFocusSelectedResult(false);
  }, []);

  const hasLibraryEntries = crops.length > 0;
  const hasActiveSearchOrFilters = normalizedSearchQuery.length > 0 || activeFilterCount > 0;
  const listEmptyTitle = hasLibraryEntries || hasActiveSearchOrFilters
    ? t('library.emptyState.noResultsTitle')
    : t('library.emptyState.emptyLibraryTitle');
  const listEmptyDescription = hasLibraryEntries || hasActiveSearchOrFilters
    ? t('library.empty')
    : t('library.emptyState.emptyLibraryDescription');
  // A search without hits must not read as an empty library (#3456).
  const canCallLibraryEmpty = !hasLibraryEntries && !hasActiveSearchOrFilters;
  const detailEmptyTitle = canCallLibraryEmpty ? t('library.emptyState.emptyLibraryTitle') : t('library.importDialog.noSelectionTitle');
  const detailEmptyDescription = !canCallLibraryEmpty
    ? t('library.importDialog.noSelectionDescription')
    : t('library.emptyState.emptyLibraryDescription');
  const detailEmptySecondaryDescription = !canCallLibraryEmpty ? (
    <Trans
      t={t}
      i18nKey="library.importDialog.shareHint"
      values={{ shareAction: t('library.libraryAction.publish') }}
      components={{
        statusIcon: (
          <Box component="span" sx={{ display: 'inline-flex', verticalAlign: 'text-bottom', mx: 0.25 }}>
            <CropLibraryStatusCircle visual="notLinked" decorative />
          </Box>
        ),
      }}
    />
  ) : undefined;

  const handleDialogClose = (): void => {
    if (isMobileDetailStep) {
      returnToResults();
      return;
    }
    closeDialog();
  };

  const mobilePaperSx = useMobileFilterLayout
    ? {
      width: '100vw',
      maxWidth: '100vw',
      height: '100dvh',
      maxHeight: '100dvh',
      m: 0,
      bgcolor: 'background.paper',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      '@supports not (height: 100dvh)': {
        height: '100svh',
        maxHeight: '100svh',
      },
    }
    : undefined;

  return (
    <><Dialog
    open={open}
    onClose={handleDialogClose}
    maxWidth={useMobileFilterLayout ? false : 'md'}
    fullWidth
    fullScreen={useMobileFilterLayout}
    slotProps={{
      paper: {
        sx: mobilePaperSx,
      },
    }}
  >
      <DialogTitle sx={{ py: 2, px: useMobileFilterLayout ? 1.5 : 3, flexShrink: 0, bgcolor: 'background.paper' }}>
        {t('library.dialogTitle')}
      </DialogTitle>
      <DialogContent
        dividers
        sx={{
          minHeight: useMobileFilterLayout ? 0 : 560,
          px: useMobileFilterLayout ? 1.25 : 3,
          py: 2,
          display: 'flex',
          flexDirection: 'column',
          flex: useMobileFilterLayout ? '1 1 auto' : undefined,
          overflow: 'hidden',
          bgcolor: 'background.paper',
        }}
      >
        <Box sx={{ mb: 2, flexShrink: 0 }}>
          <CropSearchToolbar
            search={{
              placeholder: t('library.searchLabel'),
              value: query,
              onChange: (event) => {
                const nextValue = event.target.value;
                setQuery(nextValue);
                if (isMobileDetailStep) {
                  setFocusSelectedResult(false);
                  setMobileStep('list');
                }
                onSearch(nextValue);
              },
            }}
            actions={<>
                <CropSearchFilterButton
                  activeCount={activeFilterCount}
                  open={isFilterPopoverOpen}
                  popoverId="public-crop-filters-popover"
                  touch={useMobileFilterLayout}
                  onClick={(event) => {
                    if (useMobileFilterLayout) event.currentTarget.focus({ preventScroll: true });
                    setFilterAnchorEl(event.currentTarget);
                  }}
                />
                <PublicCropBatchSelectButton batch={batch} disabled={importingId !== null} onEnter={() => setMobileStep('list')} />
            </>}
          />
        </Box>
        <PublicCropBatchActions batch={batch} loading={loading || Boolean(error)} />

        <PublicCropFiltersPopover
          anchorEl={filterAnchorEl}
          onClose={closeFilterPopover}
          filters={filters}
          onFilterChange={(key, value) => setFilters((prev) => ({ ...prev, [key]: value }))}
          options={filterOptions}
          onReset={() => {
            setFilters(EMPTY_PUBLIC_CROP_FILTERS);
            closeFilterPopover();
          }}
        />

        {error ? <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert> : null}

        {isMobileDetailStep ? (
          <Button
            startIcon={<ArrowBackOutlinedIcon />}
            onClick={returnToResults}
            sx={{ alignSelf: 'flex-start', flexShrink: 0, minHeight: MOBILE_TOUCH_TARGET_SIZE, mt: -1, mb: 1 }}
          >
            {t('library.importDialog.backToList')}
          </Button>
        ) : null}

        <Box sx={{ position: 'relative', display: 'grid', gridTemplateColumns: useMobileFilterLayout ? '1fr' : { xs: '1fr', md: '1.2fr 1fr' }, gap: 2, minHeight: 0, flex: 1 }}>
          {loading ? (
            <Box sx={{ position: 'absolute', inset: 0, display: 'flex', justifyContent: 'center', alignItems: 'center', bgcolor: (theme) => alpha(theme.palette.background.paper, 0.6), zIndex: 1 }}>
              <CircularProgress />
            </Box>
          ) : null}
          {(!useMobileFilterLayout || mobileStep === 'list') ? (
            <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, height: useMobileFilterLayout ? '100%' : 420, minHeight: 0, overflowY: 'auto', scrollbarGutter: 'stable' }}>
              <PublicCropHierarchyList
                crops={filteredCrops}
                batchSelection={batch.selection}
                selectedCropId={selectedId}
                isSpeciesView={isSpeciesView}
                storageKey="publicCropLibraryDialog"
                searchQuery={query}
                autoFocusSelected={useMobileFilterLayout && focusSelectedResult}
                ariaLabel={t('library.dialogTitle')}
                onSelect={(crop, { kind }) => selectCropFromList(crop, kind)}
                emptyState={useMobileFilterLayout ? (
                  <LibraryEmptyState title={listEmptyTitle} description={listEmptyDescription} compact />
                ) : (
                  <Typography color="text.secondary" sx={{ p: 2 }}>{t('library.empty')}</Typography>
                )}
              />
            </Box>
          ) : null}

          {(!useMobileFilterLayout || mobileStep === 'detail') ? (
            <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: useMobileFilterLayout ? 1.5 : 2, minHeight: useMobileFilterLayout ? '100%' : 420, maxHeight: useMobileFilterLayout ? 'none' : 420, overflowY: 'auto', scrollbarGutter: 'stable' }}>
            {selectedCrop ? (
              <>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                  <Typography variant="h6" sx={{ lineHeight: 1.25, minWidth: 0, overflowWrap: 'anywhere' }}>
                    {getPublicCropTitle(selectedCrop, language, t('library.translation.missingName'))}
                  </Typography>
                  {selectedCrop.project_import_status ? <PublicCropLinkStatus /> : null}
                </Box>
                {selectedCrop.variety ? (
                  <Typography color="text.secondary" sx={{ mb: 0.75, lineHeight: 1.35 }}>{selectedCrop.variety}</Typography>
                ) : null}
                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mb: 1.25 }}>
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`${t('library.versionLabel')} ${selectedCrop.version}`}
                    sx={previewBadgeSx}
                  />
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`${t('library.createdByLabel')} ${selectedCrop.created_by_label || t('library.anonymousAuthor')}`}
                    sx={previewBadgeSx}
                  />
                </Box>
                <Box sx={{ display: 'grid', gap: 0.5, mb: 1.5 }}>
                  {isPerennial && annualWindow ? (
                    <Typography variant="body2" sx={{ lineHeight: 1.35 }}>
                      <strong>{t('annualHarvest.window')}:</strong> {formatAnnualHarvestWindow(annualWindow)}
                    </Typography>
                  ) : (
                    <>
                      {growthDurationTypes.map((type) => (
                        <Typography key={type} variant="body2" sx={{ lineHeight: 1.35 }}>
                          <strong>{t(growthDurationLabelKey(type, growthDurationTypes))}:</strong> {selectedCrop[GROWTH_DURATION_FIELDS[type]] ?? t('noData')}
                        </Typography>
                      ))}
                      <Typography variant="body2" sx={{ lineHeight: 1.35 }}>
                        <strong>{t('form.harvestDurationDays')}:</strong> {selectedCrop.harvest_duration_days ?? t('noData')}
                      </Typography>
                    </>
                  )}
                  {isPerennial && firstHarvestDelay != null ? (
                    <Typography variant="body2" sx={{ lineHeight: 1.35 }}>
                      <strong>{t('annualHarvest.delay')}:</strong> {firstHarvestDelay}
                    </Typography>
                  ) : null}
                </Box>
                {isGeneralCrop ? (
                  <DetailSection title={t('hierarchy.varietiesTitle')} outlined>
                    <Box ref={varietySummaryRef} tabIndex={-1}>
                      <PublicCropVarietySummary counts={varietyCounts} />
                    </Box>
                    {varietyCounts === null ? <Button size="small" onClick={() => {
                      varietySummaryRef.current?.focus({ preventScroll: true });
                      retryVarietyCounts();
                    }}>
                      {t('common:runtime.retryAction')}
                    </Button> : null}
                  </DetailSection>
                ) : null}
                <DetailSection title={t('library.page.sections.notes')} outlined showHeaderDivider>
                  <LocalizedMarkdownNotes
                    localized={getPublicCropDescription(selectedCrop, language)}
                    emptyState={(
                      <Typography variant="body2" color="text.secondary">
                        {t('library.page.noNotes')}
                      </Typography>
                    )}
                  />
                </DetailSection>
              </>
            ) : (
              <LibraryEmptyState
                title={detailEmptyTitle}
                description={detailEmptyDescription}
                secondaryDescription={detailEmptySecondaryDescription}
              />
            )}
            </Box>
          ) : null}
        </Box>
      </DialogContent>
      {(() => {
        const openFullLibraryButton = (
          <Button
            component={RouterLink}
            to={fullLibraryPath}
            onClick={openFullLibrary}
            sx={isMobile ? { justifySelf: 'start', minWidth: 0, px: 1.5 } : { mr: 'auto' }}
          >
            {t('library.openFullPage')}
          </Button>
        );
        const cancelButton = (
          <Button
            onClick={closeDialog}
            sx={isMobile ? { justifySelf: 'end', px: 1.5, whiteSpace: 'nowrap' } : undefined}
          >
            {t(hasImported ? 'common:actions.close' : 'form.cancel')}
          </Button>
        );
        const updateButton = hasSeparateUpdate && selectedCrop ? (
          <Button
            fullWidth={compactUpdateActions}
            disabled={importingId !== null}
            onClick={() => onImport(selectedCrop)}
            sx={compactUpdateActions ? { minWidth: 0 } : undefined}
          >
            {importingId === selectedCrop.id ? t('library.importing') : t(PUBLIC_CROP_IMPORT_LABELS.update)}
          </Button>
        ) : null;
        const primaryImportButton = primaryImport || !selectedCrop ? (
          <DisabledActionTooltip
            fullWidth={isMobile}
            title={!selectedCrop
              ? t('disabledReasons.selectEntry')
              : importingId !== null || isCheckingVarieties ? t('common:disabledReasons.busy') : ''}
          >
            <Button
              variant="contained"
              fullWidth={isMobile}
              onClick={importPrimary}
              disabled={!selectedCrop || importingId !== null || isCheckingVarieties}
            >
              {importingId === selectedCrop?.id && !hasSeparateUpdate ? t('library.importing')
                : t(primaryImport ? PUBLIC_CROP_IMPORT_LABELS[primaryImport] : 'library.importButton')}
            </Button>
          </DisabledActionTooltip>
        ) : null;

        return (
          <DialogActions
            disableSpacing={isMobile}
            sx={[
              { px: isMobile ? 1.25 : useMobileFilterLayout ? 1.5 : 3, py: isMobile ? 1 : 1.5, flexShrink: 0, bgcolor: 'background.paper', gap: 1, flexWrap: 'wrap' },
              isMobile && { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center' },
            ]}
          >
            {isMobile ? (
              <>
                {compactUpdateActions ? (
                  <Box sx={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1, alignItems: 'stretch' }}>
                    {updateButton}
                    {primaryImportButton}
                  </Box>
                ) : (updateButton || primaryImportButton) ? (
                  <Box sx={{ gridColumn: '1 / -1' }}>
                    {updateButton}
                    {primaryImportButton}
                  </Box>
                ) : null}
                {openFullLibraryButton}
                {cancelButton}
              </>
            ) : (
              <>
                {openFullLibraryButton}
                {cancelButton}
                {updateButton}
                {primaryImportButton}
              </>
            )}
          </DialogActions>
        );
      })()}
    </Dialog>
    {batch.preview && onBatchComplete && <PublicCropBatchImportDialog open={open && batch.preview.open}
      projectId={batch.preview.projectId} initialParents={batch.preview.parents} onComplete={onBatchComplete}
      onRequestStarted={batch.markPending} onClose={state => {
        if (state === 'pending') batch.deferPending();
        else if (state === 'finished') batch.cancel();
        else batch.closePreview();
      }} />}
    </>
  );
}
