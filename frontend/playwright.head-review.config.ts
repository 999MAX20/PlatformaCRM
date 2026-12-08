import { defineConfig } from "@playwright/test";
import clinical from "./playwright.template-docx.config";

export default defineConfig({
  ...clinical,
  testMatch: ["medical-head-review.spec.ts", "medical-head-review-page.spec.ts"],
});
