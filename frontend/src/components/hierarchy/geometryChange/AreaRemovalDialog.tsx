import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import axios from 'axios';
import { growingAreaRemovalAPI } from '../../../api/api';
import type {
  AreaRemovalPreview, AreaRemovalReceipt, AreaRemovalTarget, GeometryFinding, GrowingAreaKind,
  SuggestedSeason,
} from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { formatSeasonDate } from '../../../seasons/formatSeasonDate';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../../utils/numberLocalization';
import { ConfirmationDialog } from '../../feedback/ConfirmationDialog';
import { AffectedPlanList } from './AffectedPlanList';
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';

const LISTED_TARGETS = 8;
const RESOLVABLE_DEPENDENCIES = new Set(['geometry_retirement_plans', 'geometry_retirement_pending_tasks']);
const LATER_SEASON_CONFLICTS = new Set([
  ...RESOLVABLE_DEPENDENCIES, 'geometry_retirement_uncertain_use', 'geometry_retirement_recorded_use',
]);

export interface AreaRemovalRequest {
  kind: GrowingAreaKind;
  targets: ReadonlyArray<{ id: number; name: string }>;
  season?: number | null;
  onUndone?: () => void | Promise<void>;
}

function errorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const code: unknown = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

/**
 * Removes one or several areas of one kind in one checked step (#1637): the
 * server decides per area whether it is deleted (unused) or retired from the
 * season (used), and the whole set is confirmed or refused together.
 */
export function AreaRemovalDialog({ request, onDone }: {
  request: AreaRemovalRequest;
  onDone: (receipt: AreaRemovalReceipt | null) => void;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common']);
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [preview, setPreview] = useState<AreaRemovalPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [seasonId, setSeasonId] = useState(request.season ?? null);
  const loaded = useRef(false);
  const number = useCallback((value: number) => formatLocalizedNumber(value, locale), [locale]);
  const date = useCallback((value: string) => formatSeasonDate(value, locale), [locale]);
  const failure = useCallback((error: unknown) => t(`geometryChange.errors.${errorCode(error) ?? 'generic'}`, {
    defaultValue: t('geometryChange.errors.generic'),
  }), [t]);

  const load = useCallback(async (season: number | null, updateNotice: string | null = null) => {
    setSeasonId(season);
    setPreview(null);
    setProblem(null);
    setNotice(updateNotice);
    setBusy(true);
    try {
      const { data } = await growingAreaRemovalAPI.preview({
        kind: request.kind, ids: request.targets.map(target => target.id),
        ...(season !== null && { season }),
      });
      setSeasonId(data.season);
      setPreview(data);
    } catch (error) {
      setProblem(failure(error));
    } finally {
      setBusy(false);
    }
  }, [failure, request]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void load(request.season ?? null);
  }, [load, request.season]);

  // Checks the whole set again from a later season; the page's season stays as it is.
  const chooseSeason = (season: SuggestedSeason) => {
    void load(season.id);
  };

  const finding = (item: GeometryFinding) => {
    const text = t(`removal.findings.${item.code}`, {
        count: Number(item.count ?? 0), formatted: number(Number(item.count ?? 0)),
        date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
        defaultValue: t(`geometryChange.errors.${item.code}`, { defaultValue: t('geometryChange.findings.fallback') }),
      });
    return request.targets.length > 1 && typeof item.area_name === 'string' ? `${item.area_name} · ${text}` : text;
  };
  const outcome = (target: AreaRemovalTarget) => {
    const inside = (target.descendants.field ?? 0) + (target.descendants.bed ?? 0) + (target.descendants.total ?? 0);
    const values = { count: inside, formatted: number(inside), season: preview?.season_label ?? '' };
    if (target.outcome === 'retire') {
      return target.effective_from ? t(inside ? 'removal.retiredWithInside' : 'removal.retired', values) : '';
    }
    return t(inside ? 'removal.deletedWithInside' : 'removal.deleted', values);
  };

  const confirm = async () => {
    if (!preview?.token) return;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const { data } = await growingAreaRemovalAPI.confirm(preview.token, crypto.randomUUID());
      onDone(data);
    } catch (error) {
      if (errorCode(error) === 'geometry_preview_stale') {
        void load(seasonId, t('removal.rechecked'));
        return;
      }
      setBusy(false);
      setProblem(failure(error));
    }
  };

  const single = request.targets.length === 1;
  const title = single ? t('removal.title', { name: request.targets[0].name })
    : t('removal.titleMany', { count: request.targets.length, formatted: number(request.targets.length) });
  const targets = preview?.targets ?? [];
  const shownTargets = targets.slice(0, LISTED_TARGETS);
  const hidden = targets.length - LISTED_TARGETS;
  const hasSeasonalRemoval = targets.some(target => target.outcome === 'retire' && target.effective_from);
  const hasResolvableDependencies = preview?.conflicts.some(item => RESOLVABLE_DEPENDENCIES.has(item.code));
  const needsLaterSeason = !preview?.suggested_season && preview?.conflicts.some(
    item => LATER_SEASON_CONFLICTS.has(item.code),
  );
  return (
    <ConfirmationDialog open title={title} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        {busy && !preview && <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={16} />
          <Typography variant="body2">{t('geometryChange.checking')}</Typography>
        </Stack>}
        {single ? targets[0] && <Typography variant="body2">{outcome(targets[0])}</Typography>
          : targets.length > 0 && <Box component="ul" aria-label={title} sx={{ m: 0, pl: 2.5 }}>
          {shownTargets.map(target => (
            <Typography component="li" variant="body2" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>
              {outcome(target) && ` · ${outcome(target)}`}
            </Typography>
          ))}
          {hidden > 0 && <Typography component="li" variant="body2">
            {t('removal.more', { count: hidden, formatted: number(hidden) })}</Typography>}
        </Box>}
        {hasSeasonalRemoval && <Typography variant="body2">{t('removal.explanation')}</Typography>}
        {preview?.conflicts.map((item, index) => (
          <Alert severity="error" key={`${item.code}-${String(item.area_id ?? index)}`}>
            {finding(item)}
            {item.tasks && <Box component="ul" sx={{ my: 0.5, pl: 2.5 }}>
              {item.tasks.slice(0, 5).map(task => <li key={task.id}>{task.title}</li>)}
            </Box>}
          </Alert>
        ))}
        {shownTargets.map(target => target.affected_plans && (
          <AffectedPlanList key={target.id} plans={target.affected_plans} locale={locale}
            linked={target.conflicts.some(item => item.code === 'geometry_retirement_plans')} />
        ))}
        {hasResolvableDependencies && <Button size="small" sx={{ alignSelf: 'flex-start' }}
          disabled={busy} onClick={() => { void load(seasonId); }}>{t('removal.recheck')}</Button>}
        {preview?.suggested_season && !preview.can_confirm && <SuggestedSeasonAlert
          season={preview.suggested_season} formatDate={date} disabled={busy} onChoose={chooseSeason} />}
        {needsLaterSeason && <Typography variant="body2">{t('removal.noLaterSeason')}</Typography>}
        {notice && <Alert severity="info">{notice}</Alert>}
        {problem && <Alert severity="error">{problem}</Alert>}
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('removal.confirm')}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{ color: 'error', disabled: busy || !preview?.can_confirm, sx: { whiteSpace: 'nowrap' } }}
      onCancel={() => { if (!busy || !preview) onDone(null); }}
      onConfirm={() => { void confirm(); }} />
  );
}
