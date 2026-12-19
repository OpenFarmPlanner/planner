import { useId, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography, type DialogProps } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import type { GraphicPlacementScene } from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useTranslation } from '../i18n';
import { canModifyCropLayout, type EditableCropLayoutPlan } from './cropLayoutPlacement';
import { removeCropLayoutPlacement, type CropLayoutRemovalFailure } from './cropLayoutRemoval';

/** Confirms removing a placement, or shows why an immediate removal in Graphic failed (#2304). */
export function CropLayoutRemovalDialog({ plan, onCancel, onRemoved, container, scene, failure }: {
  plan: EditableCropLayoutPlan;
  onCancel: () => void;
  onRemoved: (batchId: number | null, message: string) => void;
  container?: DialogProps['container'];
  scene?: GraphicPlacementScene;
  failure?: CropLayoutRemovalFailure;
}) {
  const { t } = useTranslation(['fields', 'common']);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(failure?.error);
  const [current, setCurrent] = useState(plan);
  const [needsRefresh, setNeedsRefresh] = useState(Boolean(failure?.needsRefresh));
  const [retryable, setRetryable] = useState(failure?.retryable ?? true);
  const titleId = useId();
  const descriptionId = useId();
  const name = formatCropDisplayName(current);
  const refresh = async () => {
    setSaving(true);
    try {
      const { data } = await plantingPlanAPI.get(current.id);
      if (!canModifyCropLayout(data, plan.season ?? undefined) || !data.layout || data.updated_at < current.updated_at) {
        setError(t('graphical.cropLayout.unavailable'));
        setRetryable(false);
        return;
      }
      setCurrent(data);
      setError(undefined);
      setNeedsRefresh(false);
      setRetryable(true);
    } catch {
      setError(t('graphicConflict.reloadFailed'));
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    setSaving(true);
    setError(undefined);
    const result = await removeCropLayoutPlacement(current, t, scene);
    if ('batchId' in result) {
      onRemoved(result.batchId, t('graphical.cropLayout.removed', { name }));
      return;
    }
    setNeedsRefresh(result.failure.needsRefresh);
    setRetryable(result.failure.retryable);
    setError(result.failure.error);
    setSaving(false);
  };
  return (
    <Dialog open aria-labelledby={titleId} aria-describedby={descriptionId} container={container}
      onClose={saving ? undefined : onCancel}>
      <DialogTitle id={titleId}>{t('graphical.cropLayout.remove')}</DialogTitle>
      <DialogContent>
        <Typography id={descriptionId}>{t('graphical.cropLayout.confirmRemove', { name })}</Typography>
        {error && <Alert severity="error" sx={{
          mt: 1,
          '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
        }} action={needsRefresh && (
          <Button color="inherit" size="small" onClick={() => { void refresh(); }} disabled={saving}>
            {t('graphicConflict.refresh')}
          </Button>
        )}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} disabled={saving} autoFocus>{t('common:actions.cancel')}</Button>
        <Button disabled={saving || needsRefresh || !retryable} variant="contained" color="warning" onClick={() => { void remove(); }}>
          {t('graphical.cropLayout.remove')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
