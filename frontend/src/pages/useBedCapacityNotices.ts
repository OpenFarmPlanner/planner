import { useMemo } from 'react';
import type { Bed, PlantingPlan, Season } from '../api/types';
import { useTranslation } from '../i18n';
import { bedCapacitySummary, capacityWindow, type BedCapacitySummary } from '../planting-plans/bedCapacityStatus';
import { resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { cropReferenceRange, type BedCultivationEntry, type CropReference } from './graphicalCultivation';
import { formatCropInterval } from './graphicalCropTimeLabels';

export interface BedCapacityNotice {
  kind: BedCapacitySummary['kind'];
  text: string;
}

interface Options {
  /** Every plan of the location before the date and layer filters. */
  plans: readonly PlantingPlan[];
  beds: readonly Bed[];
  /** The plantings each bed shows for the reference; task-only plans are not among them. */
  shown: ReadonlyMap<number, readonly BedCultivationEntry[]>;
  reference: CropReference | undefined;
  season: Pick<Season, 'start_date' | 'end_date'> | undefined;
  enabled: boolean;
}

/** One concise capacity notice per bed with a firm excess or a permitted harvest overlap (#2313). */
export function useBedCapacityNotices({ plans, beds, shown, reference, season, enabled }: Options):
ReadonlyMap<number, BedCapacityNotice> {
  const { t, i18n } = useTranslation(['fields', 'common']);
  const dateLocale = resolveSeasonDateLocale(i18n);
  const numberLocale = getActiveFormattingLocale();
  return useMemo(() => {
    const result = new Map<number, BedCapacityNotice>();
    if (!enabled || !reference || !season) return result;
    const range = cropReferenceRange(reference, season);
    const byId = new Map(plans.flatMap(plan => plan.id == null ? [] : [[plan.id, plan] as const]));
    const byBed = new Map<number, PlantingPlan[]>();
    for (const plan of plans) {
      if (plan.bed == null) continue;
      byBed.set(plan.bed, [...byBed.get(plan.bed) ?? [], plan]);
    }
    const sqm = (value: number) => formatLocalizedNumber(value, numberLocale, { maximumFractionDigits: 2 });
    for (const bed of beds) {
      const own = bed.id == null ? undefined : byBed.get(bed.id);
      if (!own?.length) continue;
      const visible = (shown.get(bed.id!) ?? []).flatMap(entry => byId.get(entry.plan.id) ?? []);
      const summary = bedCapacitySummary(own, bed, capacityWindow({ start: range.start_date, end: range.end_date }, visible));
      if (!summary) continue;
      const { start, end, requiredSqm, availableSqm, excessSqm } = summary.excess;
      result.set(bed.id!, {
        kind: summary.kind,
        text: t(summary.kind === 'overAllocated' ? 'graphical.capacity.overAllocated' : 'graphical.capacity.succession', {
          dates: formatCropInterval(start, end, dateLocale, t),
          required: sqm(requiredSqm), available: sqm(availableSqm), excess: sqm(excessSqm),
        }),
      });
    }
    return result;
  }, [beds, dateLocale, enabled, numberLocale, plans, reference, season, shown, t]);
}
