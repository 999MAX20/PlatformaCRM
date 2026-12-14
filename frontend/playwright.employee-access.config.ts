import { defineConfig } from "@playwright/test";
import { requireIsolatedEnvironment } from "./e2e/isolated-environment.mjs";

requireIsolatedEnvironment();
export default defineConfig({
  testDir: "./e2e", testMatch: ["medical-employee-access.spec.ts"], workers: 1, retries: 0,
  timeout: 180_000, expect: { timeout: 35_000 }, reporter: "list",
  outputDir: process.env.E2E_MEDICAL_OUTPUT_DIR,
  use: { baseURL: process.env.E2E_BASE_URL, serviceWorkers: "block", trace: "off", video: "off" },
  webServer: [
    { command: `"${process.env.E2E_PYTHON}" e2e/employee-access-runtime.py serve`,
      url: `${process.env.E2E_API_BASE_URL}/health/`, reuseExistingServer: false, timeout: 180_000 },
    { command: `npm run dev -- --host 127.0.0.1 --port ${process.env.E2E_FRONTEND_PORT} --strictPort`,
      url: process.env.E2E_BASE_URL!, reuseExistingServer: false, timeout: 120_000 },
  ],
});
