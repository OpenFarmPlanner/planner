import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import axios from 'axios';
import type { TFunction } from 'i18next';

import { plantingPlanAPI, type Bed, type PlantingPlan } from '../api/api';
import type { BedCapacityConflict } from '../api/types';
import { AreaValidationDialog } from '../components/planting-plans/AreaValidationDialog';
import { firmAreaShortage } from '../planting-plans/bedCapacityStatus';
import { shiftedOccupancyPlan } from '../planting-plans/calendarMoveCapacity';
import { fittingPlanArea, planAreaInput } from '../planting-plans/planAreaPlants';
import { toOperationalPlan } from '../planting-plans/operationalDates';
import { parseIsoDate } from '../utils/isoDate';
import type { Measurements } from '../utils/measurements';
import { getMovedPlanDates, type GanttTask } from './ganttChartUtils';
import { formatPlanArea } from './plantingPlansUtils';
import {
  areaCapacityFromResponse,
  areaValidationAcceptedArea,
  areaValidationMode,
  type AreaValidationDialogState,
} from './useAreaValidationDialog';

const MS_PER_DAY = 86_400_000;

/** A move drag as whole days on the plan's bed; it changes only when the day changes. */
export interface CalendarDragPreview {
  planId: number;
  bedId: number;
  days: number;
}

interface PendingMove {
  original: PlantingPlan;
  payload: PlantingPlan;
}

