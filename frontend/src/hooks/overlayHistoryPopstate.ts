type PopstateInterceptor = (event: PopStateEvent) => void;

const interceptors = new Set<PopstateInterceptor>();
let installed = false;

function handleWindowPopState(event: PopStateEvent): void {
  for (const interceptor of [...interceptors]) {
    interceptor(event);
  }
}

/**
 * Registers a single capture-phase `popstate` listener on `window`.
 *
 * Call this before mounting the router so overlay history cleanup runs before
 * React Router's own `popstate` listener: on `window`, `popstate` fires in the
 * `AT_TARGET` phase, where listeners run in registration order regardless of
 * `{ capture: true }`.
 */
export function installOverlayHistoryPopstateGuard(): void {
  if (installed || typeof window === 'undefined') {
    return;
  }
  window.addEventListener('popstate', handleWindowPopState, { capture: true });
  installed = true;
}

export function registerOverlayPopstateInterceptor(interceptor: PopstateInterceptor): () => void {
  installOverlayHistoryPopstateGuard();
  interceptors.add(interceptor);
  return () => {
    interceptors.delete(interceptor);
  };
}
