import base from "./playwright.config";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  ...base,
  testMatch: ["logout-callers.spec.ts", "logout-cross-tab.spec.ts", "logout-recovery.spec.ts"],
  webServer: Array.isArray(base.webServer) ? base.webServer.map((server, index) =>
    index === 0 ? { ...server, env: { ...server.env, E2E_LOGOUT_FIXTURE: "1" } } : server) : base.webServer,
});
