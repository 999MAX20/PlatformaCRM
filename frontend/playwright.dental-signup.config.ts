import { defineConfig } from "@playwright/test";
import clinical from "./playwright.clinical.config";

export default defineConfig({
  ...clinical,
  testMatch: ["dental-signup.spec.ts"],
  webServer: [
    { ...clinical.webServer![0], command: `"${process.env.E2E_PYTHON}" e2e/dental-signup-runtime.py` },
    clinical.webServer![1],
  ],
});
