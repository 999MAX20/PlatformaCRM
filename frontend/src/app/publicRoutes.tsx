import { Navigate } from "react-router";
import { lazy } from "react";
const DocumentPortalPage = lazy(() => import("../features/medical/DocumentPortalPage").then(module => ({ default: module.DocumentPortalPage })));
const PatientSmsSigningPage = lazy(() => import("../features/medical/PatientSmsSigningPage"));

import { RouteErrorBoundary } from "../components/ui/RouteErrorBoundary";

import { LoginPage } from "../features/auth/LoginPage";
import { LandingHome } from "./LandingHome";

import { PublicRoute, PageLoader } from "./routeGuards";
import { GoogleCompletePage } from "./routeLoaders";
import { InviteAcceptPage, SignupPage, DocumentsPage, ForgotPasswordPage, ResetPasswordPage, AccountRecoveryPage, MfaPage } from "./routeLoaders";
export const publicRoutes = [
{ path: "/medical-signing", element: <PageLoader><PatientSmsSigningPage /></PageLoader>, errorElement: <RouteErrorBoundary /> },
{ path: "/medical-documents/:businessSlug", element: <PageLoader><DocumentPortalPage /></PageLoader>, errorElement: <RouteErrorBoundary /> },
{ path: "/google/complete", errorElement: <RouteErrorBoundary />, element: <PageLoader><GoogleCompletePage /></PageLoader> },
{ path: "/documents", element: <PageLoader><DocumentsPage /></PageLoader> },
{ path: "/documents/:documentId", element: <PageLoader><DocumentsPage /></PageLoader> },
{
    path: "/",
    errorElement: <RouteErrorBoundary />,
    element: <LandingHome />,
  },
{
    path: "/pricing",
    element: <Navigate to="/login" replace />,
    errorElement: <RouteErrorBoundary />,
  },
{
    path: "/bots",
    element: <Navigate to="/login" replace />,
    errorElement: <RouteErrorBoundary />,
  },
{
    path: "/crm",
    element: <Navigate to="/login" replace />,
    errorElement: <RouteErrorBoundary />,
  },
{
    path: "/contacts",
    element: <Navigate to="/login" replace />,
    errorElement: <RouteErrorBoundary />,
  },
{
    path: "/login",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PublicRoute>
        <LoginPage />
      </PublicRoute>
    ),
  },
{
    path: "/signup",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PublicRoute>
        <PageLoader>
          <SignupPage />
        </PageLoader>
      </PublicRoute>
    ),
  },
{
    path: "/mfa",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PublicRoute>
        <PageLoader>
          <MfaPage />
        </PageLoader>
      </PublicRoute>
    ),
  },
{
    path: "/forgot-password",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PublicRoute>
        <PageLoader>
          <ForgotPasswordPage />
        </PageLoader>
      </PublicRoute>
    ),
  },
{
    path: "/reset-password/:uid/:token",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PublicRoute>
        <PageLoader>
          <ResetPasswordPage />
        </PageLoader>
      </PublicRoute>
    ),
  },
{
    path: "/recover-account",
    errorElement: <RouteErrorBoundary />,
    element: <PageLoader><AccountRecoveryPage /></PageLoader>,
  },
{
    path: "/invite/:token?",
    errorElement: <RouteErrorBoundary />,
    element: (
      <PageLoader>
        <InviteAcceptPage />
      </PageLoader>
    ),
  }
];
