import { listenForAreaRemovalChanges } from '../api/areaRemovalChanges';
import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Link, Menu, MenuItem, Stack, TextField, Typography } from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import { useSearchParams, Link as RouterLink, useOutletContext } from 'react-router';
import { isAxiosError } from 'axios';
import { noteAttachmentAPI, plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { NoteAttachment, PlantingPlanDetail } from '../api/types';
import { NotesDrawer } from '../components/data-grid/NotesDrawer';
import { RichTextViewer } from '../components/data-grid/RichTextViewer';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { getEntityDetailPath } from '../components/hierarchy/details/hierarchyDetailRoutes';
import { DetailPageActions } from '../components/layout/DetailPageActions';
import { DetailSection } from '../components/layout/DetailPrimitives';
import { detailHeaderRowSx, detailHeaderTitleColumnSx, detailHeaderTitleTextSx } from '../components/layout/detailHeaderStyles';
import LoadRetryButton from '../components/LoadRetryButton';
import { DELETE_UNDO_DURATION_MS } from '../components/data-grid/DeleteUndoSnackbar';
import type { HistoricalAreaKind } from '../components/planting-plans/bedPickerOptions';
import { SiteSuitabilityHints } from '../components/planting-plans/rotation/SiteSuitabilityHints';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { formatExpectedHarvest, formatExpectedHarvestBlockers } from '../harvests/harvestDisplay';
import { HarvestRecords } from '../harvests/HarvestRecords';
import { useNavigationBlocker } from '../hooks/useNavigationBlocker';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { isIndividualPlacement, planPlacementParent } from "../pages/individualPlantGeometry";
import { individualPlantGraphicPath } from './individualPlantRoutes';
import { isBedAreaPlan } from './automaticBedLayouts';
import { canModifyCropLayout, canPlaceCropLayout, cropLayoutGraphicPath, type EditableCropLayoutPlan } from './cropLayoutPlacement';
import { CropLayoutRemovalDialog } from './CropLayoutRemovalDialog';
import { useCommittedGraphicUndo } from '../pages/useCommittedGraphicUndo';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import {
  DIRECT_SOWING, getPlanPropagationInfo, PRE_CULTIVATION, PURCHASED_TRANSPLANT,
} from '../pages/planSowingDate';
import { formatSeasonPeriod, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import { PlantingPlanExecutionDates } from './PlantingPlanExecutionDates';
import { PerennialPlanDates } from './PerennialPlanDates';
import { PlannedHarvestDates } from './PlannedHarvestDates';
import { PerennialHarvestWindows } from './PerennialHarvestWindows';
import { CropLosses } from './CropLosses';
import {
  buildPlanRecordDetailsLabel, getPlanHarvestUnavailableReason, hasPlanOccupancyInSeason,
  resolvePlanHarvestInitialDate, resolvePlanLossInitialDate,
} from './planRecordContext';
import { PreviousSeasonReference } from './PreviousSeasonReference';
import { PlantingPlanTasks } from './PlantingPlanTasks';
import { PlacedPlanRows } from './PlacedPlanRows';
import { PlantingPlanRows } from './PlantingPlanRows';
import { isPerennialPlan, planPlanningType } from '../crops/planningType';

interface PlantingPlanDetailsProps {
  planId: number | null;
  sourceSeasonId?: number;
  onBack: () => void;
  onChanged: () => void;
  onExpand?: () => void;
}

type PlanLoad = {
  plan: PlantingPlanDetail;
  recordSeasonId: number | undefined;
  editSeasonId: number | undefined;
  canDocumentInEditSeason: boolean;
} | { error: 'not-found' | 'load' };
type HarvestWindowSelection = { seasonId: number | undefined; year?: number; dirty: boolean };

export function PlantingPlanDetails({ planId, sourceSeasonId, onBack, onChanged, onExpand }: PlantingPlanDetailsProps) {
  const [search, setSearch] = useSearchParams();
  const demandField = search.get('demandField');
  const clearDemandField = () => {
    if (!demandField) return;
    const next = new URLSearchParams(search);
    next.delete('demandField');
    setSearch(next, { replace: true });
  };
  const { t, i18n } = useTranslation(['plantingPlans', 'common', 'harvests', 'fields', 'hierarchy']);
  const { t: tHarvest } = useTranslation('harvests');
  const { t: tYieldOverview } = useTranslation('yieldOverview');
  const { activeProjectId, activeProjectMembership, isAuthLoading, missingProjectReason } = useProjectRequirement();
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeasonId = context?.activeSeason?.id;
  const requestedOrigin = context?.projectSeasons?.find(season => season.id === sourceSeasonId)?.id;
  const recordSeasonControlId = useId();
  const [result, setResult] = useState<PlanLoad>();
  const [selectedRecordSeasonId, setSelectedRecordSeasonId] = useState<number>();
  const [recordLoadError, setRecordLoadError] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [removingCropLayout, setRemovingCropLayout] = useState<EditableCropLayoutPlan | null>(null);
  const canUndoCropLayout = activeProjectMembership?.role === 'admin';
  const cropLayoutUndo = useCommittedGraphicUndo(canUndoCropLayout);
  const [attachmentState, setAttachmentState] = useState<{ planId: number; items: NoteAttachment[] }>();
  const [attachmentLoadFailed, setAttachmentLoadFailed] = useState(false);
  const [attachmentRevision, setAttachmentRevision] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [plantingDatesDirty, setPlantingDatesDirty] = useState(false);
  const [dirtyHarvestYears, setDirtyHarvestYears] = useState<Set<number | null>>(new Set());
  const [clearingDateDirty, setClearingDateDirty] = useState(false);
  const [plannedHarvestDirty, setPlannedHarvestDirty] = useState(false);
  const [rowsDirty, setRowsDirty] = useState(false);
  const [actionsAnchor, setActionsAnchor] = useState<HTMLElement | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const deleteLock = useRef(false);
  const [harvestSelection, setHarvestSelection] = useState<HarvestWindowSelection>({
    seasonId: activeSeasonId, dirty: false,
  });
  if (harvestSelection.seasonId !== activeSeasonId) {
    setHarvestSelection({ seasonId: activeSeasonId, dirty: false });
  }
  const { year: harvestYear, dirty: harvestWindowDirty } = harvestSelection;
  const setHarvestYear = (year?: number) => setHarvestSelection(current =>
    current.seasonId === activeSeasonId ? { ...current, year } : current);
  const setHarvestWindowDirty = (dirty: boolean) => setHarvestSelection(current =>
    current.seasonId === activeSeasonId ? { ...current, dirty } : current);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const loadedPlan = result && 'plan' in result ? result.plan : undefined;
  const loadedPlanId = loadedPlan?.id;
  const attachments = attachmentState?.planId === loadedPlanId ? attachmentState?.items : undefined;
  const hasPhotos = Boolean(loadedPlan?.note_attachment_count) || Boolean(attachments?.length);
  const hasUnsavedNotes = editorOpen && draft !== (loadedPlan?.notes ?? '');

  const datesDirty = plantingDatesDirty || dirtyHarvestYears.size > 0;
  const hasDraft = hasUnsavedNotes || datesDirty || clearingDateDirty || plannedHarvestDirty || harvestWindowDirty || rowsDirty;
  useNavigationBlocker(hasDraft, hasUnsavedNotes
    ? t('common:notesDrawer.unsavedDialog.message')
    : t(harvestWindowDirty ? 'harvestWindows.unsaved' : clearingDateDirty ? 'perennial.unsaved'
      : plannedHarvestDirty ? 'plannedHarvest.unsaved' : rowsDirty ? 'rows.unsaved' : 'actualDates.unsaved'));

  useEffect(() => listenForAreaRemovalChanges(String(activeProjectId), committed => {
    if (committed) setAttempt(value => value + 1);
  }), [activeProjectId]);

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (planId === null || activeProjectId === null || context?.activeSeasonLoading) return;

    const controller = new AbortController();
    const requestedSeason = selectedRecordSeasonId ?? requestedOrigin ?? activeSeasonId;
    const load = (seasonId?: number) => plantingPlanAPI.getAcrossSeasons(planId, controller.signal, harvestYear, seasonId);
    void load(requestedSeason).then(async ({ data }) => {
      if (controller.signal.aborted) return;
      // A historical annual opened by a direct link still defaults to its own season.
      const useOrigin = selectedRecordSeasonId === undefined && data.season != null && (
        requestedSeason === undefined || (
          data.season !== requestedSeason && !data.carried_over && !isPerennialPlan(data)
        )
      );
      const recordSeasonId = useOrigin ? data.season! : requestedSeason;
      const plan = recordSeasonId === requestedSeason ? data : (await load(recordSeasonId)).data;
      const nextEditableOrigin = requestedOrigin === plan.season ? requestedOrigin : undefined;
      const nextEditSeasonId = nextEditableOrigin ?? activeSeasonId;
      if (!controller.signal.aborted) {
        setResult(current => ({
          plan,
          recordSeasonId,
          editSeasonId: nextEditSeasonId,
          canDocumentInEditSeason: recordSeasonId === nextEditSeasonId
            ? Boolean(plan.can_edit_documentation)
            : Boolean(
                current && 'plan' in current
                && current.plan.id === plan.id
                && current.editSeasonId === nextEditSeasonId
                && current.canDocumentInEditSeason,
              ),
        }));
        setRecordLoadError(undefined);
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (selectedRecordSeasonId !== undefined) {
        setRecordLoadError(selectedRecordSeasonId);
        return;
      }
      const status = isAxiosError(error) ? error.response?.status : undefined;
      setResult({ error: status === 404 || status === 403 ? 'not-found' : 'load' });
    });
    return () => controller.abort();
  }, [activeProjectId, activeSeasonId, attempt, context?.activeSeasonLoading, harvestYear, planId, requestedOrigin, selectedRecordSeasonId]);

  useEffect(() => {
    if (loadedPlanId === undefined || (!loadedPlan?.note_attachment_count && attachmentRevision === 0)) return;
    let current = true;
    void noteAttachmentAPI.list(loadedPlanId).then(({ data }) => {
      if (current) {
        setAttachmentState({ planId: loadedPlanId, items: data });
        setAttachmentLoadFailed(false);
      }
    }).catch(() => {
      if (current) setAttachmentLoadFailed(true);
    });
    return () => { current = false; };
  }, [attachmentRevision, loadedPlan?.note_attachment_count, loadedPlanId]);

  const locale = resolveSeasonDateLocale(i18n);
  const measurements = useMeasurements();
  const season = context?.projectSeasons?.find(item => item.id === loadedPlan?.season) ?? (
    context?.activeSeason?.id === loadedPlan?.season ? context?.activeSeason ?? undefined : undefined
  );
  // Only an authorized season owning this exact plan can scope the linked edit.
  const editableOrigin = requestedOrigin === loadedPlan?.season ? requestedOrigin : undefined;
  const editSeasonId = editableOrigin ?? activeSeasonId;
  const otherSeason = Boolean(loadedPlan && (loadedPlan.season ?? null) !== (editSeasonId ?? null));
  const canEditPlan = Boolean(loadedPlan && !otherSeason);
  const canEditDocumentation = Boolean(
    loadedPlan && (
      canEditPlan
      || (
        result && 'plan' in result
        && result.editSeasonId === editSeasonId
        && result.canDocumentInEditSeason
      )
    ),
  );
  const afterLayoutChange = (batchId: number | null, message: string) => {
    setAttempt(value => value + 1);
    onChanged();
    showGlobalSnackbar({
      severity: 'success', message,
      ...(canUndoCropLayout && batchId !== null ? {
        autoHideDuration: DELETE_UNDO_DURATION_MS,
        actionLabel: t('common:actions.undo'),
        onAction: async () => {
          const result = await cropLayoutUndo.revert(batchId);
          if (result === 'busy') return;
          showGlobalSnackbar({
            severity: result === 'undone' ? 'success' : result === 'alreadyUndone' ? 'info' : 'error',
            message: t(`fields:graphical.committedUndo.${result}`),
          });
          setAttempt(value => value + 1);
          onChanged();
        },
      } : {}),
    });
  };
  const canDeletePlan = canEditPlan && Boolean(activeProjectMembership) && !loadedPlan?.carried_over;
  const cropName = loadedPlan ? formatCropDisplayName(loadedPlan) : '';
  const loadedRecordSeasonId = result && 'plan' in result ? result.recordSeasonId : undefined;
  const recordSeasonId = selectedRecordSeasonId ?? loadedRecordSeasonId;
  const recordReady = loadedRecordSeasonId === recordSeasonId;
  const recordSeason = context?.projectSeasons?.find(item => item.id === recordSeasonId)
    ?? (recordSeasonId !== undefined && recordSeasonId === activeSeasonId ? context?.activeSeason ?? undefined : season);
  const harvestDatesEditable = canEditPlan && recordSeasonId === loadedPlan?.season && !loadedPlan?.seasonal_harvest;
  const seasonalHarvest = loadedPlan?.seasonal_harvest;
  const scopedHarvests = seasonalHarvest || loadedPlan?.carried_over || loadedPlan?.harvest_windows_by_year
    ? loadedPlan?.harvest_actual_occurrences : undefined;
  const harvestEntries = scopedHarvests?.length ? scopedHarvests : [undefined];
  const observedHarvest = loadedPlan?.observed_first_harvest_date;
  const observedYear = scopedHarvests?.find(occurrence => observedHarvest
    && occurrence.planned_start_date && occurrence.planned_end_date
    && occurrence.planned_start_date <= observedHarvest && observedHarvest <= occurrence.planned_end_date)?.year;
  const recordDate = loadedPlan ? resolvePlanHarvestInitialDate(loadedPlan, recordSeason) : '';
  const recordSeasonHasOccupancy = Boolean(loadedPlan && hasPlanOccupancyInSeason(loadedPlan, recordSeason));
  const tasksEditable = recordSeasonId !== undefined && recordSeasonId === editSeasonId
    && (canEditPlan || (loadedPlan?.carried_over && recordSeasonHasOccupancy));
  const recordSeasonOptions = context?.projectSeasons?.filter(item => (
    item.id === recordSeasonId || item.id === loadedPlan?.season
    || loadedPlan?.record_season_ids?.includes(item.id)
    || Boolean(loadedPlan && hasPlanOccupancyInSeason(loadedPlan, item))
  )) ?? [];
  const recordScope = `${activeProjectId ?? ''}:${recordSeason?.id ?? ''}:${loadedPlanId ?? ''}`;
  const propagation = loadedPlan && getPlanPropagationInfo(loadedPlan, undefined);
  const cultivation = loadedPlan?.cultivation_type || (propagation?.isPreCultivation
    ? PRE_CULTIVATION : loadedPlan?.crop_cultivation_type);
  const cultivationLabel = cultivation === PRE_CULTIVATION ? t('cultivationTypesLong.preCultivation')
    : cultivation === PURCHASED_TRANSPLANT ? t('cultivationTypesLong.purchasedTransplant')
      : cultivation === DIRECT_SOWING ? t('cultivationTypesLong.directSowing') : '';
  const area = loadedPlan?.area_usage_sqm;
  const removedKind: HistoricalAreaKind | null = !loadedPlan?.historical_area ? null
    : loadedPlan.bed ? 'bed' : loadedPlan.parcel ? 'field' : loadedPlan.site ? 'location' : null;
  const areaName = (kind: HistoricalAreaKind, name: string | null | undefined): string | null | undefined => (
    name && kind === removedKind ? `${name} ${t(`historicalAreaSuffix.${kind}`)}` : name
  );
  const contextRows = loadedPlan ? [
    { label: t('details.season'), value: season?.label },
    { label: t('columns.location'), value: areaName('location', loadedPlan.location_name) },
    { label: t('columns.field'), value: areaName('field', loadedPlan.field_name) },
    { label: t('columns.bed'), value: areaName('bed', loadedPlan.bed_name) },
    { label: t('columns.areaM2', { unit: measurements.unit('area') }),
      value: area == null ? '' : measurements.number(Number(area), 'area') },
    { label: t('details.bedArea', { unit: measurements.unit('area') }),
      value: loadedPlan.bed_area_sqm == null ? '' : measurements.number(loadedPlan.bed_area_sqm, 'area') },
    { label: t('columns.cultivationType'), value: cultivationLabel },
    { label: t('columns.growingMethod'), value: loadedPlan.growing_method_name },
    { label: t('columns.planningType'), value: t(`planningTypes.${planPlanningType(loadedPlan)}`) },
  ].filter(row => row.value) : [];
  const expectedHarvestText = loadedPlan
    ? formatExpectedHarvest(loadedPlan.expected_harvest, locale, tHarvest, measurements)
    : null;
  const expectedHarvestBlockers = loadedPlan
    ? formatExpectedHarvestBlockers(loadedPlan.expected_harvest, tYieldOverview)
    : null;

  const saveNotes = async () => {
    if (!loadedPlan || !canEditDocumentation || saving) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      const { data } = await plantingPlanAPI.patch(loadedPlan.id, { notes: draft }, editableOrigin);
      setResult(current => current && 'plan' in current
        ? { ...current, plan: { ...current.plan, notes: data.notes } } : current);
      setEditorOpen(false);
      onChanged();
    } catch (error) {
      setSaveError(extractApiErrorMessage(error, t, t('errors.save'), 'plan_save'));
    } finally {
      setSaving(false);
    }
  };

  const deletePlan = async () => {
    if (!loadedPlan || !canDeletePlan || hasDraft || deleteLock.current) return;
    deleteLock.current = true;
    setDeleteBusy(true);
    setDeleteError(undefined);
    try {
      await plantingPlanAPI.delete(loadedPlan.id, editableOrigin);
      setDeleteOpen(false);
      setResult({ error: 'not-found' });
      onChanged();
      showGlobalSnackbar({ message: t('messages.deleted'), severity: 'success' });
      onBack();
    } catch (error) {
      setDeleteError(extractApiErrorMessage(error, t, t('errors.delete')));
    } finally {
      deleteLock.current = false;
      setDeleteBusy(false);
    }
  };

  const error = result && 'error' in result ? result.error : undefined;
  const unavailable = !isAuthLoading && (error === 'not-found' || planId === null || activeProjectId === null);

  return (
    <Stack spacing={{ xs: 1.5, sm: 3 }} sx={{ maxWidth: 1000, minWidth: 0, pb: 2 }}>
      <Box sx={{ ...detailHeaderRowSx, gap: 1.5 }}>
        <Box sx={detailHeaderTitleColumnSx}>
          {cropName && <Typography variant="overline" component="div">{t('details.title')}</Typography>}
          <Typography component="h1" variant="h4" ref={titleRef} tabIndex={-1} sx={detailHeaderTitleTextSx}>
            {cropName || t('details.title')}
          </Typography>
        </Box>
        <DetailPageActions overflowLabel={canDeletePlan ? t('common:actions.moreActions') : undefined}
          onOpenOverflow={event => setActionsAnchor(event.currentTarget)} primaryActions={[
          { label: onExpand ? t('common:actions.close') : t('details.back'),
            icon: onExpand ? <CloseIcon fontSize="small" /> : <ArrowBackIcon fontSize="small" />, onClick: onBack },
          ...(onExpand ? [{ label: t('details.expand'), icon: <OpenInFullIcon fontSize="small" />, onClick: onExpand }] : []),
        ]} />
      </Box>
      <Menu anchorEl={actionsAnchor} open={Boolean(actionsAnchor) && canDeletePlan}
        onClose={() => setActionsAnchor(null)}>
        <MenuItem disabled={hasDraft} onClick={() => {
          setActionsAnchor(null);
          setDeleteError(undefined);
          setDeleteOpen(true);
        }}>
          <DeleteOutlineIcon fontSize="small" sx={{ mr: 1 }} />{t('common:actions.delete')}
        </MenuItem>
      </Menu>
      <ConfirmationDialog open={deleteOpen && canDeletePlan} title={t('fields:graphical.cropLayout.deletePlan')}
        messageTypographyProps={{ component: 'div' }}
        message={<>{t('confirmDelete')}{deleteError && <Alert severity="error" sx={{ mt: 2 }}>{deleteError}</Alert>}</>}
        cancelLabel={t('common:actions.cancel')} confirmLabel={t('common:actions.delete')}
        cancelButtonProps={{ disabled: deleteBusy }} confirmButtonProps={{ color: 'error', disabled: deleteBusy }}
        onCancel={() => { if (!deleteBusy) setDeleteOpen(false); }} onConfirm={() => { void deletePlan(); }} />

      {missingProjectReason ? <ProjectRequiredState reason={missingProjectReason} /> :
        unavailable ? <Alert severity="info">{t('details.notFound')}</Alert> :
        error === 'load' ? <Alert severity="error" action={<LoadRetryButton onClick={() => {
          setResult(undefined);
          setAttempt(value => value + 1);
        }} />}>{t('errors.load')}</Alert> :
          !loadedPlan ? <CircularProgress size={28} aria-label={t('loadingPlans')} /> : <>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {loadedPlan.crop_available && loadedPlan.crop !== null && (
                <Button component={RouterLink} to={`/app/crops?cropId=${loadedPlan.crop}`}>{t('details.openCrop')}</Button>
              )}
              {loadedPlan.bed !== null && (
                <Button component={RouterLink} to={getEntityDetailPath('bed', loadedPlan.bed)}>{t(loadedPlan.historical_area ? 'hierarchy:removal.historicalArea' : 'details.openBed')}</Button>
              )}
              {loadedPlan.historical_area && !loadedPlan.bed && (loadedPlan.parcel || loadedPlan.site) && (
                <Button component={RouterLink} to={loadedPlan.parcel
                  ? getEntityDetailPath('field', loadedPlan.parcel) : getEntityDetailPath('location', loadedPlan.site!)}>
                  {t('hierarchy:removal.historicalArea')}
                </Button>
              )}
              {!loadedPlan.historical_area && activeProjectMembership && loadedPlan.layout_location_id && canPlaceCropLayout(loadedPlan, activeSeasonId) && (
                <Button component={RouterLink} to={cropLayoutGraphicPath(loadedPlan.id, loadedPlan.layout_location_id)}>
                  {t(isBedAreaPlan(loadedPlan) ? 'fields:graphical.cropLayout.editAction' : 'fields:graphical.cropLayout.place')}
                </Button>
              )}
              {!loadedPlan.historical_area && activeProjectMembership && loadedPlan.layout && canModifyCropLayout(loadedPlan, activeSeasonId) && (
                <>
                  <Button component={RouterLink} to={cropLayoutGraphicPath(loadedPlan.id, loadedPlan.layout_location_id)}>
                    {t('fields:graphical.cropLayout.editAction')}
                  </Button>
                  <Button onClick={() => setRemovingCropLayout(loadedPlan)}>{t('fields:graphical.cropLayout.remove')}</Button>
                </>
              )}
            </Stack>
            {removingCropLayout && removingCropLayout.id === loadedPlan.id && (
              <CropLayoutRemovalDialog plan={removingCropLayout} onCancel={() => setRemovingCropLayout(null)}
                onRemoved={(batchId, message) => {
                  setRemovingCropLayout(null);
                  afterLayoutChange(batchId, message);
                }} />
            )}
            {otherSeason && season && (
              <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                <Typography variant="body2" color="text.secondary">
                  {t(canEditDocumentation ? 'details.originReadOnlyWithDocs' : 'details.originReadOnly', { season: season.label })}
                </Typography>
                {context?.switchActiveSeason && <Button size="small" onClick={() => context.switchActiveSeason?.(season.id)}>
                  {t(loadedPlan.carried_over ? 'carriedOver.openOrigin' : 'details.openSeason')}
                </Button>}
              </Stack>
            )}
            {contextRows.length > 0 && <DetailSection title={t('details.context')} outlined>
              <Box component="dl" sx={{ display: 'grid', m: 0, gap: { xs: 0.5, sm: 1.5 },
                gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' } }}>
                {contextRows.map(row => <Box key={row.label} sx={{ display: 'grid', columnGap: 1,
                  gridTemplateColumns: { xs: 'minmax(0, 1fr) minmax(0, 1.2fr)', sm: '1fr' } }}>
                  <Typography component="dt" variant="body2" color="text.secondary">{row.label}</Typography>
                  <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>{row.value}</Typography>
                </Box>)}
              </Box>
            </DetailSection>}
            {activeProjectId && activeProjectMembership && !loadedPlan.historical_area && loadedPlan.bed
              && loadedPlan.layout && !loadedPlan.layout.procedural && loadedPlan.layout.angle_deg === undefined
              && canModifyCropLayout(loadedPlan, activeSeasonId) ? (
              <PlacedPlanRows key={`${loadedPlan.id}:${loadedPlan.updated_at}`} plan={loadedPlan} projectId={activeProjectId}
                onDirtyChange={setRowsDirty} onSaved={afterLayoutChange} />
            ) : (
              <PlantingPlanRows projectId={activeProjectId} key={`rows:${loadedPlan.id}`} plan={loadedPlan}
                editable={canEditPlan && Boolean(activeProjectMembership) && !loadedPlan.historical_area && !loadedPlan.carried_over} locale={locale}
                sourceSeasonId={editableOrigin} demandField={demandField} onCloseDemandField={clearDemandField}
                onDirtyChange={setRowsDirty} onSaved={() => {
                  setAttempt(value => value + 1);
                  onChanged();
                }} />
            )}
            {isIndividualPlacement(loadedPlan) && loadedPlan.parcel_location_id && (
              <DetailSection title={t('fields:individualPlants.title')} outlined>
                <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
                  <Typography>{t('fields:individualPlants.count', {
                    count: loadedPlan.plants_count ?? 0,
                    formatted: formatLocalizedNumber(loadedPlan.plants_count ?? 0, locale),
                  })}</Typography>
                  {Boolean(loadedPlan.pending_plants_count) && <Typography>{t('fields:individualPlants.pendingCount', {
                    count: loadedPlan.pending_plants_count ?? 0,
                    formatted: formatLocalizedNumber(loadedPlan.pending_plants_count ?? 0, locale),
                  })}</Typography>}
                  <SiteSuitabilityHints findings={loadedPlan.site_suitability_findings} scope={planPlacementParent(loadedPlan)?.kind} />
                  {!loadedPlan.historical_area && <Button component={RouterLink}
                    to={individualPlantGraphicPath(loadedPlan.id, loadedPlan.parcel_location_id)}>
                    {t('fields:individualPlants.openGraphic')}
                  </Button>}
                </Stack>
              </DetailSection>
            )}
            {loadedPlan.previous_season_reference && <PreviousSeasonReference
              reference={loadedPlan.previous_season_reference} activeSeasonId={context?.activeSeason?.id}
              switchSeason={context?.switchActiveSeason} />}
            <PerennialPlanDates key={loadedPlan.id} plan={loadedPlan} editable={canEditPlan} sourceSeasonId={editableOrigin}
              onDirtyChange={setClearingDateDirty} onSaved={updated => {
                setResult(current => current && 'plan' in current
                  ? { ...current, plan: { ...current.plan, clearing_date: updated.clearing_date,
                    occupancy_end_date: updated.occupancy_end_date,
                    clearing_date_review: updated.clearing_date_review } } : current);
                setHarvestYear(undefined);
                setAttempt(value => value + 1);
                onChanged();
              }} />
            <PlantingPlanExecutionDates plan={loadedPlan} group="planting" editable={canEditPlan} sourceSeasonId={editableOrigin}
              onDirtyChange={setPlantingDatesDirty}
              onSaved={dates => {
                const { seasonal_harvest, harvest_actual_occurrences, ...actualDates } = dates;
                setResult(current => current && 'plan' in current
                  ? { ...current, plan: { ...current.plan, ...actualDates,
                    ...(current.recordSeasonId === activeSeasonId ? { seasonal_harvest, harvest_actual_occurrences } : {}) } } : current);
                setHarvestYear(undefined);
                setAttempt(value => value + 1);
                onChanged();
              }} />
            {(canEditDocumentation || loadedPlan.notes?.trim() || hasPhotos) && (
              <DetailSection title={t('details.notesAndPhotos')} outlined>
                <Stack spacing={1.5} sx={{ alignItems: 'flex-start', minWidth: 0, overflowWrap: 'anywhere' }}>
                  {loadedPlan.notes?.trim() && <RichTextViewer value={loadedPlan.notes} />}
                  {attachments && attachments.length > 0 && <Box sx={{
                    display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(84px, 1fr))', gap: 1, width: '100%',
                  }}>
                    {attachments.map(attachment => {
                      const src = attachment.image_url || attachment.image;
                      return <Link key={attachment.id} href={src} target="_blank" rel="noopener noreferrer">
                        <Box component="img" src={src} alt={attachment.caption || t('common:notesDrawer.attachmentAlt')}
                          loading="lazy" sx={{ width: '100%', height: 84, objectFit: 'cover', borderRadius: 1 }} />
                      </Link>;
                    })}
                  </Box>}
                  {attachmentLoadFailed && <Alert severity="error" action={<LoadRetryButton onClick={() => {
                    setAttachmentLoadFailed(false);
                    setAttachmentRevision(value => value + 1);
                  }} />}>{t('details.photosLoadFailed')}</Alert>}
                  {canEditDocumentation && <Button onClick={() => {
                    setDraft(loadedPlan.notes ?? '');
                    setSaveError(undefined);
                    setEditorOpen(true);
                  }}>
                    {loadedPlan.notes?.trim() || (attachments?.length ?? loadedPlan.note_attachment_count ?? 0) > 0
                      ? t('details.editNotesAndPhotos') : t('details.addNoteOrPhoto')}
                  </Button>}
                </Stack>
              </DetailSection>
            )}
            <DetailSection title={t('details.seasonalRecords')} outlined>
              <Stack spacing={2}>
                {recordSeasonOptions.length > 1 && recordSeasonId !== undefined ? (
                  <TextField id={recordSeasonControlId} select size="small" label={t('details.recordSeason')}
                    value={recordSeasonId} slotProps={{ select: { native: true } }}
                    helperText={recordSeason && formatSeasonPeriod(recordSeason.start_date, recordSeason.end_date)}
                    disabled={datesDirty || harvestWindowDirty || plannedHarvestDirty}
                    onChange={event => { setRecordLoadError(undefined); setSelectedRecordSeasonId(Number(event.target.value)); }}
                    sx={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
                    {recordSeasonOptions.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </TextField>
                ) : recordSeason && <Typography variant="body2" color="text.secondary">
                  {recordSeason.label} · {formatSeasonPeriod(recordSeason.start_date, recordSeason.end_date)}
                </Typography>}
                {recordLoadError === recordSeasonId && recordLoadError !== undefined ? (
                  <Alert severity="error" action={<LoadRetryButton onClick={() => {
                    setRecordLoadError(undefined);
                    setAttempt(value => value + 1);
                  }} />}>{t('errors.load')}</Alert>
                ) : !recordReady ? <CircularProgress size={24} aria-label={t('loadingPlans')} /> : <>
                  {harvestEntries.map((occurrence, index) => {
                    const year = occurrence?.year ?? null;
                    const showObserved = observedYear === undefined ? index === 0 : year === observedYear;
                    return <PlantingPlanExecutionDates key={`harvest-dates:${recordScope}:${year}`} plan={loadedPlan} group="harvest"
                      sourceSeasonId={editableOrigin} season={recordSeason} occurrence={occurrence}
                      showOccurrenceYear={harvestEntries.length > 1}
                      observedFirstHarvest={showObserved ? observedHarvest : undefined}
                      note={index === 0 && loadedPlan.missing_growth_duration_type
                        ? t(`growthDurationNote.${loadedPlan.missing_growth_duration_type}`) : undefined}
                      editable={Boolean(occurrence && recordSeason) || harvestDatesEditable}
                      onDirtyChange={dirty => setDirtyHarvestYears(current => {
                        const next = new Set(current);
                        if (dirty) next.add(year);
                        else next.delete(year);
                        return next;
                      })}
                      onSaved={dates => {
                        setResult(current => current && 'plan' in current && current.recordSeasonId === recordSeasonId
                          ? { ...current, plan: { ...current.plan, ...dates } } : current);
                        setAttempt(value => value + 1);
                        onChanged();
                      }}>
                      {index === 0 && harvestDatesEditable && loadedPlan.crop && loadedPlan.planting_date
                        && !isPerennialPlan(loadedPlan) ? (
                          <PlannedHarvestDates plan={loadedPlan} sourceSeasonId={editableOrigin}
                            onDirtyChange={setPlannedHarvestDirty} onSaved={updated => {
                            setResult(current => current && 'plan' in current
                              ? { ...current, plan: { ...current.plan, harvest_date: updated.harvest_date,
                                harvest_end_date: updated.harvest_end_date,
                                harvest_date_is_explicit: updated.harvest_date_is_explicit,
                                harvest_end_date_is_explicit: updated.harvest_end_date_is_explicit,
                                occupancy_end_date: updated.occupancy_end_date } } : current);
                            setAttempt(value => value + 1);
                            onChanged();
                          }} />
                        ) : null}
                    </PlantingPlanExecutionDates>;
                  })}
                  <DetailSection title={t('harvests:title')}>
                    {(expectedHarvestText || expectedHarvestBlockers) && (
                      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}
                        data-testid="expected-harvest-detail">
                        <Typography component="span" variant="body2" color="text.secondary" sx={{ fontWeight: 600 }}>
                          {t('harvests:expectedColumn')}
                        </Typography>
                        <Typography component="span" variant="body2"
                          color={expectedHarvestBlockers ? 'text.secondary' : 'text.primary'}>
                          {expectedHarvestText ?? `— · ${expectedHarvestBlockers}`}
                        </Typography>
                      </Stack>
                    )}
                    <HarvestRecords key={recordScope} scope={recordScope} planId={loadedPlan.id} recordSeasonId={recordSeasonId}
                      initialDate={recordDate} planTotals={loadedPlan.actual_harvest}
                      plan={getPlanHarvestUnavailableReason(
                        loadedPlan, recordSeason, loadedPlan.crop_available, { requireGrowingArea: false },
                      ) === null
                        && loadedPlan.crop !== null ? {
                        id: loadedPlan.id, crop: loadedPlan.crop, cropLabel: cropName,
                        label: buildPlanRecordDetailsLabel({
                          areaLabel: loadedPlan.bed_name || loadedPlan.parcel_name || loadedPlan.site_name,
                          seasonLabel: season?.label,
                          plantingDate: loadedPlan.planting_date,
                        }),
                      } : undefined}
                      onChanged={() => { setAttempt(value => value + 1); onChanged(); }} />
                  </DetailSection>
                  <CropLosses key={recordScope} planId={loadedPlan.id} recordSeasonId={recordSeasonId}
                    onChanged={onChanged} initialDate={resolvePlanLossInitialDate(loadedPlan, recordSeason)} />
                  {activeProjectId !== null && <PlantingPlanTasks key={`tasks:${recordScope}`} plan={loadedPlan}
                    projectId={activeProjectId} recordSeasonId={recordSeasonId}
                    editableSeasonLabel={tasksEditable ? recordSeason?.label : undefined} />}
                </>}
              </Stack>
            </DetailSection>
            {loadedPlan.harvest_windows_by_year && recordReady && <PerennialHarvestWindows sourceSeasonId={editableOrigin}
              key={`harvest-windows:${recordScope}`} planId={loadedPlan.id}
              page={loadedPlan.harvest_windows_by_year} season={recordSeason} onPageChange={setHarvestYear}
              editable={canEditPlan} onDirtyChange={setHarvestWindowDirty} onSaved={(_, year) => {
                setHarvestYear(year);
                setAttempt(value => value + 1);
                onChanged();
              }} />}
            <NotesDrawer open={editorOpen} title={t('details.notesAndPhotos')} value={draft} onChange={setDraft}
              onSave={saveNotes} onClose={() => setEditorOpen(false)} hasUnsavedChanges={hasUnsavedNotes}
              loading={saving} noteId={loadedPlan.id} saveError={saveError}
              onAttachmentsChanged={() => {
                setAttachmentRevision(value => value + 1);
                setAttempt(value => value + 1);
                onChanged();
              }} />
          </>}
    </Stack>
  );
}
