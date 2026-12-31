import type { TFunction } from 'i18next';
import type { ColumnText } from '../../data-grid/gridContentWidths';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../../../utils/numberLocalization';
import type { HierarchyRow } from './types';
import { describePlannedPlantCount } from './plannedPlantCount';

export const HIERARCHY_NAME_INDENT_PX = 24;
export const HIERARCHY_EXPAND_SLOT_PX = 32;
export const HIERARCHY_EXPAND_MARGIN_PX = 8;
export const HIERARCHY_NAME_GAP_PX = 4;
export const HIERARCHY_TOUCH_ACTION_PX = 40;

export const getHierarchyNameTextOffsetPx = (level: number) =>
  level * HIERARCHY_NAME_INDENT_PX + HIERARCHY_EXPAND_SLOT_PX + HIERARCHY_EXPAND_MARGIN_PX;

export function hierarchyNameText(row: HierarchyRow, value: unknown, t: TFunction, showInlineCount: boolean) {
  const count = row.plannedPlantCount;
  const pending = row.individualPendingCount;
  const countLabel = row.type === 'plantingPlan' && showInlineCount && count
    ? describePlannedPlantCount(count, t, getActiveFormattingLocale()) : '';
  const pendingLabel = pending ? t('fields:individualPlants.pendingCount', {
    count: pending, formatted: formatLocalizedNumber(pending, getActiveFormattingLocale()),
  }) : '';
  return [String(value ?? ''), countLabel, pendingLabel].filter(Boolean).join(' · ');
}

export function measureHierarchyName(
  row: HierarchyRow,
  t: TFunction,
  showInlineCount: boolean,
  showPersistentContextMenuButton: boolean,
): ColumnText {
  const action = showPersistentContextMenuButton ? HIERARCHY_TOUCH_ACTION_PX : 0;
  const leading = row.type === 'plantingPlan' ? 24 : 0;
  const labelPadding = row.type === 'bed' ? 8 : 0;
  return {
    text: hierarchyNameText(row, row.name, t, showInlineCount),
    extra: getHierarchyNameTextOffsetPx(row.level) + HIERARCHY_NAME_GAP_PX + leading + labelPadding + action,
    fontSize: row.type === 'location' ? 16.32 : row.type === 'bed' ? 15.2 : 16,
    fontWeight: row.type === 'location' ? 600 : 400,
  };
}
