import { useRef, useState } from 'react';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { CropLayoutPlacementPreview, CropLayoutSpacingInput, PlantLayout, PlantingPlan } from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';
import { useTranslation } from '../i18n';
import { generateRows, layoutRect, type RowDirection } from '../planting-plans/plantLayouts';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';

/** A layout rectangle in metres in the bed frame; null while an input does not parse. */
interface CropLayoutDimensions {
  xM: number | null;
  yM: number | null;
  widthM: number | null;
  lengthM: number | null;
}

export interface CropLayoutValues extends CropLayoutDimensions {
  direction?: RowDirection;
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
}

export interface CropLayoutEdit {
  plan: PlantingPlan & { id: number };
  name: string;
  locationId: number;
  bed: { widthM: number; lengthM: number };
  original: CropLayoutValues;
  values: CropLayoutValues;
  placingExisting?: boolean;
  creation?: CropLayoutCreation;
  /** A deliberate command, not a selection, moves the focus to the inputs. */
  focusInputs: boolean;
  /** Undo and redo of the draft (#1780): one step per drag, resize or field's typed value. */
  history?: DraftHistory<CropLayoutValues>;
}

/** Rounding slack when a layout ends exactly at the bed edge, as on the server. */
const TOLERANCE_M = 0.005;

const sameValues = (a: CropLayoutValues, b: CropLayoutValues) => (
  a.xM === b.xM && a.yM === b.yM && a.widthM === b.widthM && a.lengthM === b.lengthM && a.direction === b.direction
  && a.inRowSpacingM === b.inRowSpacingM && a.rowSpacingM === b.rowSpacingM && a.marginM === b.marginM
);

