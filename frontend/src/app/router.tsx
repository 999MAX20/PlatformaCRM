import { MerchantRoute, LayoutLoader, PageLoader, PermissionRoute, LegacyDashboardRedirect } from "./routeGuards";
import { AppLayout } from "./routeLoaders";
import { merchantFeatureRoutes } from "./merchantRoutes";
import { legacyMerchantRoutes } from "./legacyRoutes";
import { publicRoutes } from "./publicRoutes";
import { platformRoutes } from "./platformRoutes";
import { lazy } from "react";
import { RouterProvider, createBrowserRouter } from "react-router";

import { RouteErrorBoundary } from "../components/ui/RouteErrorBoundary";

import { NotFoundPage } from "../features/pilot/NotFoundPage";

const NotificationsPage = lazy(() => import("../features/notifications/NotificationsPage").then(module => ({ default: module.NotificationsPage })));
const ParticipationNotificationPage = lazy(() => import("../features/medical/ParticipationNotificationPage").then(module => ({ default: module.ParticipationNotificationPage })));
const AssistantAppointmentsPage = lazy(() => import("../features/medical/AssistantAppointmentsPage").then(module => ({ default: module.AssistantAppointmentsPage })));
const ReceptionQueuePage = lazy(() => import("../features/medical/ReceptionQueuePage").then(module => ({ default: module.ReceptionQueuePage })));
const HeadDocumentReviewPage = lazy(() => import("../features/medical/documents/HeadDocumentReviewPage"));

const merchantChildren: Array<(typeof merchantFeatureRoutes)[number] & { permissionAction?: string }> = [
  { path: "notifications", element: <PageLoader><NotificationsPage /></PageLoader> },
  { path: "medical/participations", element: <PageLoader><ParticipationNotificationPage /></PageLoader> },
  { path: "medical/assistants", element: <PageLoader><AssistantAppointmentsPage /></PageLoader> },
  { path: "medical/reception", element: <PageLoader><ReceptionQueuePage /></PageLoader> },
  { path: "medical/document-review", element: <PageLoader><HeadDocumentReviewPage /></PageLoader> },
  ...merchantFeatureRoutes];

const router = createBrowserRouter([
...publicRoutes,
...platformRoutes,
{
    path: "/app",
    errorElement: <RouteErrorBoundary />,
    element: (
      <MerchantRoute>
        <LayoutLoader>
          <AppLayout />
        </LayoutLoader>
      </MerchantRoute>
    ),
    children: [...merchantChildren.map(
      ({ resource, permissionAction, action: _permissionMetadata, element, ...route }) => ({
        ...route,
        errorElement: <RouteErrorBoundary />,
        element: (
          <PermissionRoute resource={resource} action={permissionAction}>
            {element}
          </PermissionRoute>
        ),
      }),
    ), { path: "*", element: <NotFoundPage /> }],
  },
{
    path: "/dashboard/*",
    errorElement: <RouteErrorBoundary />,
    element: <LegacyDashboardRedirect />,
  },
...legacyMerchantRoutes.map((route) => ({
    path: route.path,
    errorElement: <RouteErrorBoundary />,
    element: (
      <MerchantRoute>
        <LayoutLoader>
          <AppLayout />
        </LayoutLoader>
      </MerchantRoute>
    ),
    children: [
      {
        index: true,
        errorElement: <RouteErrorBoundary />,
        element: (
          <PermissionRoute
            resource={route.resource}
            action={
              "permissionAction" in route ? route.permissionAction : undefined
            }
          >
            {route.element}
          </PermissionRoute>
        ),
      },
    ],
  })),
{
    path: "*",
    element: <NotFoundPage />,
    errorElement: <RouteErrorBoundary />,
  }
]);

export function AppRouter() {
  return <RouterProvider router={router} />;
}
