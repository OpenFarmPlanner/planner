/**
 * Shared state for the "Aktualisierung aus der Bibliothek" diff dialog.
 *
 * The dialog has two entry points on the same crop — the badge row's "Kultur
 * aktualisieren" button and, after a decline, its "Update abgelehnt" chip
 * (both `CropLibraryActionButton`) — so the loading/apply/reject state cannot
 * live inside either of them. The owning page holds this controller once and
 * hands it to the button and the dialog alike.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import { cropAPI, publicCropAPI } from '../api/api';
import type { Crop, CropPublicUpdate } from '../api/types';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { extractApiErrorCode } from '../api/errors';
import { readCropLibrarySyncFlags, type CropLibrarySyncFlags } from './cropLibraryAction';
import { describeLibraryPinError } from './libraryFieldPin';
import { getCropDisplayName } from './cropDisplay';

export interface PublicCropUpdateDecision {
  unpinFields?: string[];
  pinFields?: string[];
}

interface LoadedPublicCropUpdate {
  cropId: number;
  cropName: string;
  data: CropPublicUpdate;
}

export interface PublicCropUpdateController extends CropLibrarySyncFlags {
  /** The loaded diff while the dialog is open, `null` while it is closed. */
  update: CropPublicUpdate | null;
  isLoading: boolean;
  isApplying: boolean;
  isRejecting: boolean;
  openDiff: () => void;
  closeDiff: () => void;
  /**
   * Takes the update over. `unpinFields` releases those locally pinned fields
   * so they take the new library value too; other pins keep the local value.
   * `pinFields` keeps those differing fields locally ("Nur lokal") and pins them.
   */
  applyUpdate: (decision?: PublicCropUpdateDecision) => void;
  rejectUpdate: () => void;
}

export function usePublicCropUpdate(
  crop: Crop | null | undefined,
  onUpdated?: () => void,
): PublicCropUpdateController {
  const { t } = useTranslation(['crops', 'common']);
  const [loaded, setLoaded] = useState<LoadedPublicCropUpdate | null>(null);
  const [loadingCropId, setLoadingCropId] = useState<number | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [isRejecting, setIsRejecting] = useState(false);

  const cropId = crop?.id;
  const cropName = getCropDisplayName(crop ?? {});
  const { hasOpenUpdate, isRejected } = readCropLibrarySyncFlags(crop);

  const activeCropIdRef = useRef<number | undefined>(cropId);
  const loadSeqRef = useRef(0);
  useEffect(() => {
    activeCropIdRef.current = cropId;
    loadSeqRef.current += 1;
  }, [cropId]);

  const currentLoaded = loaded && loaded.cropId === cropId ? loaded : null;
  const update = currentLoaded?.data ?? null;
  const isLoading = loadingCropId !== null && loadingCropId === cropId;

  const openDiff = useCallback((): void => {
    if (!cropId) {
      return;
    }
    const requestedCropId = cropId;
    const requestedCropName = cropName;
    const seq = ++loadSeqRef.current;
    setLoadingCropId(requestedCropId);
    void cropAPI.publicUpdate(requestedCropId)
      .then((response) => {
        if (loadSeqRef.current !== seq || activeCropIdRef.current !== requestedCropId) {
          return;
        }
        if (!response.data.available) {
          // The entry moved on (or back) between the list load and this click.
          showGlobalSnackbar({ message: t('library.publicUpdate.gone'), severity: 'info' });
          onUpdated?.();
          return;
        }
        setLoaded({ cropId: requestedCropId, cropName: requestedCropName, data: response.data });
      })
      .catch(() => {
        if (loadSeqRef.current !== seq || activeCropIdRef.current !== requestedCropId) {
          return;
        }
        showGlobalSnackbar({ message: t('library.publicUpdate.loadError'), severity: 'error' });
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoadingCropId(null);
        }
      });
  }, [cropId, cropName, onUpdated, t]);

  const closeDiff = useCallback((): void => {
    if (isApplying || isRejecting) {
      return;
    }
    loadSeqRef.current += 1;
    setLoadingCropId(null);
    setLoaded(null);
  }, [isApplying, isRejecting]);

  const applyUpdate = useCallback((decision: PublicCropUpdateDecision = {}): void => {
    const targetCropId = currentLoaded?.cropId;
    const targetUpdate = currentLoaded?.data;
    const publicCropId = targetUpdate?.public_crop_id;
    if (!publicCropId || !targetCropId) {
      return;
    }
    const targetName = targetUpdate.public_crop_name ?? currentLoaded.cropName;
    setIsApplying(true);
    void publicCropAPI.importToProject(publicCropId, 'update', {
      ...decision,
      baseVersion: targetUpdate.public_version,
      targetCropId,
    })
      .then(() => {
        showGlobalSnackbar({
          message: t('library.publicUpdate.applied', { name: targetName }),
          severity: 'success',
        });
        setLoaded((prev) => (prev?.cropId === targetCropId ? null : prev));
        onUpdated?.();
      })
      .catch((error: unknown) => {
        if (extractApiErrorCode(error) === 'stale_public_crop_version') {
          // The library moved on since the dialog loaded: nothing was applied,
          // so close it and let the user review the new version.
          showGlobalSnackbar({ message: t('library.publicUpdate.staleError'), severity: 'info' });
          setLoaded((prev) => (prev?.cropId === targetCropId ? null : prev));
          onUpdated?.();
          return;
        }
        const code = extractApiErrorCode(error);
        showGlobalSnackbar({
          message: describeLibraryPinError(code, t) ?? t('library.publicUpdate.applyError'),
          severity: 'error',
        });
      })
      .finally(() => {
        setIsApplying(false);
      });
  }, [currentLoaded, onUpdated, t]);

  const rejectUpdate = useCallback((): void => {
    const targetCropId = currentLoaded?.cropId;
    if (!targetCropId) {
      return;
    }
    const targetName = currentLoaded.data.public_crop_name ?? currentLoaded.cropName;
    setIsRejecting(true);
    void cropAPI.rejectPublicUpdate(targetCropId)
      .then(() => {
        showGlobalSnackbar({
          message: t('library.publicUpdate.rejected', { name: targetName }),
          severity: 'info',
        });
        setLoaded((prev) => (prev?.cropId === targetCropId ? null : prev));
        onUpdated?.();
      })
      .catch(() => {
        showGlobalSnackbar({ message: t('library.publicUpdate.rejectError'), severity: 'error' });
      })
      .finally(() => {
        setIsRejecting(false);
      });
  }, [currentLoaded, onUpdated, t]);

  return {
    update,
    hasOpenUpdate,
    isRejected,
    isLoading,
    isApplying,
    isRejecting,
    openDiff,
    closeDiff,
    applyUpdate,
    rejectUpdate,
  };
}