export const cropLayoutChanged = (edit: CropLayoutEdit) => !sameValues(edit.values, edit.original);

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
  if (edit.plan.layout?.kind !== 'rows' || !rect || !spacing || edit.values.marginM === null) return null;
  return generateRows({
    widthM: rect.width, lengthM: rect.height, direction: edit.values.direction ?? 'along_length',
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m,
    marginM: edit.values.marginM,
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
type SavedCropLayout = (batchId: number | null, message: string) => void;
const NEW_CROP_LAYOUT_ID = -1;

export function useCropLayoutEdit() {
  const { t } = useTranslation(['fields', 'plantingPlans']);
  const [edit, setEdit] = useState<CropLayoutEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<CropLayoutPlacementPreview | null>(null);

  // A typed value is one step until its input loses the focus; a gesture is one step from start to end.
  const typing = useRef(false);
  const gestureStart = useRef<CropLayoutValues | null>(null);

  const start = (plan: PlantingPlan & { id: number }, bed: { widthM: number; lengthM: number },
    locationId: number, focusInputs = false, placingExisting = false, creation?: CropLayoutCreation) => {
    if (placingExisting) plan = { ...plan, layout: proposeCropLayout(plan, bed) };
    if (!plan.layout) return;
    if (edit?.plan.id === plan.id) {
      if (focusInputs) setEdit({ ...edit, focusInputs });
      return;
    }
    const rect = layoutRect(plan.layout);
    const original: CropLayoutValues = {
      xM: rect.x, yM: rect.y, widthM: rect.width, lengthM: rect.height,
      ...(plan.layout.kind === 'rows' && {
        direction: plan.layout.direction ?? 'along_length',
        inRowSpacingM: plan.layout_spacing?.in_row_m ?? null,
        rowSpacingM: plan.layout_spacing?.row_m ?? null,
        marginM: plan.layout.margin_m == null ? undefined : Number(plan.layout.margin_m),
      }),
    };
    typing.current = false;
    setError(null);
    setConfirmation(null);
    setEdit({ plan, name: creation?.name ?? formatCropDisplayName(plan), locationId, bed, original, values: original,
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
    setEdit(current => current && (startsStep ? withStep(current, current.values, values) : { ...current, values }));
  };
  const changeDirection = (direction: RowDirection | ((previous: RowDirection) => RowDirection)) => {
    typing.current = false;
    setEdit(current => current?.plan.layout?.kind === 'rows'
      ? withStep(current, current.values, {
        ...current.values,
        direction: typeof direction === 'function' ? direction(current.values.direction ?? 'along_length') : direction,
      }) : current);
  };
  const endTyping = () => { typing.current = false; };
  const beginGesture = () => {
    typing.current = false;
    gestureStart.current = edit?.values ?? null;
  };
  /** A drag or resize on the canvas, recorded as one step when it ends. */
  const changeByGesture = (dimensions: CropLayoutDimensions) => setEdit(current => current
    && { ...current, values: { ...current.values, ...dimensions } });
  const endGesture = () => {
    const before = gestureStart.current;
    gestureStart.current = null;
    if (before) setEdit(current => current && withStep({ ...current, values: before }, before, current.values));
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
    typing.current = false;
    setEdit(null);
    setError(null);
    setConfirmation(null);
  };
  /** Escape first drops unsaved values and their history, then closes. */
  const escape = () => {
    typing.current = false;
    if (edit && cropLayoutChanged(edit)) setEdit({ ...edit, values: edit.original, history: undefined });
    else close();
  };
  const problem = (() => {
    if (!edit) return null;
    const rect = cropLayoutRect(edit.values);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (rect.x + rect.width > edit.bed.widthM + TOLERANCE_M || rect.y + rect.height > edit.bed.lengthM + TOLERANCE_M) {
      return t('fields:graphical.cropLayout.outside');
    }
    if (edit.values.direction && !cropLayoutSpacing(edit.values)) return t('plantingPlans:placement.needsSpacing');
    const rows = cropLayoutRows(edit);
    return rows && !rows.rowCount ? t('plantingPlans:placement.noFit') : null;
  })();

  const create = async (layout: PlantLayout, onCreated: (plan: PlantingPlan) => void) => {
    if (!edit?.creation || saving) return;
    const { inRowSpacingM, rowSpacingM } = edit.values;
    setSaving(true);
    setError(null);
    try {
      const { data } = await plantingPlanAPI.create({
        ...edit.creation.input, layout,
        ...(inRowSpacingM && inRowSpacingM !== edit.original.inRowSpacingM && { in_row_spacing_m: inRowSpacingM }),
        ...(rowSpacingM && rowSpacingM !== edit.original.rowSpacingM && { row_spacing_m: rowSpacingM }),
      });
      close();
      onCreated(data);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')));
    } finally {
      setSaving(false);
    }
  };

  const write = async (layout: PlantLayout, confirm: boolean, onSaved: SavedCropLayout) => {
    if (!edit?.plan.updated_at || saving) return;
    const { id, updated_at } = edit.plan;
    const spacing: CropLayoutSpacingInput = {};
    const { inRowSpacingM, rowSpacingM } = edit.values;
    if (inRowSpacingM && inRowSpacingM !== edit.original.inRowSpacingM) spacing.in_row_spacing_m = inRowSpacingM;
    if (rowSpacingM && rowSpacingM !== edit.original.rowSpacingM) spacing.row_spacing_m = rowSpacingM;
    setSaving(true);
    setError(null);
    try {
      const preview = confirm && confirmation
        ? confirmation : (await plantingPlanAPI.previewCropLayoutPlacement(id, layout, updated_at, spacing)).data;
      const { before, after } = preview;
      const changed = before.area_sqm !== after.area_sqm || before.row_count !== after.row_count
        || before.row_metres !== after.row_metres || before.plants !== after.plants;
      if (changed && !confirm) {
        setConfirmation(preview);
        return;
      }
      setConfirmation(null);
      const result = await plantingPlanAPI.saveCropLayoutPlacement(id, layout, updated_at, after, spacing);
      close();
      onSaved(result.data.undo_batch_id, t('fields:graphical.cropLayout.saved', { name: edit.name }));
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')));
    } finally {
      setSaving(false);
    }
  };
  const save = (onSaved: SavedCropLayout, confirm = false, onCreated?: (plan: PlantingPlan) => void) => {
    const rect = edit && cropLayoutRect(edit.values);
    if (!edit?.plan.layout || !rect || problem || edit.values.marginM === null) return Promise.resolve();
    const layout = {
      ...edit.plan.layout, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
      ...(edit.plan.layout.kind === 'rows' && { direction: edit.values.direction ?? 'along_length', margin_m: edit.values.marginM ?? null }),
    };
    return onCreated && edit.creation ? create(layout, onCreated) : write(layout, confirm, onSaved);
  };

  return {
    edit, saving, error, problem, start, startCreation, change, changeDirection, endTyping, beginGesture, changeByGesture, endGesture, close, escape,
    confirmation, dismissConfirmation: () => setConfirmation(null),
    save, undo: () => step('undo'), redo: () => step('redo'),
    canUndo: Boolean(edit?.history?.past.length), canRedo: Boolean(edit?.history?.future.length),
  };
}
