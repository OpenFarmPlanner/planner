import { useCallback, useEffect, useRef, useState } from "react";

import type {
  BedCapacityConflict, BedOccupyingPlan, RemainingAreaResponse, SuccessionLimit,
} from "../api/types";
import { exceedsArea, isSameMeasurement, type UnitSystem } from "../utils/measurementConversion";

/**
 * State and timer lifecycle for the planting-plan area-validation dialog.
 *
 * Extracted from PlantingPlans.tsx. Owns the dialog's visible state, the
 * "suppress the next save cycle" flag used to avoid re-triggering validation
 * right after the dialog closes, and the close-suppression timer. The two
 * refs are returned so the page's save-guard and commit handler can read/reset
 * them, matching the original inline behavior.
 */

// After the dialog closes we briefly suppress the follow-up save so closing it
// does not immediately re-open validation for the same edit cycle.
const AREA_VALIDATION_CLOSE_SUPPRESSION_MS = 250;

export interface AreaValidationDialogState {
  rowId: number;
  /** Where the dialog was opened from; omitted or "grid" commits back to the table. */
  source?: "grid" | "mobile";
  requestedArea: number;
  availableArea: number;
  areaCapacityKnown?: boolean;
  bedArea: number;
  occupiedArea: number;
  cropId?: number;
  plantsCount?: number | null;
  mode: "bedLimit" | "remainingLimit" | "noRemainingArea";
  /** When a follow-up may take over the bed; named in the remaining-area modes. */
  successionLimit?: SuccessionLimit | null;
  /** The plans taking up the bed; named in the remaining-area modes. */
  occupyingPlans?: BedOccupyingPlan[];
  /** Why the plan's area must not be reduced here; the dialog then only explains (#1519). */
  reductionBlocker?: AreaReductionBlocker | null;
  /** The cell that takes the focus after cancelling; otherwise it returns to where it was. */
  cancelFocusField?: "area_m2";
}

export type AreaReductionBlocker = NonNullable<BedCapacityConflict["reduction_blocker"]>;

/** A bed's capacity in the checked period, as the remaining-area check reports it. */
export interface AreaCapacity {
  bedArea: number;
  occupiedArea: number;
  availableArea: number;
  areaCapacityKnown: boolean;
  successionLimit?: SuccessionLimit | null;
  occupyingPlans?: BedOccupyingPlan[];
}

/** Null when the bed has no recorded area: the check is skipped then. */
export function areaCapacityFromResponse(data: RemainingAreaResponse): AreaCapacity | null {
  if (!data.has_bed_area) {
    return null;
  }
  return {
    bedArea: data.bed_area_sqm,
    occupiedArea: data.overlapping_used_area_sqm,
    availableArea: data.unallocated_measured_area_sqm ?? data.remaining_area_sqm ?? 0,
    areaCapacityKnown: data.area_capacity_known ?? true,
    successionLimit: data.succession_limit ?? null,
    occupyingPlans: data.occupying_plans ?? [],
  };
}

/** Which limit a requested area exceeds; null when it fits. Shared by the table and the calendar. */
export function areaValidationMode(
  capacity: Pick<AreaCapacity, "availableArea" | "bedArea">,
  requestedArea: number,
): AreaValidationDialogState["mode"] | null {
  const isRemainingAreaLimited = capacity.availableArea < capacity.bedArea;
  if (isRemainingAreaLimited && capacity.availableArea <= 0) {
    return "noRemainingArea";
  }
  if (isRemainingAreaLimited && exceedsArea(requestedArea, capacity.availableArea)) {
    return "remainingLimit";
  }
  return exceedsArea(requestedArea, capacity.bedArea) ? "bedLimit" : null;
}

/** The area "Use remaining area" / "Use bed area" applies. */
export function areaValidationAcceptedArea(dialog: Pick<AreaValidationDialogState, "mode" | "bedArea" | "availableArea">): number {
  return dialog.mode === "bedLimit" ? dialog.bedArea : dialog.availableArea;
}

/**
 * The bed's free (or whole) area when an entry in ft² reads like it, else null. The shown
 * number can be a little more than what is free, so the entry means exactly that area.
 * Individual plants of unknown area in the bed do not matter: the free area is the measured one.
 */
export function matchingFreeArea(
  capacity: AreaCapacity, requestedArea: number, system: UnitSystem,
): number | null {
  const mode = areaValidationMode(capacity, requestedArea);
  if (system === "metric" || mode === null || mode === "noRemainingArea") return null;
  const freeArea = areaValidationAcceptedArea({ ...capacity, mode });
  return isSameMeasurement(requestedArea, freeArea, "area", system) ? freeArea : null;
}

export interface UseAreaValidationDialogResult {
  areaValidationDialog: AreaValidationDialogState | null;
  setAreaValidationDialog: React.Dispatch<React.SetStateAction<AreaValidationDialogState | null>>;
  areaValidationDialogRef: React.MutableRefObject<AreaValidationDialogState | null>;
  suppressAreaValidationSaveRef: React.MutableRefObject<boolean>;
  clearAreaValidationCloseTimer: () => void;
  openAreaValidationDialog: (dialog: AreaValidationDialogState) => void;
  closeAreaValidationDialog: () => void;
}

export function useAreaValidationDialog(): UseAreaValidationDialogResult {
  const [areaValidationDialog, setAreaValidationDialog] = useState<AreaValidationDialogState | null>(null);
  const areaValidationDialogRef = useRef<AreaValidationDialogState | null>(null);
  const suppressAreaValidationSaveRef = useRef(false);
  const areaValidationCloseTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);

  const clearAreaValidationCloseTimer = useCallback((): void => {
    if (areaValidationCloseTimerRef.current === null) {
      return;
    }
    window.clearTimeout(areaValidationCloseTimerRef.current);
    areaValidationCloseTimerRef.current = null;
  }, []);

  const suppressAreaValidationSaveCycle = useCallback((): void => {
    suppressAreaValidationSaveRef.current = true;
    clearAreaValidationCloseTimer();
    areaValidationCloseTimerRef.current = window.setTimeout(() => {
      suppressAreaValidationSaveRef.current = false;
      areaValidationCloseTimerRef.current = null;
    }, AREA_VALIDATION_CLOSE_SUPPRESSION_MS);
  }, [clearAreaValidationCloseTimer]);

  const openAreaValidationDialog = useCallback((dialog: AreaValidationDialogState): void => {
    clearAreaValidationCloseTimer();
    suppressAreaValidationSaveRef.current = false;
    areaValidationDialogRef.current = dialog;
    setAreaValidationDialog(dialog);
  }, [clearAreaValidationCloseTimer]);

  const closeAreaValidationDialog = useCallback((): void => {
    areaValidationDialogRef.current = null;
    suppressAreaValidationSaveCycle();
    setAreaValidationDialog(null);
  }, [suppressAreaValidationSaveCycle]);

  useEffect(() => () => {
    clearAreaValidationCloseTimer();
  }, [clearAreaValidationCloseTimer]);

  return {
    areaValidationDialog,
    setAreaValidationDialog,
    areaValidationDialogRef,
    suppressAreaValidationSaveRef,
    clearAreaValidationCloseTimer,
    openAreaValidationDialog,
    closeAreaValidationDialog,
  };
}
