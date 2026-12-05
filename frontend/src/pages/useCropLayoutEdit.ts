import { useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { CropLayoutPlacementPreview, CropLayoutRecordedConflict, CropLayoutSpacingInput, GraphicPlacementScene, PlantLayout, PlantingPlan } from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { cropLayoutCorrectionMessage } from '../planting-plans/cropLayoutCorrectionMessage';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';
import { useTranslation } from '../i18n';
import { generateRows, layoutExceedsBed, layoutRect, preferredRowDirection, rowFootprint, type RowDirection } from '../planting-plans/plantLayouts';
import { schematicDirectionOfAngle, schematicRowAngle, turnSchematicRow } from './schematicRowDirection';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';

/** A layout rectangle in metres in the bed frame; null while an input does not parse. */
interface CropLayoutDimensions {
  xM: number | null;
  yM: number | null;
  widthM: number | null;
  lengthM: number | null;
}

export interface CropLayoutValues extends CropLayoutDimensions {
  direction?: RowDirection;
  angleDeg?: number;
  /** Until explicitly chosen, the direction of new rows follows the longer side of the draft. */
  suggestDirection?: boolean;
  inRowSpacingM?: number | null;
  rowSpacingM?: number | null;
  /** Undefined uses the crop's spacing. Null means the entered margin is invalid. */
  marginM?: number | null;
}

export interface CropLayoutCreation {
  input: PlantingPlan;
  layout: PlantLayout;
  name: string;
  bed: { widthM: number; lengthM: number };
  spacing?: PlantingPlan['layout_spacing'];
  recommendedSpacing?: PlantingPlan['layout_spacing'];
  plantsPerSqm?: number | null;
  suggestDirection?: boolean;
}

export type CropLayoutConfirmation = CropLayoutPlacementPreview & { refreshed?: boolean };

export interface CropLayoutEdit {
  plan: PlantingPlan & { id: number };
  name: string;
  locationId: number;
  bed: { widthM: number; lengthM: number };
  scene?: GraphicPlacementScene;
  original: CropLayoutValues;
  values: CropLayoutValues;
  placingExisting?: boolean;
  creation?: CropLayoutCreation;
  /** A deliberate command, not a selection, moves the focus to the inputs. */
  focusInputs: boolean;
  /** Undo and redo of the draft (#1780): one step per drag, resize or field's typed value. */
  history?: DraftHistory<CropLayoutValues>;
}

const sameValues = (a: CropLayoutValues, b: CropLayoutValues) => (
  a.xM === b.xM && a.yM === b.yM && a.widthM === b.widthM && a.lengthM === b.lengthM && a.direction === b.direction
  && a.angleDeg === b.angleDeg && a.suggestDirection === b.suggestDirection
  && a.inRowSpacingM === b.inRowSpacingM && a.rowSpacingM === b.rowSpacingM && a.marginM === b.marginM
);

export const cropLayoutChanged = (edit: CropLayoutEdit) => !sameValues(edit.values, edit.original);

export function cropLayoutDirection(values: CropLayoutValues): RowDirection | null {
  return values.angleDeg === undefined ? values.direction ?? null : schematicDirectionOfAngle(values.angleDeg);
}

function withSuggestedDirection(values: CropLayoutValues): CropLayoutValues {
  const { suggestDirection, lengthM, widthM } = values;
  if (!suggestDirection || !lengthM || !widthM || lengthM < 0 || widthM < 0) return values;
  return { ...values, direction: preferredRowDirection(lengthM, widthM) };
}

/** The complete rectangle of the values, or null while one is missing. */
export function cropLayoutRect(values: CropLayoutValues) {
  const { xM, yM, widthM, lengthM } = values;
  return xM === null || yM === null || widthM === null || lengthM === null ? null
    : { x: xM, y: yM, width: widthM, height: lengthM };
}

/** The generated rows of a rows layout at the edited size, or null for an area layout. */
export function cropLayoutRows(edit: CropLayoutEdit) {
  const rect = cropLayoutRect(edit.values);
  const spacing = cropLayoutSpacing(edit.values);
  const layout = edit.plan.layout;
  if (layout?.kind !== 'rows' || !rect || !spacing || edit.values.marginM === null) return null;
  return generateRows({
    widthM: rect.width, lengthM: rect.height, direction: edit.values.direction ?? 'along_length',
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m,
    marginM: edit.values.marginM,
    marginWidthM: layout.margin_width_m === undefined ? undefined : Number(layout.margin_width_m),
    marginLengthM: layout.margin_length_m === undefined ? undefined : Number(layout.margin_length_m),
    singleRow: edit.values.angleDeg !== undefined,
  });
}

export function cropLayoutSpacing({ inRowSpacingM, rowSpacingM }: CropLayoutValues) {
  return inRowSpacingM && rowSpacingM ? { in_row_m: inRowSpacingM, row_m: rowSpacingM } : null;
}

/**
 * Editing a placed crop layout in Graphic (#1582): selecting it shows its
 * values above the canvas and writes nothing; Save sends the moved or resized
 * rectangle, Remove placement keeps the plan with its area and rows.
 */
type SavedCropLayout = (batchId: number | null, message: string, canReapply?: boolean) => void;
export type CropLayoutGestureKind = 'move' | 'resize';
const NEW_CROP_LAYOUT_ID = -1;

function layoutValues(plan: PlantingPlan): CropLayoutValues | null {
  if (!plan.layout) return null;
  const rect = layoutRect(plan.layout);
  const original: CropLayoutValues = {
    xM: rect.x, yM: rect.y, widthM: rect.width, lengthM: rect.height,
    ...(plan.layout.kind === 'rows' && {
      direction: plan.layout.direction ?? 'along_length',
      angleDeg: plan.layout.angle_deg === undefined ? undefined : Number(plan.layout.angle_deg),
      inRowSpacingM: plan.layout_spacing?.in_row_m ?? null,
      rowSpacingM: plan.layout_spacing?.row_m ?? null,
      marginM: plan.layout.margin_m == null ? undefined : Number(plan.layout.margin_m),
    }),
  };
  return original;
}

export function useCropLayoutEdit() {
  const { t } = useTranslation(['fields', 'plantingPlans']);
  const [edit, setEdit] = useState<CropLayoutEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<'move' | 'draft' | null>(null);
  const [confirmation, setConfirmation] = useState<CropLayoutConfirmation | null>(null);

  // A typed value is one step until its input loses the focus; a gesture is one step from start to end.
  const typing = useRef(false);
  const gesture = useRef<{ planId: number; kind: CropLayoutGestureKind; before: CropLayoutValues;
    values: CropLayoutValues; automatic: boolean } | null>(null);
  const pendingWrite = useRef(false);
  const editGeneration = useRef(0);

  const start = (plan: PlantingPlan & { id: number }, bed: { widthM: number; lengthM: number },
    locationId: number, focusInputs = false, placingExisting = false, creation?: CropLayoutCreation,
    scene?: GraphicPlacementScene) => {
    if (placingExisting) plan = { ...plan, layout: proposeCropLayout(plan, bed) };
    if (!plan.layout) return;
    if (edit?.plan.id === plan.id) {
      if (focusInputs) setEdit({ ...edit, focusInputs });
      return;
    }
    const original = layoutValues(plan);
    if (!original) return;
    if (creation?.suggestDirection) original.suggestDirection = true;
    editGeneration.current += 1;
    typing.current = false;
    setError(null);
    setRecovery(null);
    setConfirmation(null);
    setEdit({ plan, name: creation?.name ?? formatCropDisplayName(plan), locationId, bed, scene, original, values: original,
      focusInputs, placingExisting, creation });
  };
  const startCreation = (creation: CropLayoutCreation, locationId: number) => {
    const { input, layout, spacing, recommendedSpacing, bed } = creation;
    start({ ...input, id: NEW_CROP_LAYOUT_ID, layout, layout_spacing: spacing, layout_recommended_spacing: recommendedSpacing },
      bed, locationId, true, false, creation);
  };
  const withStep = (current: CropLayoutEdit, before: CropLayoutValues, values: CropLayoutValues): CropLayoutEdit => (
    sameValues(before, values) ? { ...current, values }
      : { ...current, values, history: recordDraftStep(current.history ?? emptyDraftHistory(), before) });
  /** A value typed in the toolbar. */
  const change = (values: CropLayoutValues) => {
    const startsStep = !typing.current;
    typing.current = true;
    const suggested = withSuggestedDirection(values);
    setEdit(current => current && (startsStep ? withStep(current, current.values, suggested) : { ...current, values: suggested }));
  };
  const changeDirection = (direction: RowDirection | ((previous: RowDirection) => RowDirection)) => {
    typing.current = false;
    setEdit(current => {
      if (current?.plan.layout?.kind !== 'rows') return current;
      const { values, bed } = current;
      const previous = cropLayoutDirection(values);
      const chosen = typeof direction === 'function'
        ? direction(previous ?? preferredRowDirection(bed.lengthM, bed.widthM)) : direction;
      if (values.angleDeg === undefined) {
        return withStep(current, values, { ...values, suggestDirection: undefined, direction: chosen });
      }
      const rect = cropLayoutRect(values);
      if (previous === chosen || !rect) return current;
      const angleDeg = schematicRowAngle(chosen);
      return withStep(current, values, {
        ...values, ...turnSchematicRow(rect, values.angleDeg, angleDeg, bed), angleDeg,
      });
    });
  };
  const endTyping = () => { typing.current = false; };
  const beginGesture = (kind: CropLayoutGestureKind = 'resize') => {
    if (!edit || pendingWrite.current || confirmation || recovery === 'draft') return false;
    typing.current = false;
    gesture.current = { planId: edit.plan.id, kind, before: edit.values, values: edit.values,
      automatic: kind === 'move' && !edit.placingExisting && !edit.creation && !cropLayoutChanged(edit) };
    return true;
  };
  const changeByGesture = (dimensions: CropLayoutDimensions) => {
    const active = gesture.current;
    if (!active) return;
    const change = active.kind === 'move' ? { xM: dimensions.xM, yM: dimensions.yM } : dimensions;
    active.values = withSuggestedDirection({ ...active.values, ...change });
    setEdit(current => current?.plan.id === active.planId ? { ...current, values: active.values } : current);
  };
  const cancelGesture = () => {
    const active = gesture.current;
    if (!active) return false;
    gesture.current = null;
    setEdit(current => current?.plan.id === active.planId ? { ...current, values: active.before } : current);
    return true;
  };
  const nudge = (dx: number, dy: number) => {
    const active = gesture.current;
    if (!active || !edit) return false;
    const rect = cropLayoutRect(active.values);
    if (!rect) return false;
    const round = (value: number) => Math.round(value * 100) / 100;
    const bounds = rowFootprint(rect, active.values.angleDeg).bounds;
    changeByGesture({
      xM: Math.max(0, Math.min(Math.floor((edit.bed.widthM - bounds.width) * 100 + 1e-8) / 100, round(rect.x + dx))),
      yM: Math.max(0, Math.min(Math.floor((edit.bed.lengthM - bounds.height) * 100 + 1e-8) / 100, round(rect.y + dy))),
      widthM: rect.width, lengthM: rect.height,
    });
    return true;
  };
  const step = (direction: 'undo' | 'redo') => {
    typing.current = false;
    setEdit(current => {
      if (!current) return current;
      const history = current.history ?? emptyDraftHistory<CropLayoutValues>();
      const result = direction === 'undo' ? undoDraftStep(history, current.values) : redoDraftStep(history, current.values);
      return result ? { ...current, values: result.value, history: result.history } : current;
    });
  };
  const close = () => {
    editGeneration.current += 1;
    typing.current = false;
    gesture.current = null;
    setEdit(null);
    setError(null);
    setRecovery(null);
    setConfirmation(null);
  };
  /** Escape first drops unsaved values and their history, then closes. */
  const escape = () => {
    if (pendingWrite.current || cancelGesture()) return;
    typing.current = false;
    if (edit && cropLayoutChanged(edit)) setEdit({ ...edit, values: edit.original, history: undefined });
    else close();
  };
  const problem = (() => {
    if (!edit) return null;
    const rect = cropLayoutRect(edit.values);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const bounds = rowFootprint(rect, edit.values.angleDeg).bounds;
    if (rect.x < 0 || rect.y < 0 || layoutExceedsBed(bounds, { width: edit.bed.widthM, height: edit.bed.lengthM })) {
      if (edit.plan.layout?.procedural) return t('fields:individualPlants.generation.layoutOutside');
      return t('fields:graphical.cropLayout.outside');
    }
    if (edit.values.direction && !cropLayoutSpacing(edit.values)) return t('plantingPlans:placement.needsSpacing');
    const rows = cropLayoutRows(edit);
    return rows && !rows.rowCount ? t(edit.plan.layout?.procedural
      ? 'fields:individualPlants.generation.noFit' : 'plantingPlans:placement.noFit') : null;
  })();

  const create = async (layout: PlantLayout, onCreated: (plan: PlantingPlan) => void) => {
    if (!edit?.creation || pendingWrite.current) return;
    const { inRowSpacingM, rowSpacingM } = edit.values;
    pendingWrite.current = true;
    setSaving(true);
    setError(null);
    try {
      const { data } = await plantingPlanAPI.create({
        ...edit.creation.input, layout,
        ...(inRowSpacingM && inRowSpacingM !== edit.creation.recommendedSpacing?.in_row_m && { in_row_spacing_m: inRowSpacingM }),
        ...(rowSpacingM && rowSpacingM !== edit.creation.recommendedSpacing?.row_m && { row_spacing_m: rowSpacingM }),
      });
      close();
      onCreated(data);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')));
    } finally {
      pendingWrite.current = false;
      setSaving(false);
    }
  };

  const refreshSaved = async (id = edit?.plan.id) => {
    if (id === undefined) return false;
    const generation = editGeneration.current;
    const version = edit?.plan.id === id ? edit.plan.updated_at : undefined;
    try {
      const { data } = await plantingPlanAPI.get(id);
      if (editGeneration.current !== generation || (version && version > (data.updated_at ?? ''))) return false;
      const values = layoutValues(data);
      if (values) setEdit(current => current?.plan.id === id
        && (current.plan.updated_at ?? '') <= (data.updated_at ?? '') ? {
        ...current, plan: { ...data, id }, original: values, values, history: undefined,
      } : current);
      return Boolean(values);
    } catch { /* The edit can still show its last confirmed position and save error. */ }
    return false;
  };

  const reloadConflict = async () => {
    if (pendingWrite.current) return;
    const generation = editGeneration.current;
    pendingWrite.current = true;
    setSaving(true);
    try {
      const loaded = await refreshSaved();
      if (editGeneration.current !== generation) return;
      if (loaded) {
        setError(null);
        setRecovery(null);
      } else setError(t('fields:graphicConflict.reloadFailed'));
    } finally {
      pendingWrite.current = false;
      setSaving(false);
    }
  };

  const write = async (currentEdit: CropLayoutEdit, layout: PlantLayout,
    confirm: boolean, onSaved: SavedCropLayout, automatic = false) => {
    if (!currentEdit.plan.updated_at || pendingWrite.current || recovery === 'draft') return;
    const { id, updated_at } = currentEdit.plan;
    const generation = editGeneration.current;
    const spacing: CropLayoutSpacingInput = {};
    const { inRowSpacingM, rowSpacingM } = currentEdit.values;
    if (inRowSpacingM && inRowSpacingM !== currentEdit.original.inRowSpacingM) spacing.in_row_spacing_m = inRowSpacingM;
    if (rowSpacingM && rowSpacingM !== currentEdit.original.rowSpacingM) spacing.row_spacing_m = rowSpacingM;
    pendingWrite.current = true;
    setSaving(true);
    setError(null);
    setRecovery(null);
    try {
      const preview = confirm && confirmation
        ? confirmation : (await plantingPlanAPI.previewCropLayoutPlacement(id, layout, updated_at, spacing, currentEdit.scene)).data;
      if (editGeneration.current !== generation) return;
      const { before, after } = preview;
      const changed = before.area_sqm !== after.area_sqm || before.row_count !== after.row_count
        || before.row_metres !== after.row_metres || before.plants !== after.plants
        || preview.before_details?.in_row_spacing_m !== preview.after_details?.in_row_spacing_m
        || preview.before_details?.row_spacing_m !== preview.after_details?.row_spacing_m
        || Boolean(preview.recorded_work);
      if (changed && !confirm) {
        setConfirmation(preview);
        return;
      }
      const result = await plantingPlanAPI.saveCropLayoutPlacement(
        id, layout, preview.expected_updated_at ?? updated_at, after, spacing, preview.confirmation_token, currentEdit.scene,
      );
      if (editGeneration.current === generation) {
        if (automatic) {
          const values = layoutValues(result.data) ?? currentEdit.values;
          setEdit(current => current?.plan.id === id ? {
            ...current, plan: { ...result.data, id }, original: values, values, history: undefined,
          } : current);
        } else close();
      }
      const reversible = automatic || Boolean(layout.procedural || currentEdit.plan.parcel || currentEdit.plan.site);
      onSaved(result.data.undo_batch_id, t('fields:graphical.cropLayout.saved', { name: currentEdit.name }), reversible);
    } catch (failure) {
      if (editGeneration.current !== generation) return;
      const response = isAxiosError<{
        code: string;
        preview?: CropLayoutPlacementPreview;
        record?: CropLayoutRecordedConflict;
      }>(failure) ? failure.response?.data : undefined;
      if (response?.code === 'layout_work_changed' && response.preview && !automatic) {
        setConfirmation({ ...response.preview, refreshed: true });
        return;
      }
      const conflict = readGraphicConflict(failure);
      setError(response?.code === 'layout_allocation_conflict' && response.record
        ? cropLayoutCorrectionMessage(response.record, t)
        : conflict ? graphicConflictMessage(t, conflict, automatic ? 'move' : 'layoutDraft')
          : extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')));
      setConfirmation(null);
      if (conflict) {
        setRecovery(automatic ? 'move' : 'draft');
      }
      if (automatic) {
        setEdit(current => current?.plan.id === id ? { ...current, values: current.original } : current);
        await refreshSaved(id);
      }
    } finally {
      pendingWrite.current = false;
      setSaving(false);
    }
  };
  const save = (onSaved: SavedCropLayout, confirm = false, onCreated?: (plan: PlantingPlan) => void) => {
    const rect = edit && cropLayoutRect(edit.values);
    if (!edit?.plan.layout || !rect || problem || edit.values.marginM === null) return Promise.resolve();
    const layout = {
      ...edit.plan.layout, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
      ...(edit.plan.layout.kind === 'rows' && {
        direction: edit.values.direction ?? 'along_length', angle_deg: edit.values.angleDeg,
        margin_m: edit.values.marginM ?? null,
      }),
    };
    return onCreated && edit.creation ? create(layout, onCreated) : write(edit, layout, confirm, onSaved);
  };

  const endGesture = (onSaved?: SavedCropLayout, cancelled = false) => {
    if (cancelled) { cancelGesture(); return; }
    const active = gesture.current;
    gesture.current = null;
    if (!active || edit?.plan.id !== active.planId || sameValues(active.before, active.values)) return;
    const next = withStep({ ...edit, values: active.before }, active.before, active.values);
    setEdit(next);
    const layout = edit.plan.layout;
    if (onSaved && active.automatic && layout && active.values.xM !== null && active.values.yM !== null) {
      void write(next, { ...layout, x_m: active.values.xM, y_m: active.values.yM }, false, onSaved, true);
    }
  };

  return {
    edit, saving, error, recovery, reloadConflict, problem, start, startCreation, change, changeDirection, endTyping, beginGesture, changeByGesture, endGesture, cancelGesture, nudge, close, escape, refreshSaved,
    confirmation, dismissConfirmation: () => setConfirmation(null),
    save, undo: () => step('undo'), redo: () => step('redo'),
    canUndo: Boolean(edit?.history?.past.length), canRedo: Boolean(edit?.history?.future.length),
  };
}
