import { useEffect, useState } from 'react';

import { cropSpeciesAPI } from '../api/api';
import type { CropSpecies } from '../api/types';

const EMPTY_GROUPS: CropSpecies[] = [];

/**
 * Load all published crop species flagged as species groups (Sammelarten).
 * `failed` tells an empty list after a failed request apart from "no groups".
 */
export function useSpeciesGroups(enabled = true): {
  speciesGroups: CropSpecies[];
  loading: boolean;
  failed: boolean;
} {
  const [state, setState] = useState<{ loaded: boolean; failed: boolean; items: CropSpecies[] }>({
    loaded: false,
    failed: false,
    items: EMPTY_GROUPS,
  });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    cropSpeciesAPI.list({ is_species_group: true, page_size: 200 }, controller.signal)
      .then((response) => {
        if (!cancelled) {
          setState({ loaded: true, failed: false, items: response.data.results ?? EMPTY_GROUPS });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ loaded: true, failed: true, items: EMPTY_GROUPS });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled]);

  return {
    speciesGroups: enabled ? state.items : EMPTY_GROUPS,
    loading: enabled && !state.loaded,
    failed: enabled && state.failed,
  };
}
