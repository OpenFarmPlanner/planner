import { Button } from '@mui/material';
import type { Crop } from '../../api/types';
import { PublicCropUpdateDialog } from '../../crops/PublicCropUpdateDialog';
import { usePublicCropUpdate } from '../../crops/usePublicCropUpdate';
import { useTranslation } from '../../i18n';

/**
 * Row action of the bulk-import preview for a linked entry with a newer library
 * version. It hands the linked project crop to the existing single-entry update
 * flow (diff dialog with local and pinned values) and never changes the batch plan.
 */
export function BatchImportUpdateAction({ cropId, cropName, displayName, ensureActiveProject, disabled = false, onUpdated }: {
  cropId: number;
  cropName: string;
  displayName: string;
  /** Returns false (and reports it) when the active project is no longer the preview's project. */
  ensureActiveProject: () => boolean;
  /** While the preview reloads after an update, no further update may start. */
  disabled?: boolean;
  onUpdated: () => void;
}) {
  const { t } = useTranslation('crops');
  const crop = { id: cropId, name: cropName, public_update_available: true } as Crop;
  const controller = usePublicCropUpdate(crop, onUpdated);
  // On a project change the comparison closes, so the preview's error is not hidden behind it.
  const inActiveProject = () => {
    if (ensureActiveProject()) return true;
    controller.closeDiff();
    return false;
  };
  const guarded = {
    ...controller,
    applyUpdate: (decision?: Parameters<typeof controller.applyUpdate>[0]) => {
      if (inActiveProject()) controller.applyUpdate(decision);
    },
    rejectUpdate: () => {
      if (inActiveProject()) controller.rejectUpdate();
    },
  };
  return <>
    <Button size="small"
      disabled={disabled}
      aria-label={t('library.batchImport.updateNamed', { name: displayName })}
      onClick={() => { if (!controller.isLoading && ensureActiveProject()) controller.openDiff(); }}>
      {t('library.batchImport.update')}
    </Button>
    <PublicCropUpdateDialog crop={crop} controller={guarded} />
  </>;
}
