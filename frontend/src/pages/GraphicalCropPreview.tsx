import type { Arrangement, ArrangementReason } from '../planting-plans/automaticBedLayouts';
import { useId, type ReactNode } from 'react';
import { Alert, Box, Button, List, ListItem, ListItemButton, Stack, Typography } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import LoadRetryButton from '../components/LoadRetryButton';
import { useTranslation } from '../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import {
  bedCropDisplayName, bedCropPhaseLabel, type BedCultivationEntry, type BedCultivationPlan, type CropReference,
  type PlantingLabel,
} from './graphicalCultivation';
import { formatCropInterval, formatCropOccupation, formatCropReference } from './graphicalCropTimeLabels';
import type { BedCapacityNotice } from './useBedCapacityNotices';

const ARRANGEMENT_REASON_KEYS: Record<ArrangementReason, string> = {
  capacity: 'graphical.cropLayout.notArranged',
  fragmented: 'graphical.cropLayout.fragmented',
  missing: 'graphical.cropLayout.missing',
};

export interface CropPreviewData {
  reference: CropReference;
  entries: readonly BedCultivationEntry[];
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  arrangements?: ReadonlyMap<number, Arrangement>;
  placePlans?: ReadonlySet<number>;
  onPlacePlan?: (id: number) => void;
  /** Plans with a placed layout in the bed: their rows select that layout. */
  positionedPlans?: ReadonlySet<number>;
  /** Placed layouts outside the crop period that are still shown for their tasks. */
  outsidePeriodLayouts?: readonly BedCultivationPlan[];
  onSelectLayout?: (id: number) => void;
  /** The bed's planting names, with a plan number where two would otherwise look alike. */
  labels?: ReadonlyMap<number, PlantingLabel>;
  /** The bed's one capacity summary (#2313); plantings never repeat it. */
  capacity?: BedCapacityNotice;
}

/** A proposal, or a planting the automatic layout could not arrange although its inputs are complete. */
const hasEditableArrangement = (arrangement: Arrangement | undefined) =>
  Boolean(arrangement && ('layout' in arrangement || arrangement.reason !== 'missing'));

