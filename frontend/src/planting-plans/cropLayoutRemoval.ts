import type { TFunction } from 'i18next';
import { plantingPlanAPI } from '../api/api';
import type { GraphicPlacementScene } from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';
import type { EditableCropLayoutPlan } from './cropLayoutPlacement';

export interface CropLayoutRemovalFailure {
  error: string;
  needsRefresh: boolean;
}

export type CropLayoutRemovalResult = { batchId: number | null } | { failure: CropLayoutRemovalFailure };

/** Remove only the plan's graphical placement through the checked preview and save. */
export async function removeCropLayoutPlacement(
  plan: EditableCropLayoutPlan, t: TFunction, scene?: GraphicPlacementScene,
): Promise<CropLayoutRemovalResult> {
  try {
    const { id, updated_at } = plan;
    const preview = await plantingPlanAPI.previewCropLayoutPlacement(id, null, updated_at, undefined, scene);
    const result = await plantingPlanAPI.saveCropLayoutPlacement(
      id, null, updated_at, preview.data.after, undefined, preview.data.confirmation_token, scene,
    );
    return { batchId: result.data.undo_batch_id };
  } catch (failure) {
    const conflict = readGraphicConflict(failure);
    return { failure: {
      needsRefresh: Boolean(conflict),
      error: conflict ? graphicConflictMessage(t, conflict, 'remove')
        : extractApiErrorMessage(failure, t, t('fields:graphical.cropLayout.saveError')),
    } };
  }
}
