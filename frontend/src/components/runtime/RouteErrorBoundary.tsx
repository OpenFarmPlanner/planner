import { useEffect, useRef, useState } from 'react';
import { useHref, useLocation, useMatches, useRouteError } from 'react-router';
import { useTranslation } from '../../i18n';
import RouteLanguageSync from '../../i18n/RouteLanguageSync';
import { usePublicPagePath } from '../../seo/usePublicPagePath';
import { reportRuntimeIncident } from '../../runtime/runtimeIncidents';
import RuntimeErrorState, {
  type RuntimeErrorSecondaryAction,
  type RuntimeErrorSurface,
} from './RuntimeErrorState';
import {
  isDynamicImportLoadError,
  recoverUnlessPageIsUnloading,
  reloadPage,
  routeLoadRetryIsAvailable,
  shouldAutomaticallyReloadForRouteLoadError,
} from '../../runtime/chunkLoadErrors';

export interface RouteErrorBoundaryProps {
  surface?: RuntimeErrorSurface;
}

const APP_DASHBOARD_PATH = '/app/dashboard';

function normalizePathname(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

export default function RouteErrorBoundary({ surface = 'page' }: RouteErrorBoundaryProps) {
  const error = useRouteError();
  const location = useLocation();
  const { t } = useTranslation('common');
  const publicHomePath = usePublicPagePath('home');
  const dashboardHref = useHref(APP_DASHBOARD_PATH);
  const publicHomeHref = useHref(publicHomePath);
  const handle = useMatches().at(-1)?.handle;
  const area = handle && typeof handle === 'object' && 'incidentArea' in handle
    ? handle.incidentArea : undefined;
  const isApplicationUpdateError = isDynamicImportLoadError(error);
  const routeKey = `${location.pathname}${location.search}`;
  // Seed synchronously from a read-only peek so a permanently broken chunk
  // (retry budget already spent on the previous load) paints the fallback on
  // the first render instead of flashing a blank screen for one frame. The
  // budget itself is still claimed exactly once, in the effect below.
  const [reloadState, setReloadState] = useState(() => ({
    routeKey,
    isReloading: isApplicationUpdateError && routeLoadRetryIsAvailable(routeKey),
  }));
  const isReloading =
    reloadState.routeKey === routeKey
      ? reloadState.isReloading
      : isApplicationUpdateError && routeLoadRetryIsAvailable(routeKey);
  // StrictMode invokes effects twice in development; tracking the claimed
  // (error, routeKey) pair plus the session-storage guard keep the reload to a
  // single attempt while still handling navigation to another failing route.
  const claimedErrorRef = useRef<{ error: unknown; routeKey: string } | null>(null);

  useEffect(() => {
    const claimed = claimedErrorRef.current;
    if (claimed && claimed.error === error && claimed.routeKey === routeKey) {
      return;
    }

    claimedErrorRef.current = { error, routeKey };
    recoverUnlessPageIsUnloading(() => {
      if (!isApplicationUpdateError) {
        reportRuntimeIncident(error, 'route_render', undefined, area);
        setReloadState({ routeKey, isReloading: false });
        return;
      }
      if (shouldAutomaticallyReloadForRouteLoadError(routeKey)) {
        setReloadState({ routeKey, isReloading: true });
        reloadPage();
        return;
      }

      reportRuntimeIncident(error, 'chunk_recovery');
      setReloadState({ routeKey, isReloading: false });
    });
  }, [area, error, isApplicationUpdateError, routeKey]);

  const normalizedPath = normalizePathname(location.pathname);
  const isAppRoute = normalizedPath === '/app' || normalizedPath.startsWith('/app/');
  const isDashboardRoute = normalizedPath === '/app' || normalizedPath === APP_DASHBOARD_PATH;

  const secondaryAction: RuntimeErrorSecondaryAction | undefined =
    surface === 'page' && !isApplicationUpdateError
      ? isAppRoute
        ? isDashboardRoute
          ? undefined
          : { label: t('runtime.goToDashboardAction'), href: dashboardHref }
        : { label: t('runtime.goToHomeAction'), href: publicHomeHref }
      : undefined;

  return (
    <>
      {surface === 'page' && <RouteLanguageSync />}
      {!isReloading && (
        <RuntimeErrorState
          variant={isApplicationUpdateError ? 'applicationUpdated' : 'routeError'}
          surface={surface}
          secondaryAction={secondaryAction}
        />
      )}
    </>
  );
}
