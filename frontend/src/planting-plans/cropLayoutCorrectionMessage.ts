import type { CropLayoutRecordedConflict } from '../api/types';
import i18n, { type useTranslation } from '../i18n';
import { formatCalendarDate } from '../utils/dateFormat';
import type { Measurements } from '../utils/measurements';
import { formatCropLossExtent } from './cropLossDisplay';

type Translate = ReturnType<typeof useTranslation>['t'];
const prefix = 'fields:graphical.cropLayout';

export function cropLayoutCorrectionMessage(record: CropLayoutRecordedConflict, t: Translate, measurements: Measurements): string {
  const amount = (value: string | number) => formatCropLossExtent({
    extent_unit: record.unit, extent_value: String(value),
  }, measurements.locale, i18n.getFixedT(null, 'plantingPlans'), measurements);
  return t(`${prefix}.corrections.${record.kind === 'loss' ? 'lossConflict' : 'harvestConflict'}`, {
    date: formatCalendarDate(record.date), recorded: amount(record.recorded), proposed: amount(record.proposed),
  });
}
