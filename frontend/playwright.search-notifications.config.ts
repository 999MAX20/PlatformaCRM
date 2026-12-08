import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e", testMatch: "search-notifications.spec.ts", workers: 1, retries: 0,
  timeout: 90_000, expect: { timeout: 20_000 }, reporter: "list",
  outputDir: process.env.E2E_MEDICAL_OUTPUT_DIR || "../output/search-notifications-fix-20261204/browser",
  use: { baseURL: process.env.E2E_BASE_URL, screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: [
    { command: `"${process.env.E2E_PYTHON}" e2e/search-notifications-runtime.py`, url: `${process.env.E2E_API_BASE_URL}/health/`, reuseExistingServer: false, timeout: 600_000 },
    { command: `npm run ${process.env.E2E_USE_PREVIEW ? "preview" : "dev"} -- --host 127.0.0.1 --port ${process.env.E2E_FRONTEND_PORT} --strictPort`, url: process.env.E2E_BASE_URL!, reuseExistingServer: false, timeout: 120_000 },
  ],
});
