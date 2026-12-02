import type { CropLayoutRecordedConflict } from '../api/types';
import i18n, { type useTranslation } from '../i18n';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { formatCropLossExtent } from './cropLossDisplay';

type Translate = ReturnType<typeof useTranslation>['t'];
const prefix = 'fields:graphical.cropLayout';

export function cropLayoutCorrectionMessage(record: CropLayoutRecordedConflict, t: Translate): string {
  const locale = getActiveFormattingLocale();
  const amount = (value: string | number) => formatCropLossExtent({
    extent_unit: record.unit, extent_value: String(value),
  }, locale, i18n.getFixedT(null, 'plantingPlans'));
  return t(`${prefix}.corrections.${record.kind === 'loss' ? 'lossConflict' : 'harvestConflict'}`, {
    date: formatSeasonDate(record.date, locale), recorded: amount(record.recorded), proposed: amount(record.proposed),
  });
}
