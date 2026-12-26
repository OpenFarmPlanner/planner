/**
 * Main application component.
 * 
 * Provides the routing structure and navigation for OpenFarmPlanner.
 * Uses React Router data router for client-side routing with a persistent navigation bar.
 * UI text is in German, code comments remain in English.
 * 
 * @returns The main App component with routing
 */

import { createBrowserRouter, Outlet, redirect, useLocation, useOutletContext, Navigate, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import React, { Suspense, useEffect, useMemo } from 'react';
import ProtectedRoute from './auth/ProtectedRoute';
// Not lazy, unlike the other public/app routes below: `/` is build-time
// prerendered (frontend/build/prerender.ts) to static HTML that already
// contains the hero image, painted and downloading before any JS runs. A
// lazy chunk here would force a `Suspense fallback={null}` boundary that
// wipes that prerendered DOM back to nothing the instant the client bundle
// mounts, and only repaints once this chunk round-trips — which is what
// actually caused the slow landing-page LCP, not missing preload/discovery.
// See docs/seo-and-indexing.md. Cost: ~12 KB (~4 KB gzip) folded into the
// main chunk, which loads before anything else regardless.
import HomePage from './pages/public/HomePage';
import type { RootLayoutOutletContext } from './navigation/topbarTypes';
export type { RootLayoutOutletContext, TopbarContextAction } from './navigation/topbarTypes';
import { buildInvitationAcceptPath } from './pages/invitationAcceptance';
import { resolveRouterBasename } from './routerBasename';
import GlobalRuntimeErrorHandler from './components/runtime/GlobalRuntimeErrorHandler';
import RouteSeo from './seo/RouteSeo';
import RouteLanguageSync from './i18n/RouteLanguageSync';
import { PUBLIC_PAGE_VARIANTS, type PublicPageId } from './seo/seoConfig';
import { MANUAL_CHAPTER_IDS, manualPageId, type ManualPageId } from './manual/manualChapters';
import type { RouteArea } from './api/operatorAlerts';
import RouteErrorBoundary from './components/runtime/RouteErrorBoundary';
import { clearRouteLoadRetry } from './runtime/chunkLoadErrors';


const RootLayout = React.lazy(() => import('./navigation/RootLayout'));
const DemoPage = React.lazy(() => import('./pages/public/DemoPage'));
const ImprintPage = React.lazy(() => import('./pages/public/ImprintPage'));
const AboutPage = React.lazy(() => import('./pages/public/AboutPage'));
const PrivacyPolicyPage = React.lazy(() => import('./pages/public/PrivacyPolicyPage'));
const TermsOfServicePage = React.lazy(() => import('./pages/public/TermsOfServicePage'));
const ManualPage = React.lazy(() => import('./pages/public/ManualPage'));
const LoginPage = React.lazy(() => import('./pages/auth/LoginPage'));
const RegisterPage = React.lazy(() => import('./pages/auth/RegisterPage'));
const ActivatePage = React.lazy(() => import('./pages/auth/ActivatePage'));
const ForgotPasswordPage = React.lazy(() => import('./pages/auth/ForgotPasswordPage'));
const ResetPasswordPage = React.lazy(() => import('./pages/auth/ResetPasswordPage'));
const ConfirmEmailChangePage = React.lazy(() => import('./pages/auth/ConfirmEmailChangePage'));
const ProjectSelectionPage = React.lazy(() => import('./pages/ProjectSelectionPage'));
const AccountSettingsPage = React.lazy(() => import('./pages/AccountSettingsPage'));
const McpOAuthAuthorizePage = React.lazy(() => import('./pages/McpOAuthAuthorizePage'));
const ProjectSettingsPage = React.lazy(() => import('./pages/ProjectSettingsPage'));
const InvitationAcceptPage = React.lazy(() => import('./pages/InvitationAcceptPage'));
const Dashboard = React.lazy(() => import('./pages/Dashboard'));
const Locations = React.lazy(() => import('./pages/Locations'));
const FieldsBedsPage = React.lazy(() => import('./pages/FieldsBedsPage'));
const GrowingAreaDetailPage = React.lazy(() => import('./pages/GrowingAreaDetailPage'));
const Crops = React.lazy(() => import('./pages/Crops'));
const PublicCropLibraryPage = React.lazy(() => import('./crop-library/pages/PublicCropLibraryPage'));
const PublicLibraryModerationPage = React.lazy(() => import('./crop-library/pages/PublicLibraryModerationPage'));
const NotificationHistoryPage = React.lazy(() => import('./notifications/pages/NotificationHistoryPage'));
const PlantingPlansRoute = React.lazy(() => import('./pages/PlantingPlansRoute'));
const GanttChart = React.lazy(() => import('./pages/GanttChart'));
const SeedDemandPage = React.lazy(() => import('./pages/SeedDemand'));
const YoungPlantDemandPage = React.lazy(() => import('./pages/YoungPlantDemand'));
const YieldOverviewPage = React.lazy(() => import('./pages/YieldOverview'));
const HarvestsPage = React.lazy(() => import('./pages/Harvests'));
const Suppliers = React.lazy(() => import('./pages/Suppliers'));

const routeHandle = (incidentArea: RouteArea) => ({ incidentArea });

// One element per registered public page; the router gets one entry per
// language version from the registry, so no public path is listed here.
const PUBLIC_PAGE_ELEMENTS: Record<PublicPageId, React.ReactElement> = {
  home: <HomePage />,
  about: withLazyFallback(<AboutPage />),
  imprint: withLazyFallback(<ImprintPage />),
  privacy: withLazyFallback(<PrivacyPolicyPage />),
  terms: withLazyFallback(<TermsOfServicePage />),
  ...Object.fromEntries(MANUAL_CHAPTER_IDS.map((chapter) => [
    manualPageId(chapter),
    withLazyFallback(<ManualPage chapter={chapter} />),
  ])) as Record<ManualPageId, React.ReactElement>,
};

function buildPublicPageRoutes(): RouteObject[] {
  return PUBLIC_PAGE_VARIANTS.map((variant): RouteObject => (
    variant.path === '/'
      ? { index: true, handle: routeHandle('public'), element: PUBLIC_PAGE_ELEMENTS[variant.page.id] }
      : { path: variant.path.slice(1), handle: routeHandle('public'), element: PUBLIC_PAGE_ELEMENTS[variant.page.id] }
  ));
}

function LegacyInvitationRedirect() {
  const location = useLocation();
  const token = new URLSearchParams(location.search).get('token');
  if (!token) {
    return <Navigate to="/invite/invalid" replace />;
  }
  return <Navigate to={buildInvitationAcceptPath(token)} replace />;
}

function TokenInvitationRedirect() {
  const location = useLocation();
  const token = location.pathname.split('/').pop();
  if (!token) {
    return <Navigate to="/invite/invalid" replace />;
  }
  return <Navigate to={buildInvitationAcceptPath(token)} replace />;
}

// Mounted as a sibling of the lazy element inside the same Suspense boundary,
// so it only commits once that element's chunk has actually loaded. Clearing the
// retry marker any earlier (e.g. from the root layout) would hand every failed
// load a fresh retry budget and reload the page in a loop.
function RouteLoadSuccessMarker() {
  const location = useLocation();

  useEffect(() => {
    clearRouteLoadRetry(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search]);

  return null;
}

function withLazyFallback(element: React.ReactElement): React.ReactElement {
  return (
    <Suspense fallback={null}>
      {element}
      <RouteLoadSuccessMarker />
    </Suspense>
  );
}

function RootSeoLayout() {
  return (
    <>
      <RouteLanguageSync />
      <RouteSeo />
      <Outlet />
    </>
  );
}

// Preserves RootLayoutOutletContext across the nested error boundary segment;
// a pathless route without an element would drop the parent outlet context.
function AppContentOutlet() {
  const outletContext = useOutletContext<RootLayoutOutletContext>();
  return <Outlet context={outletContext} />;
}

function createAppRouter(basename: string) {
  return createBrowserRouter([
    {
      path: '/',
      element: <RootSeoLayout />,
      errorElement: <RouteErrorBoundary />,
      children: [
        ...buildPublicPageRoutes(),
        {
          path: 'demo', handle: routeHandle('public'),
          element: withLazyFallback(<DemoPage />),
        },
        {
          path: 'login', handle: routeHandle('auth'),
          element: withLazyFallback(<LoginPage />),
        },
        {
          path: 'register', handle: routeHandle('auth'),
          element: withLazyFallback(<RegisterPage />),
        },
        {
          path: 'activate', handle: routeHandle('auth'),
          element: withLazyFallback(<ActivatePage />),
        },
        {
          path: 'activate/:uid/:token', handle: routeHandle('auth'),
          element: withLazyFallback(<ActivatePage />),
        },
        {
          path: 'forgot-password', handle: routeHandle('auth'),
          element: withLazyFallback(<ForgotPasswordPage />),
        },
        {
          path: 'reset-password', handle: routeHandle('auth'),
          element: withLazyFallback(<ResetPasswordPage />),
        },
        {
          path: 'confirm-email-change', handle: routeHandle('auth'),
          element: withLazyFallback(<ConfirmEmailChangePage />),
        },
        {
          path: 'invitation', handle: routeHandle('projects'),
          element: <LegacyInvitationRedirect />,
        },
        {
          path: 'invite/accept', handle: routeHandle('projects'),
          element: withLazyFallback(<InvitationAcceptPage />),
        },
        {
          path: 'invite/:token', handle: routeHandle('projects'),
          element: <TokenInvitationRedirect />,
        },
        {
          path: 'app',
          element: <ProtectedRoute />,
          children: [
            {
              path: 'mcp/authorize', handle: routeHandle('auth'),
              element: withLazyFallback(<McpOAuthAuthorizePage />),
            },
            {
              path: '',
              // Without RouteLoadSuccessMarker: child routes inside RootLayout
              // clear their own chunk-load retry marker once their chunk loads.
              element: (
                <Suspense fallback={null}>
                  <RootLayout />
                </Suspense>
              ),
              children: [
                {
                  element: <AppContentOutlet />,
                  errorElement: <RouteErrorBoundary surface="content" />,
                  children: [
                    {
                      index: true,
                      loader: () => redirect('/app/dashboard'),
                    },
                    { path: 'dashboard', handle: routeHandle('dashboard'), element: withLazyFallback(<Dashboard />) },
                    { path: 'locations', handle: routeHandle('areas'), element: withLazyFallback(<Locations />) },
                    { path: 'graphic-planning', handle: routeHandle('areas'), element: withLazyFallback(<FieldsBedsPage />) },
                    { path: 'fields-beds', handle: routeHandle('areas'), element: withLazyFallback(<FieldsBedsPage />) },
                    {
                      path: 'fields-beds/:entityType/:entityId', handle: routeHandle('areas'),
                      element: withLazyFallback(<GrowingAreaDetailPage />),
                    },
                    { path: 'crops', handle: routeHandle('crops'), element: withLazyFallback(<Crops />) },
                    // Deprecated pre-"Crop" route. Bookmarks and pasted links to
                    // it are out in the wild; without this they would fall through
                    // to the catch-all and land on the dashboard. The query string
                    // carries the selection, so it has to survive the redirect.
                    {
                      path: 'cultures', handle: routeHandle('crops'),
                      loader: ({ request }) =>
                        redirect(`/app/crops${new URL(request.url).search}`),
                    },
                    { path: 'crop-library', handle: routeHandle('library'), element: withLazyFallback(<PublicCropLibraryPage />) },
                    { path: 'public-library-moderation', handle: routeHandle('library'), element: withLazyFallback(<PublicLibraryModerationPage />) },
                    { path: 'anbauplaene/:plantingPlanId?', handle: routeHandle('planting_plans'), element: withLazyFallback(<PlantingPlansRoute />) },
                    { path: 'suppliers', handle: routeHandle('suppliers'), element: withLazyFallback(<Suppliers />) },
                    { path: 'planting-plans/:plantingPlanId?', handle: routeHandle('planting_plans'), element: withLazyFallback(<PlantingPlansRoute />) },
                    { path: 'gantt-chart', handle: routeHandle('calendar'), element: withLazyFallback(<GanttChart />) },
                    { path: 'yield-overview', handle: routeHandle('harvest'), element: withLazyFallback(<YieldOverviewPage />) },
                    { path: 'harvests', handle: routeHandle('harvest'), element: withLazyFallback(<HarvestsPage />) },
                    { path: 'seed-demand', handle: routeHandle('demand'), element: withLazyFallback(<SeedDemandPage />) },
                    { path: 'young-plant-demand', handle: routeHandle('demand'), element: withLazyFallback(<YoungPlantDemandPage />) },
                    { path: 'project-selection', handle: routeHandle('projects'), element: withLazyFallback(<ProjectSelectionPage />) },
                    { path: 'account-settings', handle: routeHandle('auth'), element: withLazyFallback(<AccountSettingsPage />) },
                    { path: 'notifications', handle: routeHandle('notifications'), element: withLazyFallback(<NotificationHistoryPage />) },
                    { path: 'project-settings', handle: routeHandle('projects'), element: withLazyFallback(<ProjectSettingsPage />) },
                    { path: '*', element: <Navigate to="/app/dashboard" replace /> },
                  ],
                },
              ],
            },
          ],
        },
        { path: '*', element: <Navigate to="/" replace /> },
      ],
    },
  ], {
    basename,
  });
}

function App() {
  // Use Vite's base URL when URL is inside that subdirectory, otherwise fall back to root.
  const configuredBase = import.meta.env.BASE_URL.replace(/\/$/, '');
  const currentPath = window.location.pathname;
  const basename = resolveRouterBasename(configuredBase, currentPath);

  const router = useMemo(() => createAppRouter(basename), [basename]);

  return (
    <GlobalRuntimeErrorHandler>
      <RouterProvider router={router} />
    </GlobalRuntimeErrorHandler>
  );
}

export default App;
