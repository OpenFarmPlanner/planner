import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import axios from 'axios';
import useEventCallback from '@mui/utils/useEventCallback';
import { growingAreaGeometryAPI } from '../../../api/api';
import { explainGraphicSaveError } from '../../../api/errors';
import type {
  GeometryChangeAction,
  GeometryChangePreview,
  GeometryChangeRequest,
  GeometryFactsPayload,
  GeometryFinding,
  GeometryLaterSeasonBlock,
  GeometryPreviewRequired,
  GrowingAreaKind,
  SuggestedSeason,
} from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { formatCalendarDate } from '../../../utils/dateFormat';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import { useMeasurements } from '../../../hooks/useMeasurements';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';
import { ConfirmationDialog } from '../../feedback/ConfirmationDialog';
import { announceGeometryChange, type GeometryChangeResult } from './geometryChangeBridge';
import { AffectedPlanList } from './AffectedPlanList';
import { PlanShorteningOffer } from './PlanShorteningOffer';
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';
import { useBedLengthFeedback } from './useBedLengthFeedback';

const VISIBLE_CONFLICTS = 5;
const STALE_CODES = new Set(['geometry_preview_stale', 'geometry_version_changed']);
const PLAN_CONFLICTS = new Set([
  'geometry_capacity_exceeded', 'geometry_positions_outside', 'geometry_layouts_outside', 'geometry_physical_use',
]);
const POSITION_CONFLICTS: Record<string, string> = {
  graphic_area_child_position_required: 'fields:graphical.draft.positionRequired',
  graphic_area_move_layout_overlap: 'fields:graphical.moveSelection.layoutOverlap',
  graphic_area_move_layout_unmeasured: 'fields:individualPlants.geometryUnknown',
};
const GEOMETRY_DOMAIN_ERROR_CODES = new Set([
  'geometry_version_exists_on_date',
  'geometry_not_recorded_at_date',
  'geometry_area_retired',
  'geometry_version_changed',
  'geometry_preview_stale',
  'geometry_change_blocked',
  'geometry_request_changed',
  'geometry_season_required',
  'geometry_undo_done',
  'geometry_undo_changed',
  'geometry_undo_blocked',
  'not_found',
]);
const NON_RETRYABLE_DOMAIN_CODES = new Set([
  'not_found',
  'geometry_area_retired',
  'geometry_request_changed',
]);
const LATER_SEASON_ERROR_KEYS: Record<string, string> = {
  geometry_not_recorded_at_date: 'hierarchy:geometryChange.errors.geometry_not_recorded_at_date',
  geometry_area_retired: 'hierarchy:geometryChange.errors.geometry_area_retired',
  geometry_version_exists_on_date: 'hierarchy:geometryChange.errors.geometry_version_exists_on_date',
};
const BLOCKED_PLANS_KEYS: Record<GrowingAreaKind, string> = {
  bed: 'hierarchy:geometryChange.blockedByPlans.bed',
  field: 'hierarchy:geometryChange.blockedByPlans.field',
  location: 'hierarchy:geometryChange.blockedByPlans.location',
};
const BLOCKED_TASKS_KEYS: Record<GrowingAreaKind, string> = {
  bed: 'hierarchy:geometryChange.blockedByTasks.bed',
  field: 'hierarchy:geometryChange.blockedByTasks.field',
  location: 'hierarchy:geometryChange.blockedByTasks.location',
};
const CREATE_NEXT_SEASON_KEYS: Record<GrowingAreaKind, string> = {
  bed: 'hierarchy:geometryChange.createNextSeason.bed',
  field: 'hierarchy:geometryChange.createNextSeason.field',
  location: 'hierarchy:geometryChange.createNextSeason.location',
};
type MeasurementAction = Exclude<GeometryChangeAction, 'retirement'>;
type GeometryProblem = { message: string; retryable: boolean };

function changeRequest(
  request: GeometryPreviewRequired, action: MeasurementAction, season: number | null,
): GeometryChangeRequest {
  const { proposed } = request;
  const body: GeometryChangeRequest = {
    kind: request.kind, id: request.id, action,
    length_m: proposed.length_m, width_m: proposed.width_m,
    ...(request.graphic_position_edit && { graphic_position_edit: true }),
    ...(request.graphic_resize && { graphic_resize: request.graphic_resize }),
  };
  if (proposed.measurement_basis === 'declared_area') body.area_sqm = proposed.area_sqm;
  if (request.kind !== 'location') body.parent_id = proposed.parent_id;
  if (action === 'physical_change') body.season = season;
  else Object.assign(body, { version_id: request.version_id, revision: request.revision });
  return body;
}

function errorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const code: unknown = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

/** Continues the editor's Save through the checked preview and confirmation. */
export function GeometryChangeDialog({ request, onDone, canCorrectMeasurements = true, canUndo = false }: {
  request: GeometryPreviewRequired;
  onDone: (result: GeometryChangeResult) => void;
  canCorrectMeasurements?: boolean;
  canUndo?: boolean;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common', 'fields']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const measurements = useMeasurements();
  const { locale } = measurements;
  const { describeBeds, reportBeds } = useBedLengthFeedback(canUndo);
  const initialAction: MeasurementAction = request.measurement_action ?? (
    request.season && request.previous.parent_id === request.proposed.parent_id ? 'physical_change' : 'correction'
  );
  const initialSetup = Boolean(request.graphic_resize?.initial_setup);
  const [load, setLoad] = useState<{
    action: MeasurementAction;
    season: SuggestedSeason | null;
    automatic: boolean;
  }>({ action: initialAction, season: null, automatic: initialAction === 'physical_change' || initialSetup });
  const action = load.action;
  const laterSeason = load.season;
  const [reviewRequired, setReviewRequired] = useState(initialAction === 'correction');
  const [preview, setPreview] = useState<GeometryChangePreview | null>(null);
  const [problem, setProblem] = useState<GeometryProblem | null>(null);
  const [suggested, setSuggested] = useState<SuggestedSeason | null>(null);
  const [busy, setBusy] = useState(true);
  const loadId = useRef(0);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusTitleOnTransition = useRef(false);
  const reportStaleDraft = useEventCallback((error: unknown) => onDone({ failure: error }));

  const measured = useCallback((value: number, kind: 'length' | 'area') => (
    measurements.number(value, kind, { maximumFractionDigits: 2 })
  ), [measurements]);
  const date = useCallback((value: string) => formatCalendarDate(value, { language }), [language]);
  const facts = useCallback((value: GeometryFactsPayload) => {
    const area = value.area_sqm === null ? t('hierarchy:geometryChange.unknownArea')
      : t('hierarchy:geometryChange.area', {
        area: measured(value.area_sqm, 'area'), unit: measurements.unit('area'),
      });
    if (value.length_m === null || value.width_m === null) return area;
    return t('hierarchy:geometryChange.dimensions', {
      length: measured(value.length_m, 'length'), width: measured(value.width_m, 'length'),
      unit: measurements.unit('length'), area,
    });
  }, [measured, measurements, t]);
  const finding = useCallback((item: GeometryFinding) => t(
    POSITION_CONFLICTS[item.code]
    ?? LATER_SEASON_ERROR_KEYS[item.code]
    ?? `hierarchy:geometryChange.findings.${item.code}`, {
      used: measured(Number(item.used_area_sqm ?? 0), 'area'), area: measured(Number(item.area_sqm ?? 0), 'area'),
      children: measured(Number(item.children_area_sqm ?? 0), 'area'),
      limit: measured(Number(item.limit ?? 0), 'area'),
      unit: measurements.unit('area'),
      date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
      defaultValue: t('hierarchy:geometryChange.findings.fallback'),
    },
  ), [date, measured, measurements, t]);
  const describeProblem = useCallback((error: unknown, phase: 'preview' | 'commit'): GeometryProblem => {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    const code = errorCode(error);
    if (code && Object.hasOwn(POSITION_CONFLICTS, code)) {
      return { message: t(POSITION_CONFLICTS[code]), retryable: false };
    }
    if (code && GEOMETRY_DOMAIN_ERROR_CODES.has(code) && (status === 400 || status === 409 || code === 'not_found')) {
      return {
        message: t(`hierarchy:geometryChange.errors.${code}`),
        retryable: !NON_RETRYABLE_DOMAIN_CODES.has(code),
      };
    }
    const explained = explainGraphicSaveError(error, t, {
      fallback: phase === 'commit'
        ? t('fields:graphical.dimensions.saveError')
        : t('hierarchy:geometryChange.errors.generic'),
      unconfirmedFallback: phase === 'commit'
        ? t('fields:graphical.dimensions.saveUnconfirmed')
        : t('hierarchy:geometryChange.errors.generic'),
      operation: 'area_save',
    });
    return { message: explained.message, retryable: explained.retryable };
  }, [t]);

  const reload = (
    nextAction: MeasurementAction,
    season: SuggestedSeason | null = null,
    notice: GeometryProblem | null = null,
    moveFocusToTitle = false,
  ) => {
    if (moveFocusToTitle) focusTitleOnTransition.current = true;
    setReviewRequired(true);
    loadId.current += 1;
    setSuggested(null);
    setBusy(true);
    setPreview(null);
    setProblem(notice);
    setLoad({ action: nextAction, season, automatic: false });
  };

  const commit = async (
    proposal: GeometryChangePreview,
    committedAction: MeasurementAction,
    season: SuggestedSeason | null,
    token: string | null = proposal.token,
  ) => {
    if (!token) return;
    setBusy(true);
    setProblem(null);
    try {
      const { data } = await growingAreaGeometryAPI.confirm(token, crypto.randomUUID());
      const message = committedAction === 'physical_change'
        ? t('hierarchy:geometryChange.savedFromSeason', {
          date: date(proposal.effective_from), proposed: facts(proposal.proposed) })
        : initialSetup ? t('fields:graphical.dimensions.saved', { name: request.name })
          : t('hierarchy:geometryChange.savedCorrection');
      const beds = proposal.bed_lengths;
      const shownByGraphic = announceGeometryChange(data, request.graphic_resize?.view_season,
        beds ? `${message} ${describeBeds(beds, 'saved')}` : undefined);
      if (beds && typeof data.batch_id === 'number') {
        if (!shownByGraphic) reportBeds(beds, data.batch_id, message, !request.graphic_resize);
      } else showGlobalSnackbar({ severity: 'success', message });
      onDone(season ? 'later_season' : true);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'geometry_edit_stale') {
        reportStaleDraft(error);
        return;
      }
      if (code && STALE_CODES.has(code)) {
        reload(committedAction, season, { message: t('hierarchy:geometryChange.errors.refreshed'), retryable: true },
          token !== proposal.token);
        return;
      }
      setBusy(false);
      setReviewRequired(true);
      setProblem(describeProblem(error, 'commit'));
    }
  };

  const loadPreview = useEventCallback(async (
    nextAction: MeasurementAction, season: SuggestedSeason | null, automatic: boolean,
  ) => {
    const id = ++loadId.current;
    try {
      const { data } = await growingAreaGeometryAPI.preview(
        changeRequest(request, nextAction, season?.id ?? request.season),
      );
      if (id !== loadId.current) return;
      if (automatic && data.can_confirm && data.token
        && data.warnings.every(item => item.code === 'geometry_later_version_kept')) {
        await commit(data, nextAction, season);
        return;
      }
      setPreview(data);
      setReviewRequired(true);
    } catch (error) {
      if (id !== loadId.current) return;
      const code = errorCode(error);
      if (code === 'geometry_edit_stale') reportStaleDraft(error);
      else {
        setProblem(describeProblem(error, 'preview'));
        if (axios.isAxiosError<{ suggested_season?: SuggestedSeason }>(error)) {
          setSuggested(error.response?.data?.suggested_season ?? null);
        }
        setReviewRequired(true);
      }
    } finally {
      if (id === loadId.current) setBusy(false);
    }
  });

  useEffect(() => {
    void loadPreview(load.action, load.season, load.automatic);
    return () => { loadId.current += 1; };
  }, [load, loadPreview]);

  useEffect(() => {
    if (!focusTitleOnTransition.current || !reviewRequired) return;
    focusTitleOnTransition.current = false;
    titleRef.current?.focus();
  }, [load, reviewRequired]);

  const plans = preview?.affected_plans;
  const planShortening = preview?.plan_shortening;
  // The offer already names the plans that no longer fit their bed.
  const conflicts = preview?.conflicts.filter(item => !planShortening || item.bed_id === undefined) ?? [];
  const hiddenConflicts = Math.max(0, conflicts.length - VISIBLE_CONFLICTS);
  const previous = preview?.previous ?? request.previous;
  const proposed = preview?.proposed ?? request.proposed;
  const isPhysicalUseBlocked = Boolean(
    action === 'physical_change'
    && preview?.conflicts.some(item => item.code === 'geometry_physical_use'),
  );
  const seasonLabel = laterSeason?.label ?? preview?.season?.label ?? request.season_label ?? '';
  const blockingPlans = preview?.physical_use?.plans ?? plans;
  const blockedByTasksOnly = preview?.physical_use?.source === 'tasks';
  const canOfferCorrection = Boolean(
    isPhysicalUseBlocked
    && canCorrectMeasurements
    && request.correction_available !== false
    && request.version_id,
  );
  const hasPlanConflict = action === 'physical_change' && preview?.conflicts.some(
    item => PLAN_CONFLICTS.has(item.code),
  );
  const summary = useMemo(() => t('hierarchy:geometryChange.summary', {
    previous: facts(previous), proposed: facts(proposed),
  }), [facts, previous, proposed, t]);
  const title = action === 'correction'
    ? t('hierarchy:geometryChange.correction')
    : isPhysicalUseBlocked
      ? seasonLabel
        ? t('hierarchy:geometryChange.blockedTitle', { name: request.name ?? '', season: seasonLabel })
        : t('hierarchy:geometryChange.blockedTitleFallback', { name: request.name ?? '' })
      : t('hierarchy:geometryChange.title', { name: request.name ?? '' });

  const renderLaterSeasonBlock = (block: GeometryLaterSeasonBlock | null | undefined) => {
    if (!block) {
      return <Typography variant="body2">{t('hierarchy:geometryChange.noLaterSeason')}</Typography>;
    }
    if (block.reason === 'no_later_season') {
      return <Typography variant="body2">{t(CREATE_NEXT_SEASON_KEYS[request.kind])}</Typography>;
    }
    if (block.reason === 'continuing_cultivation') {
      const visible = block.plans.slice(0, 5);
      const remaining = block.plan_count - visible.length;
      return (
        <Stack spacing={0.5}>
          {visible.map(plan => (
            <Typography variant="body2" key={plan.id} sx={{ overflowWrap: 'anywhere' }}>
              {t(
                plan.is_perennial
                  ? 'hierarchy:geometryChange.continuingCultivationPerennial'
                  : 'hierarchy:geometryChange.continuingCultivation',
                { plan: plan.label },
              )}
            </Typography>
          ))}
          {remaining > 0 && (
            <Typography variant="body2">
              {t('hierarchy:removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}
            </Typography>
          )}
        </Stack>
      );
    }
    if (block.reason === 'conflict') {
      return (
        <Stack spacing={0.5}>
          {block.conflicts.map(conflict => (
            <Typography variant="body2" key={conflict.code}>
              {t('hierarchy:geometryChange.laterSeasonConflict', {
                season: block.season.label,
                reason: finding(conflict),
              })}
            </Typography>
          ))}
        </Stack>
      );
    }
    return (
      <Typography variant="body2">
        {t(
          block.source === 'tasks'
            ? 'hierarchy:geometryChange.laterSeasonUsedByTasks'
            : 'hierarchy:geometryChange.laterSeasonUsedByPlans',
          { season: block.season.label },
        )}
      </Typography>
    );
  };

  if (!reviewRequired) return null;

  return (
    <ConfirmationDialog open title={title} titleRef={titleRef} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        <Typography variant="body2">{summary}</Typography>
        {preview?.bed_lengths && (
          <Typography variant="body2">{describeBeds(preview.bed_lengths, 'pending')}</Typography>
        )}
        {action === 'correction' && preview && (
          <Typography variant="body2">{preview.target_version.origin === 'legacy_observation'
            ? t('hierarchy:geometryChange.correctionLegacyHint')
            : preview.interval_end
              ? t('hierarchy:geometryChange.correctionPeriod', {
                start: date(preview.effective_from), end: date(preview.interval_end),
              })
              : t('hierarchy:geometryChange.correctionHint', { date: date(preview.effective_from) })}
          </Typography>
        )}
        {laterSeason && preview && !isPhysicalUseBlocked && <Typography variant="body2">
          {t('hierarchy:geometryChange.physicalChangeHint', { date: date(preview.effective_from) })}
        </Typography>}
        <Box aria-live="polite">
          {busy && !preview && <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <CircularProgress size={16} />
            <Typography variant="body2">{t('hierarchy:geometryChange.checking')}</Typography>
          </Stack>}
          {preview && isPhysicalUseBlocked && <Stack spacing={1.5}>
            <Alert severity="error" sx={{ '& .MuiAlert-message': { flexGrow: 1, minWidth: 0 } }}>
              {blockedByTasksOnly ? (
                t(BLOCKED_TASKS_KEYS[request.kind], { season: seasonLabel })
              ) : (
                <Stack spacing={0.5}>
                  <Typography variant="body2">
                    {blockingPlans && blockingPlans.count > 0
                      ? t(BLOCKED_PLANS_KEYS[request.kind], { season: seasonLabel })
                      : t('hierarchy:geometryChange.findings.geometry_physical_use')}
                  </Typography>
                  {blockingPlans && blockingPlans.count > 0 && (
                    <AffectedPlanList plans={blockingPlans} linked locale={locale} />
                  )}
                </Stack>
              )}
            </Alert>
            {preview.suggested_season ? (
              <SuggestedSeasonAlert season={preview.suggested_season} formatDate={date}
                disabled={busy} onChoose={season => reload('physical_change', season, null, true)} />
            ) : renderLaterSeasonBlock(preview.later_season_block)}
            <Button size="small" sx={{ alignSelf: 'flex-start' }}
              disabled={busy} onClick={() => reload('physical_change', laterSeason)}>
              {t('hierarchy:removal.recheck')}
            </Button>
            {canOfferCorrection && (
              <Stack spacing={1} sx={{ p: 1.5, borderRadius: 1, border: 1, borderColor: 'divider' }}>
                <Typography variant="body2">{t('hierarchy:geometryChange.correctionOfferHint')}</Typography>
                <Button variant="outlined" size="small" sx={{ alignSelf: 'flex-start' }}
                  disabled={busy} onClick={() => reload('correction', null, null, true)}>
                  {t('hierarchy:geometryChange.correction')}
                </Button>
              </Stack>
            )}
          </Stack>}
          {preview && !isPhysicalUseBlocked && <Stack spacing={1}>
            {plans && plans.count > 0 && <Typography variant="body2">{t('hierarchy:geometryChange.affectedPlans', {
              count: plans.count, formatted: formatLocalizedNumber(plans.count, locale) })}</Typography>}
            {conflicts.slice(0, VISIBLE_CONFLICTS).map(item => (
              <Alert severity="error" key={`c-${item.code}-${String(item.bed_id ?? '')}`}
                sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', minWidth: 0 } }}>
                {typeof item.bed_name === 'string'
                  ? t('hierarchy:geometryChange.beds.finding', { name: item.bed_name, reason: finding(item) })
                  : finding(item)}
              </Alert>
            ))}
            {hiddenConflicts > 0 && <Typography variant="body2">{t('hierarchy:removal.more', {
              count: hiddenConflicts, formatted: formatLocalizedNumber(hiddenConflicts, locale) })}</Typography>}
            {planShortening && <PlanShorteningOffer offer={planShortening} disabled={busy}
              withParcel={request.kind === 'field'}
              onAccept={() => void commit(preview, action, laterSeason, planShortening.token)} />}
            {preview.warnings.map(item => <Alert severity="warning" key={`w-${item.code}`}>{finding(item)}</Alert>)}
            {plans && !planShortening && <AffectedPlanList plans={plans} linked={hasPlanConflict} locale={locale} />}
            {hasPlanConflict && <Button size="small" sx={{ alignSelf: 'flex-start' }}
              disabled={busy} onClick={() => reload(action, laterSeason)}>{t('hierarchy:removal.recheck')}</Button>}
            {preview.suggested_season && <SuggestedSeasonAlert season={preview.suggested_season}
              formatDate={date} disabled={busy} onChoose={season => reload('physical_change', season, null, true)} />}
          </Stack>}
          {!preview && problem?.retryable && (
            <Button size="small" sx={{ alignSelf: 'flex-start', mt: 1 }}
              disabled={busy} onClick={() => reload(action, laterSeason)}>
              {t('hierarchy:removal.recheck')}
            </Button>
          )}
          {problem && (
            <Alert severity="error" sx={{ mt: 1, '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
              {problem.message}
            </Alert>
          )}
          {suggested && <SuggestedSeasonAlert season={suggested}
            formatDate={date} disabled={busy} onChoose={season => reload('physical_change', season, null, true)} />}
        </Box>
      </Stack>}
      cancelLabel={t(isPhysicalUseBlocked ? 'common:actions.close' : 'common:actions.cancel')}
      confirmLabel={t('hierarchy:geometryChange.confirm')}
      hideConfirm={isPhysicalUseBlocked}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{
        color: 'primary',
        disabled: busy || !preview?.can_confirm || problem?.retryable === false,
        sx: { whiteSpace: 'nowrap' },
      }}
      onCancel={() => { if (!busy || !preview) onDone(false); }}
      onConfirm={() => { if (preview) void commit(preview, action, laterSeason); }} />
  );
}
