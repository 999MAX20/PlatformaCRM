import assert from "node:assert/strict";
import test from "node:test";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";

// Real AppProviders and session client, synthetic guest/work surfaces and HTTP responses only.
const root = fileURLToPath(new URL("../..", import.meta.url));
const entry = `
  import { StrictMode, useLayoutEffect } from "react";
  import { createRoot } from "react-dom/client";
  import { AppProviders } from "./src/app/providers";
  import { useAuth } from "./src/features/auth/AuthProvider";
  import { prepareLanguage, useI18n } from "./src/lib/i18n";

  window.screens = [];
  function Surface() {
    const { isLoading, isAuthenticated, user, login, logout, refreshUser } = useAuth();
    const { language, setLanguage, t } = useI18n();
    const title = t("nav.dashboard");
    useLayoutEffect(() => {
      if (!isLoading && isAuthenticated) {
        window.screens.push([user.id, language, document.documentElement.lang, title]);
      }
    }, [isLoading, isAuthenticated, user, language, title]);
    if (isLoading) return null;
    if (!isAuthenticated) return <section data-testid="guest">
      <span>{title}</span>
      <button onClick={async () => { await prepareLanguage("en"); setLanguage("en"); }}>English</button>
      <button onClick={() => login("one@example.test", "synthetic")}>User 1</button>
      <button onClick={() => login("two@example.test", "synthetic")}>User 2</button>
    </section>;
    return <section data-testid="workspace">
      <h1>{title}</h1>
      <input aria-label="Draft"/>
      <button onClick={refreshUser}>Refresh</button>
      <button onClick={logout}>Logout</button>
    </section>;
  }
  createRoot(document.getElementById("root")).render(<StrictMode><AppProviders><Surface/></AppProviders></StrictMode>);
`;

test("AC13 first workspace uses the saved session language before mounting", async t => {
  const bundle = await build({
    stdin: { contents: entry, resolveDir: root, loader: "tsx" }, write: false, jsx: "automatic",
    bundle: true, splitting: true, format: "esm", outdir: join(root, "fixture"), entryNames: "main",
    chunkNames: "[name]-[hash]", define: { "import.meta.env": '{"MODE":"test"}' },
  });
  const scripts = new Map(bundle.outputFiles.map(file => ["/" + basename(file.path), file.contents]));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const labels = { ru: "Главная", kk: "Басты", en: "Home" };

  async function fixture(ctx, restored = null) {
    const page = await browser.newPage({ locale: "kk-KZ" });
    const errors = [];
    const languages = { 1: "kk", 2: "ru" };
    let id = restored;
    let me = 0;
    ctx.after(async () => { await page.close(); assert.deepEqual(errors, []); });
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    await page.route("**/*", route => {
      const req = route.request();
      const { origin, pathname } = new URL(req.url());
      if (origin !== "https://crm.invalid") return route.abort();
      if (pathname === "/") return route.fulfill({ contentType: "text/html",
        body: '<html lang="ru"><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>' });
      if (scripts.has(pathname)) return route.fulfill({ contentType: "text/javascript", body: Buffer.from(scripts.get(pathname)) });
      const json = data => route.fulfill({ json: data });
      switch (req.method() + " " + pathname) {
        case "GET /ready/": return json({ status: "ok" });
        case "GET /api/auth/csrf/": return json({ csrf_token: "synthetic" });
        case "POST /api/auth/token/refresh/":
          return id ? json({ access: "synthetic" }) : route.fulfill({ status: 401, json: {} });
        case "POST /api/auth/token/":
          id = req.postDataJSON().email === "one@example.test" ? 1 : 2;
          return json({ access: "synthetic" });
        case "POST /api/auth/logout/": id = null; return json({});
        case "GET /api/auth/me/":
          me++;
          return json({ id, email: id === 1 ? "one@example.test" : "two@example.test", role: "manager",
            is_merchant_user: true, businesses: [], memberships: [], preferences: { language: languages[id] } });
        default: errors.push(pathname); return route.abort();
      }
    });
    await page.goto("https://crm.invalid/");
    const button = name => page.getByRole("button", { name, exact: true });
    async function workspace(userId, language) {
      await page.getByTestId("workspace").waitFor();
      const first = await page.evaluate(() => window.screens[0]);
      assert.deepEqual(first, [userId, language, language, labels[language]]);
      await expect(page.getByRole("heading")).toHaveText(labels[language]);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
    }
    async function leave() {
      await button("Logout").click();
      await page.getByTestId("guest").waitFor();
      await page.evaluate(() => { window.screens.length = 0; });
    }
    return { page, button, workspace, leave, languages, meCalls: () => me };
  }

  await t.test("password login, same user again and switching accounts without visiting settings", async ctx => {
    const { page, button, workspace, leave, meCalls } = await fixture(ctx);
    await expect(page.getByTestId("guest")).toContainText(labels.ru);
    await button("User 1").click();
    await workspace(1, "kk");
    await leave();
    await button("English").click();
    await expect(page.getByTestId("guest")).toContainText(labels.en);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await button("User 1").click();
    await workspace(1, "kk");
    await leave();
    await button("User 2").click();
    await workspace(2, "ru");
    assert.equal(meCalls(), 3);
  });

  await t.test("session restore and changing preferences keep an open draft mounted", async ctx => {
    const { page, button, workspace, languages, meCalls } = await fixture(ctx, 1);
    await workspace(1, "kk");
    const draft = page.getByLabel("Draft");
    await draft.fill("Запись на завтра");
    languages[1] = "en";
    await button("Refresh").click();
    await expect(page.getByRole("heading")).toHaveText(labels.en);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(draft).toHaveValue("Запись на завтра");
    assert.equal(meCalls(), 2);
  });

  await t.test("guest selection persists and a new English session overrides the guest locale", async ctx => {
    const { page, button, workspace, languages, leave } = await fixture(ctx);
    await button("English").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByTestId("guest")).toContainText(labels.en);
    await button("User 2").click();
    await workspace(2, "ru");
    await leave();
    languages[1] = "en";
    await button("User 1").click();
    await workspace(1, "en");
  });

  await t.test("a missing account preference keeps the current guest language", async ctx => {
    const { page, button, workspace, languages } = await fixture(ctx);
    delete languages[1];
    await button("English").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await button("User 1").click();
    await workspace(1, "en");
  });

  await t.test("an unavailable KK dictionary keeps the workspace closed until reload", async ctx => {
    const { page, button, workspace } = await fixture(ctx);
    await page.route("**/kk-*.js", route => route.abort(), { times: 1 });
    await button("User 1").click();
    await expect(button("Обновить")).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.screens), []);
    await button("Обновить").click();
    await workspace(1, "kk");
  });
});
