import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, FormControlLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material';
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
  'geometry_capacity_exceeded', 'geometry_positions_outside', 'geometry_layouts_outside',
]);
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

/** Offers a physical change from the selected season or a correction for a used area (#1634). */
export function GeometryChangeDialog({ request, onDone }: {
  request: GeometryPreviewRequired;
  onDone: (result: GeometryChangeResult) => void;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common', 'fields']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const locale = resolveLocaleFromLanguage(language);
  const canChangeFromSeason = request.physical_change_available ?? Boolean(
    request.season && request.season_start && request.version_effective_from
    && request.season_start > request.version_effective_from,
  );
  const initialAction: MeasurementAction = canChangeFromSeason ? 'physical_change' : 'correction';
  const [action, setAction] = useState<MeasurementAction>(initialAction);
  const [laterSeason, setLaterSeason] = useState<SuggestedSeason | null>(null);
  const choice = useRef<{ action: MeasurementAction; season: number | null }>({
    action: initialAction, season: request.season,
  });
  const [preview, setPreview] = useState<GeometryChangePreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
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
  const finding = useCallback((item: GeometryFinding) => t(`hierarchy:geometryChange.findings.${item.code}`, {
    used: number(Number(item.used_area_sqm ?? 0)), area: number(Number(item.area_sqm ?? 0)),
    children: number(Number(item.children_area_sqm ?? 0)),
    date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
    defaultValue: t('hierarchy:geometryChange.findings.fallback'),
  }), [date, number, t]);
  const errorMessage = useCallback((code: string | null) => {
    if (code === 'graphic_position_locked') return t('fields:graphical.positionLock.blocked');
    if (code === 'graphic_descendant_position_locked') return t('fields:graphical.positionLock.descendantsBlocked');
    return t(`hierarchy:geometryChange.errors.${code ?? 'generic'}`, {
      defaultValue: t('hierarchy:geometryChange.errors.generic'),
    });
  }, [t]);

  const fetchPreview = useCallback(async (nextAction: MeasurementAction, season: number | null) => {
    const id = ++loadId.current;
    try {
      const { data } = await growingAreaGeometryAPI.preview(changeRequest(request, nextAction, season));
      if (id === loadId.current) setPreview(data);
    } catch (error) {
      if (id === loadId.current) {
        const code = errorCode(error);
        if (code === 'geometry_edit_stale') reportStaleDraft(error);
        else setProblem(errorMessage(code));
      }
    } finally {
      if (id === loadId.current) setBusy(false);
    }
  }, [request, errorMessage, reportStaleDraft]);

  const reload = (
    nextAction: MeasurementAction, season: SuggestedSeason | null = null, notice: string | null = null,
  ) => {
    choice.current = { action: nextAction, season: season?.id ?? request.season };
    setAction(nextAction);
    setLaterSeason(season);
    setBusy(true);
    setPreview(null);
    setProblem(notice);
    void fetchPreview(nextAction, choice.current.season);
  };

  useEffect(() => { void fetchPreview(choice.current.action, choice.current.season); }, [fetchPreview]);

  const confirm = async () => {
    if (!preview?.token) return;
    setBusy(true);
    setProblem(null);
    try {
      const { data } = await growingAreaGeometryAPI.confirm(preview.token, crypto.randomUUID());
      announceGeometryChange(data);
      showGlobalSnackbar({
        severity: 'success',
        message: action === 'physical_change'
          ? t('hierarchy:geometryChange.savedFromSeason', {
            date: date(preview.effective_from), proposed: facts(preview.proposed) })
          : t('hierarchy:geometryChange.savedCorrection'),
      });
      onDone(action === 'physical_change' && laterSeason ? 'later_season' : true);
    } catch (error) {
      const code = errorCode(error);
      setBusy(false);
      if (code === 'geometry_edit_stale') {
        reportStaleDraft(error);
        return;
      }
      if (code && STALE_CODES.has(code)) {
        reload(action, laterSeason, t('hierarchy:geometryChange.errors.refreshed'));
        return;
      }
      setProblem(errorMessage(code));
    }
  };

  const fromDate = request.version_effective_from ? date(request.version_effective_from) : '';
  const plans = preview?.affected_plans;
  const previous = preview?.previous ?? request.previous;
  const proposed = preview?.proposed ?? request.proposed;
  const seasonStart = laterSeason?.start_date ?? request.season_start;
  const hasPlanConflict = action === 'physical_change' && preview?.conflicts.some(
    item => PLAN_CONFLICTS.has(item.code),
  );
  const summary = useMemo(() => t('hierarchy:geometryChange.summary', {
    previous: facts(previous), proposed: facts(proposed),
  }), [facts, previous, proposed, t]);
  const title = t('hierarchy:geometryChange.title', { name: request.name ?? '' });

  return (
    <ConfirmationDialog open title={title} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        <Typography variant="body2">{summary}</Typography>
        <RadioGroup value={action} aria-label={title}
          onChange={event => reload(event.target.value as MeasurementAction)}>
          <FormControlLabel value="physical_change" disabled={!canChangeFromSeason || busy} control={<Radio />} label={<Stack>
            <Typography variant="body2">{t('hierarchy:geometryChange.physicalChange', {
              season: laterSeason?.label ?? request.season_label ?? '' })}</Typography>
            <Typography variant="caption" color="text.secondary">{canChangeFromSeason
              ? t('hierarchy:geometryChange.physicalChangeHint', {
                date: seasonStart ? date(seasonStart) : '' })
              : t('hierarchy:geometryChange.physicalChangeUnavailable')}</Typography>
          </Stack>} />
          <FormControlLabel value="correction" disabled={busy} control={<Radio />} label={<Stack>
            <Typography variant="body2">{t('hierarchy:geometryChange.correction')}</Typography>
            <Typography variant="caption" color="text.secondary">
              {t('hierarchy:geometryChange.correctionHint', { date: fromDate })}</Typography>
          </Stack>} />
        </RadioGroup>
        <Box aria-live="polite">
          {busy && !preview && <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <CircularProgress size={16} />
            <Typography variant="body2">{t('hierarchy:geometryChange.checking')}</Typography>
          </Stack>}
          {preview && <Stack spacing={1}>
            <Typography variant="body2">{t('hierarchy:geometryChange.affectedPlans', {
              count: plans?.count ?? 0, formatted: number(plans?.count ?? 0) })}</Typography>
            {preview.conflicts.map(item => <Alert severity="error" key={`c-${item.code}`}>{finding(item)}</Alert>)}
            {preview.warnings.map(item => <Alert severity="warning" key={`w-${item.code}`}>{finding(item)}</Alert>)}
            {plans && <AffectedPlanList plans={plans} linked={hasPlanConflict} locale={locale} />}
            {hasPlanConflict && <Button size="small" sx={{ alignSelf: 'flex-start' }}
              disabled={busy} onClick={() => reload(action, laterSeason)}>{t('hierarchy:removal.recheck')}</Button>}
            {preview.suggested_season && <SuggestedSeasonAlert season={preview.suggested_season}
              formatDate={date} disabled={busy} onChoose={season => reload('physical_change', season)} />}
            {!preview.suggested_season && preview.conflicts.some(item => item.code === 'geometry_physical_use')
              && <Typography variant="body2">{t('hierarchy:geometryChange.noLaterSeason')}</Typography>}
          </Stack>}
          {problem && <Alert severity="error" sx={{ mt: 1 }}>{problem}</Alert>}
        </Box>
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('hierarchy:geometryChange.confirm')}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{ color: 'primary', disabled: busy || !preview?.can_confirm, sx: { whiteSpace: 'nowrap' } }}
      onCancel={() => { if (!busy || !preview) onDone(false); }}
      onConfirm={() => { void confirm(); }} />
  );
}
