import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { hasApplicationErrorSite, reportRuntimeIncident } from '../../runtime/runtimeIncidents';
import { isDynamicImportLoadError, recoverUnlessPageIsUnloading, reloadOnceForDynamicImportError, watchPageUnload } from '../../runtime/chunkLoadErrors';
import RuntimeErrorState from './RuntimeErrorState';

interface GlobalRuntimeErrorHandlerProps {
  children: ReactNode;
}

export default function GlobalRuntimeErrorHandler({ children }: GlobalRuntimeErrorHandlerProps) {
  const [failure, setFailure] = useState<'routeError' | 'applicationUpdated'>();

  const handleDynamicImportError = useCallback((error: unknown, filename?: string, vitePreload = false) => {
    if (!isDynamicImportLoadError(error)) {
      return;
    }

    recoverUnlessPageIsUnloading(() => {
      if (!reloadOnceForDynamicImportError(error)) {
        if (vitePreload || hasApplicationErrorSite(error, filename)) {
          reportRuntimeIncident(error, 'chunk_recovery', filename);
        }
        setFailure('applicationUpdated');
      }
    });
  }, []);

  useEffect(() => watchPageUnload(), []);

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      const error = event.error ?? event.message;
      if (!isDynamicImportLoadError(error)) {
        recoverUnlessPageIsUnloading(() => {
          if (reportRuntimeIncident(error, 'application_error', event.filename)) setFailure('routeError');
        });
        return;
      }

      event.preventDefault();
      handleDynamicImportError(error, event.filename);
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (!isDynamicImportLoadError(event.reason)) {
        recoverUnlessPageIsUnloading(() => {
          if (reportRuntimeIncident(event.reason, 'application_rejection')) setFailure('routeError');
        });
        return;
      }

      event.preventDefault();
      handleDynamicImportError(event.reason);
    };

    const handleVitePreloadError = (event: Event) => {
      event.preventDefault();
      const payload = (event as CustomEvent<unknown>).detail
        ?? (event as Event & { payload?: unknown }).payload
        ?? 'vite:preloadError';
      handleDynamicImportError(payload, undefined, true);
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    window.addEventListener('vite:preloadError', handleVitePreloadError);

    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      window.removeEventListener('vite:preloadError', handleVitePreloadError);
    };
  }, [handleDynamicImportError]);

  if (failure) {
    return <RuntimeErrorState variant={failure} />;
  }

  return children;
}
