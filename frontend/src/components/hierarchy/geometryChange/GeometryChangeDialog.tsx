import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import axios from 'axios';
import useEventCallback from '@mui/utils/useEventCallback';
import { growingAreaGeometryAPI } from '../../../api/api';
import type {
  GeometryChangeAction,
  GeometryChangePreview,
  GeometryChangeRequest,
  GeometryFactsPayload,
  GeometryFinding,
  GeometryPreviewRequired,
  SuggestedSeason,
} from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { formatSeasonDate } from '../../../seasons/formatSeasonDate';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../../utils/numberLocalization';
import { ConfirmationDialog } from '../../feedback/ConfirmationDialog';
import { announceGeometryChange, type GeometryChangeResult } from './geometryChangeBridge';
import { AffectedPlanList } from './AffectedPlanList';
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';

const STALE_CODES = new Set(['geometry_preview_stale', 'geometry_version_changed']);
const PLAN_CONFLICTS = new Set([
  'geometry_capacity_exceeded', 'geometry_positions_outside', 'geometry_layouts_outside', 'geometry_physical_use',
]);
const POSITION_CONFLICTS: Record<string, string> = {
  graphic_area_child_position_required: 'fields:graphical.draft.positionRequired',
  graphic_area_move_layout_overlap: 'fields:graphical.moveSelection.layoutOverlap',
  graphic_area_move_layout_unmeasured: 'fields:individualPlants.geometryUnknown',
};
type MeasurementAction = Exclude<GeometryChangeAction, 'retirement'>;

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
export function GeometryChangeDialog({ request, onDone }: {
  request: GeometryPreviewRequired;
  onDone: (result: GeometryChangeResult) => void;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common', 'fields']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const locale = resolveLocaleFromLanguage(language);
  const action: MeasurementAction = request.measurement_action ?? (
    request.season && request.previous.parent_id === request.proposed.parent_id ? 'physical_change' : 'correction'
  );
  const initialSetup = Boolean(request.graphic_resize?.initial_setup);
  const [load, setLoad] = useState<{ season: SuggestedSeason | null; automatic: boolean }>(
    { season: null, automatic: action === 'physical_change' || initialSetup },
  );
  const laterSeason = load.season;
  const [reviewRequired, setReviewRequired] = useState(action === 'correction');
  const [preview, setPreview] = useState<GeometryChangePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<SuggestedSeason | null>(null);
  const [busy, setBusy] = useState(true);
  const loadId = useRef(0);
  const reportStaleDraft = useEventCallback((error: unknown) => onDone({ failure: error }));

  const number = useCallback(
    (value: number) => formatLocalizedNumber(value, locale, { maximumFractionDigits: 2 }), [locale],
  );
  const date = useCallback((value: string) => formatSeasonDate(value, locale), [locale]);
  const facts = useCallback((value: GeometryFactsPayload) => {
    const area = value.area_sqm === null ? t('hierarchy:geometryChange.unknownArea')
      : t('hierarchy:geometryChange.area', { area: number(value.area_sqm) });
    if (value.length_m === null || value.width_m === null) return area;
    return t('hierarchy:geometryChange.dimensions', {
      length: number(value.length_m), width: number(value.width_m), area,
    });
  }, [number, t]);
  const finding = useCallback((item: GeometryFinding) => t(POSITION_CONFLICTS[item.code]
    ?? `hierarchy:geometryChange.findings.${item.code}`, {
    used: number(Number(item.used_area_sqm ?? 0)), area: number(Number(item.area_sqm ?? 0)),
    children: number(Number(item.children_area_sqm ?? 0)),
    limit: number(Number(item.limit ?? 0)),
    date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
    defaultValue: t('hierarchy:geometryChange.findings.fallback'),
  }), [date, number, t]);
  const errorMessage = useCallback((code: string | null) => {
    return t(POSITION_CONFLICTS[code ?? ''] ?? `hierarchy:geometryChange.errors.${code ?? 'generic'}`, {
      defaultValue: t('hierarchy:geometryChange.errors.generic'),
    });
  }, [t]);

  const reload = (season: SuggestedSeason | null = null, notice: string | null = null) => {
    setReviewRequired(true);
    loadId.current += 1;
    setSuggested(null);
    setBusy(true);
    setPreview(null);
    setProblem(notice);
    setLoad({ season, automatic: false });
  };

  const commit = async (proposal: GeometryChangePreview, season: SuggestedSeason | null) => {
    if (!proposal.token) return;
    setBusy(true);
    setProblem(null);
    try {
      const { data } = await growingAreaGeometryAPI.confirm(proposal.token, crypto.randomUUID());
      announceGeometryChange(data, request.graphic_resize?.view_season);
      showGlobalSnackbar({
        severity: 'success',
        message: action === 'physical_change'
          ? t('hierarchy:geometryChange.savedFromSeason', {
            date: date(proposal.effective_from), proposed: facts(proposal.proposed) })
          : initialSetup ? t('fields:graphical.dimensions.saved', { name: request.name })
            : t('hierarchy:geometryChange.savedCorrection'),
      });
      onDone(season ? 'later_season' : true);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'geometry_edit_stale') {
        reportStaleDraft(error);
        return;
      }
      if (code && STALE_CODES.has(code)) {
        reload(season, t('hierarchy:geometryChange.errors.refreshed'));
        return;
      }
      setBusy(false);
      setReviewRequired(true);
      setProblem(errorMessage(code));
    }
  };

  const loadPreview = useEventCallback(async (season: SuggestedSeason | null, automatic: boolean) => {
    const id = ++loadId.current;
    try {
      const { data } = await growingAreaGeometryAPI.preview(changeRequest(request, action, season?.id ?? request.season));
      if (id !== loadId.current) return;
      if (automatic && data.can_confirm && data.token
        && data.warnings.every(item => item.code === 'geometry_later_version_kept')) {
        await commit(data, season);
        return;
      }
      setPreview(data);
      setReviewRequired(true);
    } catch (error) {
      if (id !== loadId.current) return;
      const code = errorCode(error);
      if (code === 'geometry_edit_stale') reportStaleDraft(error);
      else {
        setProblem(errorMessage(code));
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
    void loadPreview(load.season, load.automatic);
    return () => { loadId.current += 1; };
  }, [load, loadPreview]);

  const plans = preview?.affected_plans;
  const previous = preview?.previous ?? request.previous;
  const proposed = preview?.proposed ?? request.proposed;
  const hasPlanConflict = action === 'physical_change' && preview?.conflicts.some(
    item => PLAN_CONFLICTS.has(item.code),
  );
  const summary = useMemo(() => t('hierarchy:geometryChange.summary', {
    previous: facts(previous), proposed: facts(proposed),
  }), [facts, previous, proposed, t]);
  const title = action === 'correction'
    ? t('hierarchy:geometryChange.correction')
    : t('hierarchy:geometryChange.title', { name: request.name ?? '' });
  if (!reviewRequired) return null;

  return (
    <ConfirmationDialog open title={title} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        <Typography variant="body2">{summary}</Typography>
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
        {laterSeason && preview && <Typography variant="body2">
          {t('hierarchy:geometryChange.physicalChangeHint', { date: date(preview.effective_from) })}
        </Typography>}
        <Box aria-live="polite">
          {busy && !preview && <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <CircularProgress size={16} />
            <Typography variant="body2">{t('hierarchy:geometryChange.checking')}</Typography>
          </Stack>}
          {preview && <Stack spacing={1}>
            {plans && plans.count > 0 && <Typography variant="body2">{t('hierarchy:geometryChange.affectedPlans', {
              count: plans.count, formatted: number(plans.count) })}</Typography>}
            {preview.conflicts.map(item => <Alert severity="error" key={`c-${item.code}`}>{finding(item)}</Alert>)}
            {preview.warnings.map(item => <Alert severity="warning" key={`w-${item.code}`}>{finding(item)}</Alert>)}
            {plans && <AffectedPlanList plans={plans} linked={hasPlanConflict} locale={locale} />}
            {hasPlanConflict && <Button size="small" sx={{ alignSelf: 'flex-start' }}
              disabled={busy} onClick={() => reload(laterSeason)}>{t('hierarchy:removal.recheck')}</Button>}
            {preview.suggested_season && <SuggestedSeasonAlert season={preview.suggested_season}
              formatDate={date} disabled={busy} onChoose={season => reload(season)} />}
            {!preview.suggested_season && preview.conflicts.some(item => item.code === 'geometry_physical_use')
              && <Typography variant="body2">{t('hierarchy:geometryChange.noLaterSeason')}</Typography>}
          </Stack>}
          {problem && <Alert severity="error" sx={{ mt: 1 }}>{problem}</Alert>}
          {suggested && <SuggestedSeasonAlert season={suggested}
            formatDate={date} disabled={busy} onChoose={season => reload(season)} />}
        </Box>
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('hierarchy:geometryChange.confirm')}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{ color: 'primary', disabled: busy || !preview?.can_confirm, sx: { whiteSpace: 'nowrap' } }}
      onCancel={() => { if (!busy || !preview) onDone(false); }}
      onConfirm={() => { if (preview) void commit(preview, laterSeason); }} />
  );
}
