import type { TFunction } from 'i18next';
import type { AreaRemovalReceipt } from '../../../api/types';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../../../utils/numberLocalization';

export function areaRemovalMessage(receipt: AreaRemovalReceipt, t: TFunction): string {
  if (receipt.count > 1) return t('removal.savedMany', {
    count: receipt.count, formatted: formatLocalizedNumber(receipt.count, getActiveFormattingLocale()),
  });
  return receipt.targets[0]?.outcome === 'retire'
    ? t('removal.savedFromSeason', { name: receipt.name, season: receipt.season_label })
    : t('removal.saved', { name: receipt.name });
}
