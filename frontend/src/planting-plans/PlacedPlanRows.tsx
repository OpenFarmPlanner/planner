import { useEffect } from 'react';
import useEventCallback from '@mui/utils/useEventCallback';
import type { PlantingPlanDetail } from '../api/types';
import { GraphicalCropLayoutToolbar } from '../pages/GraphicalCropLayoutToolbar';
import { layoutRect } from './plantLayouts';
import { cropLayoutChanged, useCropLayoutEdit } from '../pages/useCropLayoutEdit';

/** A positioned bed plan uses the same checked allocation preview and undo as Graphic. */
export function PlacedPlanRows({ plan, projectId, onSaved, onDirtyChange }: {
  plan: PlantingPlanDetail;
  projectId: number;
  onSaved: (batchId: number | null, message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const layout = useCropLayoutEdit();
  const open = useEventCallback(() => {
    if (!plan.layout || !plan.layout_location_id) return;
    const rect = layoutRect(plan.layout);
    // Details can change row settings only. When the historical bed dimensions
    // are unknown, the saved rectangle still provides exact bounds for this edit.
    layout.start(plan, {
      widthM: plan.bed_dimensions?.width_m ?? rect.x + rect.width,
      lengthM: plan.bed_dimensions?.length_m ?? rect.y + rect.height,
    }, plan.layout_location_id);
  });
  const edit = layout.edit;
  useEffect(() => { if (!edit) open(); }, [edit, open]);
  const dirty = Boolean(edit && cropLayoutChanged(edit));
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  if (!edit) return null;
  return <GraphicalCropLayoutToolbar edit={edit} projectId={projectId} rowSettingsOnly
    areaEstimate={plan.area_estimate_plants_count} targetName={plan.bed_name ?? undefined}
    saving={layout.saving} error={layout.error} problem={layout.problem}
    onChange={layout.change} onChangeDirection={layout.changeDirection} onInputsBlur={layout.endTyping}
    onSave={() => { void layout.save(onSaved); }} onCancel={layout.close} onEscape={layout.escape}
    confirmation={layout.confirmation} onConfirm={() => { void layout.save(onSaved, true); }}
    onDismissConfirmation={layout.dismissConfirmation}
    recovery={layout.recovery ? { draft: layout.recovery === 'draft', onReload: () => { void layout.reloadConflict(); } } : undefined}
    history={{ canUndo: layout.canUndo, canRedo: layout.canRedo, onUndo: layout.undo, onRedo: layout.redo }} />;
}
