import { useEffect, useReducer, useState } from 'react';
import { publicCropAPI } from '../../api/api';
import type { PublicCrop } from '../../api/types';
import { countPublicCropVarieties, type PublicCropVarietyCounts } from '../publicCropImportActions';

const NO_VARIETIES = { total: 0, unlinked: 0 };

export function usePublicCropVarietyCounts(crop: PublicCrop | null, activeProjectId?: number | null) {
  const speciesId = crop?.variety?.trim() ? null : crop?.crop_species;
  const [attempt, retry] = useReducer((current: number) => current + 1, 0);
  const [snapshot, setSnapshot] = useState<{
    speciesId: number;
    projectId: typeof activeProjectId;
    attempt: number;
    counts: PublicCropVarietyCounts | null;
  }>();

  useEffect(() => {
    if (!speciesId) return;
    let cancelled = false;
    // The quick browser may contain only search or exact-match results.
    void publicCropAPI.listAll({ crop_species: speciesId }).then(({ results }) => {
      if (!cancelled) setSnapshot({ speciesId, projectId: activeProjectId, attempt, counts: countPublicCropVarieties(results, speciesId) });
    }).catch(() => {
      if (!cancelled) setSnapshot({ speciesId, projectId: activeProjectId, attempt, counts: null });
    });
    return () => { cancelled = true; };
  }, [crop, speciesId, activeProjectId, attempt]);

  const isCurrent = snapshot?.speciesId === speciesId && snapshot?.projectId === activeProjectId && snapshot?.attempt === attempt;
  return { counts: speciesId ? (isCurrent ? snapshot.counts : undefined) : NO_VARIETIES, retry };
}