/** The selected bed's plantings (#2124): crop first, then each date with its role. */
export function GraphicalCropPreview({
  reference, entries, loading, failed, refresh, arrangements, placePlans, onPlacePlan, positionedPlans, outsidePeriodLayouts,
  onSelectLayout, labels, capacity,
}: CropPreviewData) {
  const { t, i18n } = useTranslation(['fields', 'common', 'ganttChart']);
  const headingId = useId();
  const locale = resolveSeasonDateLocale(i18n);
  const dateText = (date: string) => formatSeasonDate(date, locale);
  const interval = (start: string, end: string) => formatCropInterval(start, end, locale, t);
  const referenceText = [t('graphical.display.date'), reference.kind === 'range' ? t('graphical.display.dateRange') : null,
    formatCropReference(reference, locale, t)].filter(Boolean).join(' · ');
  const occupation = (plan: BedCultivationPlan) => {
    const period = formatCropOccupation(plan, locale, t);
    return period ? `${t('graphical.display.phase.occupancy')} · ${period}` : null;
  };
  const entryDetails = (entry: BedCultivationEntry) => {
    const { plan, harvest, recordedPeriods } = entry;
    const arrangement = arrangements?.get(plan.id);
    const phase = bedCropPhaseLabel(entry, t);
    // The occupancy phase is said once, together with its period.
    const occupancyPhase = entry.phase === 'occupancy' && !entry.recordedHarvest;
    return [
      arrangement && ('layout' in arrangement ? t('graphical.cropLayout.automatic')
        : t(ARRANGEMENT_REASON_KEYS[arrangement.reason])),
      phase && !occupancyPhase ? [phase, harvest && interval(harvest.start_date, harvest.end_date)].filter(Boolean).join(' · ') : null,
      occupation(plan),
      plan.planted ? t('graphical.display.recordedPlanting', { date: dateText(plan.planted) }) : null,
      ...(recordedPeriods ?? []).map(actual => `${t('graphical.display.recordedHarvest')} · ${interval(actual.start_date, actual.end_date)}`),
      !plan.start || !plan.end || !plan.crop ? t('graphical.display.incompletePlan') : null,
    ].filter((line): line is string => Boolean(line));
  };
  const row = (plan: BedCultivationPlan, details: readonly string[], action?: ReactNode) => {
    const { name, planNumber } = labels?.get(plan.id) ?? { name: bedCropDisplayName(plan, t), planNumber: null };
    const content = (
      <Box sx={{ flex: '1 1 12rem', minWidth: 0, overflowWrap: 'break-word' }}>
        <Typography variant="body2">
          {name}
          {planNumber && <Typography component="span" variant="caption" color="text.secondary"> · {planNumber}</Typography>}
        </Typography>
        {details.map((line, index) => <Typography key={index} component="div" variant="caption" color="text.secondary">
          {line}
        </Typography>)}
      </Box>
    );
    return (
      <ListItem key={plan.id} disablePadding sx={{ gap: 0.5, alignItems: 'center', flexWrap: 'wrap' }}>
        {positionedPlans?.has(plan.id) ? (
          <ListItemButton onClick={() => onSelectLayout?.(plan.id)}
            sx={{ flex: '1 1 12rem', minHeight: 44, mx: -1, px: 1, py: 0.5, gap: 1, borderRadius: 1 }}>
            {content}
            <ChevronRightIcon fontSize="small" color="action" />
          </ListItemButton>
        ) : <Box sx={{ display: 'flex', flex: '1 1 12rem', minWidth: 0, minHeight: 44, alignItems: 'center', py: 0.5 }}>
          {content}
        </Box>}
        {action}
      </ListItem>
    );
  };
  return (
    <Stack component="section" spacing={0.5} aria-labelledby={headingId}>
      <Box>
        <Typography id={headingId} variant="subtitle2" component="h3">{t('graphical.plantings.title')}</Typography>
        <Typography variant="caption" color="text.secondary">{referenceText}</Typography>
      </Box>
      {loading ? <Typography role="status" variant="caption">{t('common:messages.loading')}</Typography> : null}
      {failed ? <Alert severity="error" action={<LoadRetryButton onClick={refresh} />}>
        {t('graphical.display.cropLoadError')}
      </Alert> : null}
      {!loading && !failed && capacity ? <Alert severity={capacity.kind === 'overAllocated' ? 'warning' : 'info'} role="status"
        data-testid="bed-capacity-summary" sx={{ py: 0, '& .MuiAlert-message': { minWidth: 0, py: 0.5 } }}>
        {capacity.text}
      </Alert> : null}
      {!loading && !failed && (entries.length ? <List dense disablePadding>
        {entries.map(entry => row(entry.plan, entryDetails(entry), placePlans?.has(entry.plan.id) && (
          <Button size="small" sx={{ minHeight: 44, flexShrink: 0 }} onClick={() => onPlacePlan?.(entry.plan.id)}>
            {t(hasEditableArrangement(arrangements?.get(entry.plan.id))
              ? 'graphical.cropLayout.editAction' : 'graphical.cropLayout.place')}
          </Button>
        )))}
      </List> : <Typography variant="caption" color="text.secondary">{t('graphical.display.noPlans')}</Typography>)}
      {!loading && !failed && Boolean(outsidePeriodLayouts?.length) && <Box>
        <Typography variant="caption" color="text.secondary">{t('graphical.display.outsideCropPeriod')}</Typography>
        <List dense disablePadding>
          {outsidePeriodLayouts?.map(plan => row(plan, [occupation(plan)].filter((line): line is string => Boolean(line))))}
        </List>
      </Box>}
    </Stack>
  );
}
