import { useId, useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';

import { cropAPI } from '../api/api';
import type { Crop, CropGrowingMethod, EffectiveCropTimingWindow } from '../api/types';
import { cropGrowthDuration } from './growthDurations';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { useTranslation } from '../i18n';
import { CropDetailList, CropDetailRowMenu } from './CropDetailList';
import { TimingWindowYearBar } from './CropTimingWindowsDetail';
import { GrowingMethodDialog } from './GrowingMethodDialog';
import { formatDistance, formatNumber } from './cropDetailFormatters';
import {
  CULTIVATION_TYPE_LABEL_KEYS,
  MAX_GROWING_METHODS,
  applyGrowingMethodChange,
  duplicateGrowingMethod,
  emptyGrowingMethod,
  growingMethodWindowKinds,
  methodCultivationTypes,
  offeredGrowingMethods,
  toGrowingMethodPayload,
  type GrowingMethodChange,
} from './growingMethods';
import { effectiveCropPlanningType } from './planningType';
import { perennialAnnualHarvestYearSegments, type KindWindows } from './timingWindowKinds';
import {
  computedHarvestYearSegments,
  formatTimingWindowEnvironmentGroup,
  methodTimingWindows,
  timingWindowEnvironmentGroups,
  windowsOfKind,
} from './timingWindows';
import { getEffectiveCropValue } from './varietyValueSource';
import { useMeasurements } from '../hooks/useMeasurements';

const VALUE_FIELDS = [
  ['growth_duration_days', 'crops:growingMethods.values.growth', 'days'],
  ['harvest_duration_days', 'crops:growingMethods.values.harvest', 'days'],
  ['propagation_duration_days', 'crops:growingMethods.values.propagation', 'days'],
  ['distance_within_row_cm', 'crops:detail.fields.distanceWithinRow', 'centimeters'],
  ['row_spacing_cm', 'crops:detail.fields.rowSpacing', 'centimeters'],
] as const;

const factsSx = { display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.25, minWidth: 0 } as const;

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
      <Box component="span" sx={{ color: 'text.secondary' }}>{label}</Box>{` ${value}`}
    </Typography>
  );
}

/** The method's windows per kind it plans with, the crop's where it has none of a kind. */
function methodKinds(crop: Crop, method: CropGrowingMethod): KindWindows[] {
  const cropWindows: EffectiveCropTimingWindow[] = crop.effective_timing_windows
    ?? (crop.timing_windows ?? []).map((window) => ({ ...window, inherited: false }));
  const own = method.timing_windows.map((window) => ({ ...window, inherited: false }));
  const windows = methodTimingWindows(cropWindows, own);
  const isPerennial = effectiveCropPlanningType(crop) === 'perennial';
  return growingMethodWindowKinds(method.cultivation_type)
    .filter((kind) => kind !== 'harvest' || !isPerennial)
    .map((kind) => ({ kind, windows: windowsOfKind(windows, kind), inherited: false }))
    .filter((entry) => entry.windows.length > 0);
}

