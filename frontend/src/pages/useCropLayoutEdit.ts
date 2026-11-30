import { useState } from 'react';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { PlantingPlan } from '../api/types';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { useTranslation } from '../i18n';
import { generateRows, layoutRect } from '../planting-plans/plantLayouts';

/** A layout rectangle in metres in the bed frame; null while an input does not parse. */
export interface CropLayoutValues {
  xM: number | null;
  yM: number | null;
  widthM: number | null;
  lengthM: number | null;
}

export interface CropLayoutEdit {
  plan: PlantingPlan & { id: number };
  name: string;
  locationId: number;
  bed: { widthM: number; lengthM: number };
  original: CropLayoutValues;
  values: CropLayoutValues;
  /** A deliberate command, not a selection, moves the focus to the inputs. */
  focusInputs: boolean;
}

/** Rounding slack when a layout ends exactly at the bed edge, as on the server. */
const TOLERANCE_M = 0.005;

const sameValues = (a: CropLayoutValues, b: CropLayoutValues) => (
  a.xM === b.xM && a.yM === b.yM && a.widthM === b.widthM && a.lengthM === b.lengthM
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
  const spacing = edit.plan.layout_spacing;
  if (edit.plan.layout?.kind !== 'rows' || !rect || !spacing) return null;
  const margin = edit.plan.layout.margin_m;
  return generateRows({
    widthM: rect.width, lengthM: rect.height, direction: edit.plan.layout.direction ?? 'along_length',
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m,
    marginM: margin === null || margin === undefined ? null : Number(margin),
  });
}

/**
 * Editing a placed crop layout in Graphic (#1582): selecting it shows its
 * values above the canvas and writes nothing; Save sends the moved or resized
 * rectangle, Remove placement keeps the plan with its area and rows.
 */
export function useCropLayoutEdit(onSaved: () => void) {
  const { t } = useTranslation(['fields', 'plantingPlans']);
  const [edit, setEdit] = useState<CropLayoutEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = (plan: PlantingPlan & { id: number }, bed: { widthM: number; lengthM: number },
    locationId: number, focusInputs = false) => {
    if (!plan.layout) return;
    if (edit?.plan.id === plan.id) {
      if (focusInputs) setEdit({ ...edit, focusInputs });
      return;
    }
    const rect = layoutRect(plan.layout);
    const original = { xM: rect.x, yM: rect.y, widthM: rect.width, lengthM: rect.height };
    setError(null);
    setEdit({ plan, name: plan.crop_name ?? '', locationId, bed, original, values: original, focusInputs });
  };
  const change = (values: CropLayoutValues) => setEdit(current => current && { ...current, values });
  const close = () => {
    setEdit(null);
    setError(null);
  };
  /** Escape first drops unsaved values, then closes. */
  const escape = () => {
    if (edit && cropLayoutChanged(edit)) change(edit.original);
    else close();
  };
  const problem = (() => {
    if (!edit) return null;
    const rect = cropLayoutRect(edit.values);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    if (rect.x + rect.width > edit.bed.widthM + TOLERANCE_M || rect.y + rect.height > edit.bed.lengthM + TOLERANCE_M) {
      return t('fields:graphical.cropLayout.outside');
    }
    const rows = cropLayoutRows(edit);
    return rows && !rows.rowCount ? t('plantingPlans:placement.noFit') : null;
  })();

  const write = async (layout: PlantingPlan['layout'], message: string) => {
    if (!edit) return;
    setSaving(true);
    setError(null);
    try {
      await plantingPlanAPI.patch(edit.plan.id, { layout });
      close();
      onSaved();
      showGlobalSnackbar({ severity: 'success', message });
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')));
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const rect = edit && cropLayoutRect(edit.values);
    if (!edit?.plan.layout || !rect || problem) return Promise.resolve();
    return write({
      ...edit.plan.layout, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
    }, t('fields:graphical.cropLayout.saved', { name: edit.name }));
  };
  const remove = () => (edit
    ? write(null, t('fields:graphical.cropLayout.removed', { name: edit.name })) : Promise.resolve());

  return { edit, saving, error, problem, start, change, close, escape, save, remove };
}
