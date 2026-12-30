import { useEffect, useId, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography, type DialogProps } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import { explainGraphicSaveError } from '../api/errors';
import type { GraphicPlacementScene, PlantingPlan } from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import type { EditableCropLayoutPlan } from './cropLayoutPlacement';

export function CropLayoutConversionDialog({ plan, scene, container, onClose, onConverted }: {
  plan: EditableCropLayoutPlan;
  scene?: GraphicPlacementScene;
  container?: DialogProps['container'];
  onClose: () => void;
  onConverted: (plan: PlantingPlan, batchId: number) => void;
}) {
  const { t } = useTranslation(['fields', 'common', 'plantingPlans']);
  const measurements = useMeasurements();
  const titleId = useId();
  const [preview, setPreview] = useState<{ plants: number; area_sqm: number | string; confirmation_token: string }>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    void plantingPlanAPI.previewCropLayoutConversion(plan.id, plan.updated_at, scene).then(({ data }) => {
      if (current) setPreview(data);
    }, failure => {
      if (current) {
        setError(explainGraphicSaveError(failure, t, {
          fallback: t('graphical.cropLayout.saveError'),
          unconfirmedFallback: t('graphical.cropLayout.saveUnconfirmed'),
          operation: 'plan_save',
        }).message);
      }
    });
    return () => { current = false; };
  }, [plan, scene, t]);
  const confirm = async () => {
    if (!preview || saving || error) return;
    setSaving(true);
    try {
      const { data } = await plantingPlanAPI.convertCropLayout(plan.id, plan.updated_at, preview.confirmation_token, scene);
      onConverted(data.plan, data.undo_batch_id);
    } catch (failure) {
      setError(explainGraphicSaveError(failure, t, {
        fallback: t('graphical.cropLayout.saveError'),
        unconfirmedFallback: t('graphical.cropLayout.saveUnconfirmed'),
        operation: 'plan_save',
      }).message);
      setSaving(false);
    }
  };
  return (
    <Dialog open aria-labelledby={titleId} container={container} onClose={saving ? undefined : onClose}>
      <DialogTitle id={titleId}>{t('graphical.cropLayout.conversion.title')}</DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 1 }}>{formatCropDisplayName(plan)}</Typography>
        {error ? (
          <Alert severity="error" sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
            {error}
          </Alert>
        ) : preview ? <>
          <Typography>{t('graphical.cropLayout.conversion.preview', {
            count: preview.plants, plants: formatLocalizedNumber(preview.plants, measurements.locale),
            area: measurements.number(Number(preview.area_sqm), 'area'), unit: measurements.unit('area'),
          })}</Typography>
          <Typography sx={{ mt: 1 }}>{t('graphical.cropLayout.conversion.details')}</Typography>
        </> : <Typography role="status">{t('common:messages.loading')}</Typography>}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={onClose} disabled={saving} autoFocus sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
        <Button onClick={() => { void confirm(); }} disabled={saving || !preview || Boolean(error)} variant="contained"
          sx={{ minHeight: 44 }}>{t('graphical.cropLayout.conversion.title')}</Button>
      </DialogActions>
    </Dialog>
  );
}