function MethodSummary({ crop, method }: { crop: Crop; method: CropGrowingMethod }) {
  const { t } = useTranslation(['crops', 'common', 'hierarchy']);
  const measurements = useMeasurements();
  const kinds = methodKinds(crop, method);
  const year = new Date().getFullYear();
  const annualHarvest = perennialAnnualHarvestYearSegments(crop, year);
  const hasHarvestLane = annualHarvest.length > 0 || kinds.some(({ kind }) => kind === 'harvest');
  const harvest = hasHarvestLane ? [] : computedHarvestYearSegments(
    kinds.flatMap(({ windows }) => windows),
    {
      growthDurationDays: {
        direct_sowing: method.growth_duration_days ?? cropGrowthDuration(crop, 'direct_sowing').days,
        pre_cultivation: method.growth_duration_days ?? cropGrowthDuration(crop, 'pre_cultivation').days,
      },
      harvestDurationDays: method.harvest_duration_days ?? getEffectiveCropValue(crop, 'harvest_duration_days'),
      propagationDurationDays: method.propagation_duration_days ?? getEffectiveCropValue(crop, 'propagation_duration_days'),
    },
    year,
  );
  const values = VALUE_FIELDS.filter(([field]) => method[field] != null);
  return (
    <>
      {values.length > 0 ? (
        <Box sx={factsSx}>
          {values.map(([field, labelKey, unit]) => (
            <Fact key={field} label={t(labelKey)}
              value={unit === 'days'
                ? `${formatNumber(method[field], t)} ${t('crops:detail.units.days')}`
                : `${formatDistance(method[field], t, measurements)} ${measurements.unit('smallLength')}`} />
          ))}
        </Box>
      ) : null}
      {kinds.length > 0 ? (
        <Box sx={{ ...factsSx, mb: 0.5 }}>
          {kinds.map(({ kind, windows }) => (
            <Fact key={kind} label={t(`crops:timingWindows.categoryHeadings.${kind}`)}
              value={timingWindowEnvironmentGroups(windows)
                .map((group) => formatTimingWindowEnvironmentGroup(group.environment, group.windows, t)).join(' · ')} />
          ))}
        </Box>
      ) : null}
      {kinds.length > 0 || annualHarvest.length > 0 ? (
        <TimingWindowYearBar kinds={kinds} harvest={harvest} annualHarvest={annualHarvest} year={year} />
      ) : null}
    </>
  );
}

interface CropGrowingMethodsSectionProps {
  crop: Crop;
  /** Receives the saved crop; without it the section is read-only. */
  onSaved?: (crop: Crop) => void;
}

/**
 * The crop page's growing methods (#2912, #3096): one compact entry per method
 * with its own year bar, managed one at a time. A linked Sorte shows its
 * Kultur's read-only. Every change is applied to the list as stored now.
 */
