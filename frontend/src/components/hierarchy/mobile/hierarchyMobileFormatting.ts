import type { TFunction } from "i18next";
import { calculateAreaValue } from "../utils/dimensionCellState";
import type { Measurements } from "../../../utils/measurements";
import { formatLocalizedNumber } from "../../../utils/numberLocalization";
import type { MobileHierarchyRow } from "../hooks/useMobileHierarchyRows";
import { describePlannedPlantCount } from "../utils/plannedPlantCount";

/**
 * Builds the secondary (grey) line shown under a row's name in
 * `HierarchyMobileList.tsx`.
 */
export function buildHierarchySecondaryLine(
  row: MobileHierarchyRow,
  t: TFunction,
  measurements: Measurements,
): string {
  const { locale } = measurements;
  const area = row.type === 'plantingPlan' ? '' : formatAreaSecondaryLine(row, t, measurements);
  const count = row.plannedPlantCount ? describePlannedPlantCount(row.plannedPlantCount, t, locale) : '';
  const pending = row.individualPendingCount;
  const pendingLabel = pending ? t('fields:individualPlants.pendingCount', {
    count: pending, formatted: formatLocalizedNumber(pending, locale),
  }) : '';
  return [area, count, pendingLabel].filter(Boolean).join(' · ');
}

function formatAreaSecondaryLine(
  row: MobileHierarchyRow, t: TFunction, measurements: Measurements,
): string {
  if (row.type === "location") {
    const count = row.childCount;
    if (count === 0) {
      return t("hierarchy:mobile.secondary.field_zero", { count });
    }
    if (count === 1) {
      return t("hierarchy:mobile.secondary.field_one", { count });
    }
    return t("hierarchy:mobile.secondary.field_other", { count });
  }

  const typeLabel = t(`hierarchy:mobile.typeLabel.${row.type}`);
  if (row.geometryStatus === 'retired' || row.geometryStatus === 'not_yet_available') {
    return `${typeLabel} · ${t(`hierarchy:geometryStatus.${row.geometryStatus}`)}`;
  }
  const hasLength = typeof row.length_m === "number" && Number.isFinite(row.length_m);
  const hasWidth = typeof row.width_m === "number" && Number.isFinite(row.width_m);

  if (!hasLength || !hasWidth) {
    return t("hierarchy:mobile.secondary.noDimensions", { type: typeLabel });
  }

  const area = calculateAreaValue(row, measurements.system);
  const numericArea = typeof area === "number" ? area : Number(area);

  const dimensions = t("hierarchy:mobile.secondary.dimensions", {
    type: typeLabel,
    length: measurements.number(row.length_m as number, 'length'),
    width: measurements.number(row.width_m as number, 'length'),
    area: Number.isFinite(numericArea) ? measurements.number(numericArea, 'area') : "",
    unit: measurements.unit('length'),
    areaUnit: measurements.unit('area'),
  });
  return row.geometryStatus === 'unknown'
    ? `${dimensions} · ${t('hierarchy:geometryStatus.reference')}`
    : dimensions;
}
