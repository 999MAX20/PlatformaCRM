import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL;

if (!baseURL) {
  throw new Error("E2E_BASE_URL is required for staging E2E runs.");
}

export default defineConfig({
  testDir: "./e2e",
  // Both import specs need the disposable fixture created by verify_import_workspace.py.
  testIgnore: ["**/import-workspace.spec.cjs", "**/import-file-picker.spec.cjs"],
  timeout: 180_000,
  workers: 1,
  expect: {
    timeout: 90_000,
  },
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report-staging" }]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "staging-desktop-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "staging-mobile-chromium",
      use: { ...devices["Pixel 7"] },
    },
  ],
});