export function CropGrowingMethodsSection({ crop, onSaved }: CropGrowingMethodsSectionProps) {
  const { t } = useTranslation(['crops', 'common']);
  const titleId = useId();
  const addButton = useRef<HTMLButtonElement | null>(null);
  const [editing, setEditing] = useState<CropGrowingMethod | null>(null);
  const [deleting, setDeleting] = useState<CropGrowingMethod | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);

  const methods = offeredGrowingMethods(crop);
  const isVariety = Boolean((crop.variety ?? '').trim());
  const editable = Boolean(onSaved) && crop.id !== undefined && !isVariety;
  if (methods.length === 0 && !editable) return null;

  const change = async (request: GrowingMethodChange): Promise<void> => {
    if (lock.current || crop.id === undefined) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const latest = (await cropAPI.get(crop.id)).data;
      const next = applyGrowingMethodChange(latest.growing_methods ?? [], request);
      // Already gone: show the crop as it is now.
      onSaved?.(next
        ? (await cropAPI.updateGrowingMethods(crop.id, next.methods.map((method) => toGrowingMethodPayload(method)))).data
        : latest);
      if (request.type === 'delete') {
        setDeleting(null);
        addButton.current?.focus();
      }
    } catch {
      setError(t(request.type === 'delete' ? 'crops:growingMethods.deleteError' : 'crops:growingMethods.saveError'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const entryActions = (method: CropGrowingMethod, index: number) => {
    const { name } = method;
    const id = method.id;
    if (id == null) return [];
    return [
      { key: 'duplicate', label: t('common:actions.duplicate'), ariaLabel: t('crops:growingMethods.duplicateNamed', { name }),
        icon: <ContentCopyIcon fontSize="small" />, disabled: methods.length >= MAX_GROWING_METHODS,
        onClick: () => setEditing(duplicateGrowingMethod(method, methods, t)) },
      { key: 'up', label: t('crops:growingMethods.up'), ariaLabel: t('crops:growingMethods.moveUp', { name }),
        icon: <ArrowUpwardIcon fontSize="small" />, disabled: index === 0,
        onClick: () => { void change({ type: 'move', id, to: 'up' }); } },
      { key: 'down', label: t('crops:growingMethods.down'), ariaLabel: t('crops:growingMethods.moveDown', { name }),
        icon: <ArrowDownwardIcon fontSize="small" />, disabled: index === methods.length - 1,
        onClick: () => { void change({ type: 'move', id, to: 'down' }); } },
      { key: 'delete', label: t('common:actions.delete'), ariaLabel: t('crops:growingMethods.deleteNamed', { name }),
        icon: <DeleteOutlineIcon fontSize="small" />, destructive: true,
        onClick: () => { setError(''); setDeleting(method); } },
    ];
  };

  return (
    <Box component="section" aria-labelledby={titleId} sx={{ mb: 3 }} data-testid="crop-growing-methods-detail">
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, mb: 1 }}>
        <Typography id={titleId} variant="h6">{t('crops:growingMethods.sectionTitle')}</Typography>
        {editable && methods.length < MAX_GROWING_METHODS ? (
          <Button variant="outlined" startIcon={<AddIcon />} ref={addButton} disabled={busy} sx={{ ml: 'auto' }}
            onClick={() => setEditing(emptyGrowingMethod(methodCultivationTypes(crop)[0]))}>
            {t('crops:growingMethods.add')}
          </Button>
        ) : null}
      </Stack>
      {!editable && isVariety ? (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{t('crops:growingMethods.inheritedHint')}</Typography>
      ) : null}
      {error && !deleting ? <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert> : null}
      {methods.length === 0 ? (
        <Typography variant="body2" color="text.secondary">{t('crops:growingMethods.empty')}</Typography>
      ) : (
        <CropDetailList>
          {methods.map((method, index) => (
            <Box component="li" key={method.id ?? index} sx={{ py: 1, minWidth: 0 }} data-testid="crop-growing-method-detail">
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, minHeight: 44 }}>
                <Typography variant="subtitle1" component="h4" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  {`${method.name} `}
                  <Typography component="span" variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                    {`· ${t(CULTIVATION_TYPE_LABEL_KEYS[method.cultivation_type])}`}
                  </Typography>
                </Typography>
                {editable ? (
                  <>
                    {/* Icon only on phones, so the method's name keeps the row. */}
                    <Button size="small" disabled={busy} sx={{ flexShrink: 0, minHeight: 44, minWidth: 44, gap: 1 }}
                      aria-label={t('crops:growingMethods.editNamed', { name: method.name })} onClick={() => setEditing(method)}>
                      <EditOutlinedIcon fontSize="small" />
                      <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{t('common:actions.edit')}</Box>
                    </Button>
                    <CropDetailRowMenu name={method.name} disabled={busy} actions={entryActions(method, index)} />
                  </>
                ) : null}
              </Box>
              <MethodSummary crop={crop} method={method} />
            </Box>
          ))}
        </CropDetailList>
      )}
      {editing && onSaved ? (
        <GrowingMethodDialog crop={crop} method={editing} onClose={() => setEditing(null)}
          onSaved={(saved) => { onSaved(saved); setEditing(null); }} />
      ) : null}
      <ConfirmationDialog open={Boolean(deleting)} title={t('crops:growingMethods.deleteTitle')}
        message={<>
          {t('crops:growingMethods.deleteConfirm', { name: deleting?.name ?? '' })}
          {error ? <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert> : null}
        </>}
        messageTypographyProps={{ component: 'div' }} cancelLabel={t('common:actions.cancel')} confirmLabel={t('common:actions.delete')}
        onCancel={() => { if (!busy) { setDeleting(null); setError(''); } }}
        onConfirm={() => { if (deleting?.id != null) void change({ type: 'delete', id: deleting.id }); }}
        cancelButtonProps={{ disabled: busy }} confirmButtonProps={{ disabled: busy, color: 'error' }} />
    </Box>
  );
}