export function planIdFromTaskId(taskId: string): number | null {
  const match = taskId.match(/^plan-(\d+)-/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function dragPreviewFor(task: Pick<GanttTask, 'id' | 'startDate'>, plans: readonly PlantingPlan[]): CalendarDragPreview | null {
  const planId = planIdFromTaskId(task.id);
  const plan = planId === null ? undefined : plans.find(entry => entry.id === planId);
  if (planId === null || !plan || plan.bed == null || plan.carried_over) return null;
  const operational = toOperationalPlan(plan);
  const moved = getMovedPlanDates(operational, task);
  const from = parseIsoDate(operational.planting_date);
  const to = parseIsoDate(moved?.planting_date);
  if (!from || !to) return null;
  return { planId, bedId: plan.bed, days: Math.round((to.getTime() - from.getTime()) / MS_PER_DAY) };
}

const samePreview = (left: CalendarDragPreview | null, right: CalendarDragPreview | null): boolean => (
  left === right || (left !== null && right !== null
    && left.planId === right.planId && left.bedId === right.bedId && left.days === right.days)
);

/** The plans with the dragged one where the drag would put it, for the capacity band. */
export function withCalendarDragPreview<T extends PlantingPlan>(plans: T[], preview: CalendarDragPreview | null): T[] {
  if (!preview || preview.days === 0) return plans;
  return plans.map(plan => (plan.id === preview.planId ? shiftedOccupancyPlan(plan, preview.days) : plan));
}

function bedCapacityConflictOf(error: unknown): BedCapacityConflict | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const data: unknown = error.response.data;
  if (!data || typeof data !== 'object') return null;
  const { code, capacity } = data as { code?: unknown; capacity?: unknown };
  return code === 'bed_capacity_exceeded' && capacity && typeof capacity === 'object'
    ? capacity as BedCapacityConflict : null;
}

function conflictDialog(plan: PlantingPlan, conflict: BedCapacityConflict): AreaValidationDialogState {
  const capacity = areaCapacityFromResponse(conflict) ?? {
    bedArea: conflict.bed_area_sqm, occupiedArea: conflict.overlapping_used_area_sqm,
    availableArea: 0, areaCapacityKnown: false,
  };
  const requestedArea = conflict.requested_area_sqm;
  const mode = areaValidationMode(capacity, requestedArea) ?? 'remainingLimit';
  return {
    rowId: plan.id ?? 0,
    requestedArea,
    availableArea: capacity.availableArea,
    bedArea: capacity.bedArea,
    occupiedArea: capacity.occupiedArea,
    areaCapacityKnown: capacity.areaCapacityKnown,
    cropId: plan.crop ?? undefined,
    plantsCount: plan.plants_count,
    mode,
    ...(mode === 'bedLimit' ? {} : {
      successionLimit: capacity.successionLimit, occupyingPlans: capacity.occupyingPlans,
    }),
    reductionBlocker: conflict.reduction_blocker,
  };
}

interface UseCalendarMoveCapacityOptions {
  beds: readonly Bed[];
  plantingPlans: PlantingPlan[];
  setPlantingPlans: Dispatch<SetStateAction<PlantingPlan[]>>;
  measurements: Measurements;
  t: TFunction;
  /** After a stored move, e.g. to refresh the overlaps of other plans on the bed. */
  onSaved: () => void;
  /** After any other failure; the plan has been restored to its stored state. */
  onFailed: (error: unknown) => void;
}

export interface CalendarMoveCapacity {
  handleTaskDragPreview: (groupId: string, task: Pick<GanttTask, 'id' | 'startDate'> | null) => void;
  dragPreview: CalendarDragPreview | null;
  /** The dragged plan and its localized shortage while the drag exceeds the bed. */
  dragConflict: { planId: number; label: string } | null;
  /** Saves a calendar move; a move beyond the bed's free area stays pending in the dialog. */
  commitMove: (original: PlantingPlan, payload: PlantingPlan) => Promise<void>;
  dialog: ReactNode;
}

/**
 * Bed capacity for Crop Calendar moves (#1519): a live shortage while dragging from
 * the loaded firm periods, and the server's check on drop. A rejected move keeps its
 * dropped position until the grower uses the remaining area or cancels, which restores it.
 */
export function useCalendarMoveCapacity({
  beds, plantingPlans, setPlantingPlans, measurements, t, onSaved, onFailed,
}: UseCalendarMoveCapacityOptions): CalendarMoveCapacity {
  const [dragPreview, setDragPreview] = useState<CalendarDragPreview | null>(null);
  const [dialogState, setDialogState] = useState<AreaValidationDialogState | null>(null);
  const plansRef = useRef(plantingPlans);
  useEffect(() => {
    plansRef.current = plantingPlans;
  }, [plantingPlans]);
  const pendingRef = useRef<PendingMove | null>(null);
  const committingRef = useRef(false);

  const handleTaskDragPreview = useCallback((_groupId: string, task: Pick<GanttTask, 'id' | 'startDate'> | null) => {
    const next = task ? dragPreviewFor(task, plansRef.current) : null;
    setDragPreview(previous => (samePreview(previous, next) ? previous : next));
  }, []);

  const dragConflict = useMemo(() => {
    const bed = dragPreview && beds.find(entry => entry.id === dragPreview.bedId);
    if (!dragPreview || !bed) return null;
    const onBed = withCalendarDragPreview(plantingPlans.filter(plan => plan.bed === bed.id), dragPreview);
    const shortage = firmAreaShortage(onBed, bed, dragPreview.planId);
    return shortage === null ? null : {
      planId: dragPreview.planId,
      label: t('ganttChart:capacity.moveShortage', { area: formatPlanArea(shortage, measurements) }),
    };
  }, [beds, dragPreview, measurements, plantingPlans, t]);

  const restore = useCallback((original: PlantingPlan): void => {
    setPlantingPlans(previous => previous.map(entry => (entry.id === original.id ? original : entry)));
  }, [setPlantingPlans]);

  const save = useCallback(async (move: PendingMove, payload: PlantingPlan): Promise<void> => {
    try {
      const response = await plantingPlanAPI.update(move.original.id as number, payload, { checkBedArea: true });
      pendingRef.current = null;
      setDialogState(null);
      setPlantingPlans(previous => previous.map(entry => (entry.id === response.data.id ? response.data : entry)));
      onSaved();
    } catch (error) {
      const conflict = bedCapacityConflictOf(error);
      if (conflict) {
        // Nothing was saved; the move waits for the grower's decision with the server's figures.
        pendingRef.current = move;
        setDialogState(conflictDialog(move.original, conflict));
        return;
      }
      pendingRef.current = null;
      setDialogState(null);
      restore(move.original);
      onFailed(error);
    }
  }, [onFailed, onSaved, restore, setPlantingPlans]);

  const commitMove = useCallback(
    (original: PlantingPlan, payload: PlantingPlan) => save({ original, payload }, payload),
    [save],
  );

  const cancel = useCallback((): void => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setDialogState(null);
    if (pending) restore(pending.original);
  }, [restore]);

  const applyAcceptedArea = useCallback(async (current: AreaValidationDialogState): Promise<void> => {
    const pending = pendingRef.current;
    if (!pending || committingRef.current) return;
    committingRef.current = true;
    try {
      // Dates and the reduced area go in one checked write; the server converts the plants.
      await save(pending, {
        ...pending.payload,
        ...planAreaInput(fittingPlanArea(areaValidationAcceptedArea(current), measurements.system), true),
      });
    } finally {
      committingRef.current = false;
    }
  }, [measurements.system, save]);

  const dialog = dialogState ? (
    <AreaValidationDialog dialog={dialogState} onClose={cancel} onCommit={applyAcceptedArea} />
  ) : null;

  return { handleTaskDragPreview, dragPreview, dragConflict, commitMove, dialog };
}
