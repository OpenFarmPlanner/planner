import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, CircularProgress, Stack, Typography } from '@mui/material';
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
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';

const LISTED_TARGETS = 8;

export interface AreaRemovalRequest {
  kind: GrowingAreaKind;
  targets: ReadonlyArray<{ id: number; name: string }>;
  season?: number | null;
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
  const [busy, setBusy] = useState(true);
  const loaded = useRef(false);
  const number = useCallback((value: number) => formatLocalizedNumber(value, locale), [locale]);
  const date = useCallback((value: string) => formatSeasonDate(value, locale), [locale]);
  const failure = useCallback((error: unknown) => t(`geometryChange.errors.${errorCode(error) ?? 'generic'}`, {
    defaultValue: t('geometryChange.errors.generic'),
  }), [t]);

  const load = useCallback((season: number | null) => {
    growingAreaRemovalAPI.preview({
      kind: request.kind, ids: request.targets.map(target => target.id), season,
    }).then(({ data }) => setPreview(data), error => setProblem(failure(error)))
      .finally(() => setBusy(false));
  }, [failure, request]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    load(request.season ?? null);
  }, [load, request.season]);

  // Checks the whole set again from a later season; the page's season stays as it is.
  const chooseSeason = (season: SuggestedSeason) => {
    setPreview(null);
    setProblem(null);
    setBusy(true);
    load(season.id);
  };

  const finding = (item: GeometryFinding) => {
    const text = item.code === 'area_last_location' ? t('removal.findings.area_last_location')
      : t(`retirement.findings.${item.code}`, {
        count: Number(item.count ?? 0), formatted: number(Number(item.count ?? 0)),
        date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
        defaultValue: t(`geometryChange.errors.${item.code}`, { defaultValue: t('geometryChange.findings.fallback') }),
      });
    return request.targets.length > 1 && typeof item.area_name === 'string' ? `${item.area_name}: ${text}` : text;
  };
  const outcome = (target: AreaRemovalTarget) => {
    const inside = (target.descendants.field ?? 0) + (target.descendants.bed ?? 0) + (target.descendants.total ?? 0);
    const values = { count: inside, formatted: number(inside), date: target.effective_from ? date(target.effective_from) : '' };
    if (target.outcome === 'retire') return t(inside ? 'removal.retiredWithInside' : 'removal.retired', values);
    return t(inside ? 'removal.deletedWithInside' : 'removal.deleted', values);
  };

  const confirm = async () => {
    if (!preview?.token) return;
    setBusy(true);
    try {
      const { data } = await growingAreaRemovalAPI.confirm(preview.token, crypto.randomUUID());
      onDone(data);
    } catch (error) {
      setBusy(false);
      setProblem(failure(error));
    }
  };

  const single = request.targets.length === 1;
  const title = single ? t('removal.title', { name: request.targets[0].name })
    : t('removal.titleMany', { count: request.targets.length, formatted: number(request.targets.length) });
  const targets = preview?.targets ?? [];
  const hidden = targets.length - LISTED_TARGETS;
  return (
    <ConfirmationDialog open title={title} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        <Typography variant="body2">{t('removal.explanation')}</Typography>
        {busy && !preview && <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={16} />
          <Typography variant="body2">{t('geometryChange.checking')}</Typography>
        </Stack>}
        {targets.length > 0 && <Box component="ul" aria-label={title} sx={{ m: 0, pl: 2.5 }}>
          {targets.slice(0, LISTED_TARGETS).map(target => (
            <Typography component="li" variant="body2" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>{` · ${outcome(target)}`}
            </Typography>
          ))}
          {hidden > 0 && <Typography component="li" variant="body2">
            {t('removal.more', { count: hidden, formatted: number(hidden) })}</Typography>}
        </Box>}
        {preview?.conflicts.map((item, index) => (
          <Alert severity="error" key={`${item.code}-${String(item.area_id ?? index)}`}>{finding(item)}</Alert>
        ))}
        {preview?.suggested_season && !preview.can_confirm && <SuggestedSeasonAlert
          season={preview.suggested_season} formatDate={date} disabled={busy} onChoose={chooseSeason} />}
        {problem && <Alert severity="error">{problem}</Alert>}
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('removal.confirm')}
      confirmButtonProps={{ color: 'error', disabled: busy || !preview?.can_confirm, sx: { whiteSpace: 'nowrap' } }}
      onCancel={() => onDone(null)} onConfirm={() => { void confirm(); }} />
  );
}
