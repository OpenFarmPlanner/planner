import { useCallback, useEffect, useState } from 'react';
import { publicLibraryModeratorRequestAPI } from '../api/api';
import type { PublicLibraryModeratorRequest, PublicLibraryModeratorRequestMine } from '../api/types';

const NO_ROLE: PublicLibraryModeratorRequestMine = { is_moderator: false, request: null };

export interface ModeratorRole {
  /** `null` until the first answer. */
  status: PublicLibraryModeratorRequestMine | null;
  reload: () => Promise<void>;
  /** Shows a just-sent application without another request. */
  showApplication: (request: PublicLibraryModeratorRequest) => void;
}

/** The signed-in account's moderator role, open invitation and last application. */
export function useModeratorRole(): ModeratorRole {
  const [status, setStatus] = useState<PublicLibraryModeratorRequestMine | null>(null);

  const reload = useCallback((): Promise<void> => (
    publicLibraryModeratorRequestAPI.mine()
      .then((response) => setStatus(response.data))
      .catch(() => setStatus((previous) => previous ?? NO_ROLE))
  ), []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const showApplication = useCallback((request: PublicLibraryModeratorRequest): void => {
    setStatus((previous) => ({ ...(previous ?? NO_ROLE), request }));
  }, []);

  return { status, reload, showApplication };
}
