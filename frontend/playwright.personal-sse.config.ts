import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e", testMatch: "personal-sse.spec.ts", workers: 1, retries: 0,
  timeout: 120_000, expect: { timeout: 15_000 }, reporter: "list",
  outputDir: "../output/search-notifications-fix-20261204/sse/browser",
  use: { baseURL: process.env.E2E_BASE_URL, screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: [
    { command: `"${process.env.E2E_PYTHON}" e2e/search-notifications-runtime.py`, url: `${process.env.E2E_API_BASE_URL}/health/`, timeout: 600_000 },
    { command: `"${process.env.E2E_PYTHON}" e2e/personal-sse-runtime.py`, url: `http://127.0.0.1:${process.env.E2E_SSE_PORT}/api/notifications/events/?business=1&stream=personal`, timeout: 60_000 },
    { command: `npm run preview -- --host 127.0.0.1 --port ${process.env.E2E_FRONTEND_PORT} --strictPort`, url: process.env.E2E_BASE_URL!, timeout: 60_000 },
  ],
});
