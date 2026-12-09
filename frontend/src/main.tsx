import "./lib/focusModality";
import React from "react";
import ReactDOM from "react-dom/client";
import { z } from "zod";

import { AppProviders } from "./app/providers";
import { AppRouter } from "./app/router";
import { AppErrorBoundary } from "./components/ui/AppErrorBoundary";
import { restoreFinanceTheme } from "./lib/financeTheme";
import { initFrontendMonitoring } from "./lib/monitoring";
import "@fontsource-variable/manrope";
import "@fontsource-variable/noto-sans";
import "./styles.css";

if (import.meta.env.DEV) z.config({ jitless: true });
restoreFinanceTheme();
initFrontendMonitoring();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AppProviders>
        <AppRouter />
      </AppProviders>
    </AppErrorBoundary>
  </React.StrictMode>,
);
