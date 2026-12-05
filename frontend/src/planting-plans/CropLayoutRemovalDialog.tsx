import { useId, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography, type DialogProps } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import type { GraphicPlacementScene } from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useTranslation } from '../i18n';
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';
import { canModifyCropLayout, type EditableCropLayoutPlan } from './cropLayoutPlacement';

export function CropLayoutRemovalDialog({ plan, onCancel, onRemoved, container, scene }: {
  plan: EditableCropLayoutPlan;
  onCancel: () => void;
  onRemoved: (batchId: number | null, message: string) => void;
  container?: DialogProps['container'];
  scene?: GraphicPlacementScene;
}) {
  const { t } = useTranslation(['fields', 'common']);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [current, setCurrent] = useState(plan);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const titleId = useId();
  const descriptionId = useId();
  const name = formatCropDisplayName(current);
  const refresh = async () => {
    setSaving(true);
    try {
      const { data } = await plantingPlanAPI.get(current.id);
      if (!canModifyCropLayout(data, plan.season ?? undefined) || !data.layout || data.updated_at < current.updated_at) {
        setError(t('graphical.cropLayout.unavailable'));
        return;
      }
      setCurrent(data);
      setError(undefined);
      setNeedsRefresh(false);
    } catch {
      setError(t('graphicConflict.reloadFailed'));
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const { id, updated_at } = current;
      const preview = await plantingPlanAPI.previewCropLayoutPlacement(id, null, updated_at, undefined, scene);
      const result = await plantingPlanAPI.saveCropLayoutPlacement(
        id, null, updated_at, preview.data.after, undefined, preview.data.confirmation_token, scene,
      );
      onRemoved(result.data.undo_batch_id, t('graphical.cropLayout.removed', { name }));
    } catch (failure) {
      const conflict = readGraphicConflict(failure);
      setNeedsRefresh(Boolean(conflict));
      setError(conflict ? graphicConflictMessage(t, conflict, 'remove')
        : extractApiErrorMessage(failure, t, t('graphical.cropLayout.saveError')));
      setSaving(false);
    }
  };
  return (
    <Dialog open aria-labelledby={titleId} aria-describedby={descriptionId} container={container}
      onClose={saving ? undefined : onCancel}>
      <DialogTitle id={titleId}>{t('graphical.cropLayout.remove')}</DialogTitle>
      <DialogContent>
        <Typography id={descriptionId}>{t('graphical.cropLayout.confirmRemove', { name })}</Typography>
        {error && <Alert severity="error" sx={{ mt: 1 }} action={needsRefresh && (
          <Button color="inherit" size="small" onClick={() => { void refresh(); }} disabled={saving}>
            {t('graphicConflict.refresh')}
          </Button>
        )}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={saving} autoFocus>{t('common:actions.cancel')}</Button>
        <Button disabled={saving || needsRefresh} variant="contained" color="warning" onClick={() => { void remove(); }}>
          {t('graphical.cropLayout.remove')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
