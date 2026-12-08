import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { requireIsolatedEnvironment } from "./isolated-environment.mjs";

requireIsolatedEnvironment();
for (const role of ["reception", "doctor", "head"]) {
  test(`${role}: real Redis, ASGI, SSE and immediate card; reconnect and no replay`, async ({ page, context }, info) => {
    execFileSync(process.env.E2E_PYTHON!, ["e2e/search-notifications-runtime.py", "ensure-tasks", role, "ru"], { env: process.env });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.addInitScript(() => {
      localStorage.setItem("ai_smb_language", "ru");
      const received: string[] = [];
      const connections = new Set<AbortController>();
      Object.assign(window, { personalSseFrames: received, disconnectPersonalSse: () => {
        for (const connection of connections) connection.abort();
        connections.clear();
      } });
      const nativeFetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        if (!String(args[0]).includes("stream=personal")) return nativeFetch(...args);
        const connection = new AbortController();
        connections.add(connection);
        const callerSignal = args[1]?.signal;
        const signal = callerSignal ? AbortSignal.any([callerSignal, connection.signal]) : connection.signal;
        const response = await nativeFetch(args[0], { ...args[1], signal });
        if (!response.ok || !response.body) return response;
        let pending = "";
        const decoder = new TextDecoder();
        return new Response(response.body.pipeThrough(new TransformStream({ transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true });
          let boundary: number;
          while ((boundary = pending.indexOf("\n\n")) >= 0) {
            received.push(pending.slice(0, boundary)); pending = pending.slice(boundary + 2);
          }
          controller.enqueue(chunk);
        } })), { status: response.status, headers: response.headers });
      };
      // Prove the push path independently of the 60-second safety poll.
      const interval = window.setInterval.bind(window);
      window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
        interval(handler, timeout === 60_000 ? 3_600_000 : timeout, ...args)) as typeof window.setInterval;
    });
    const frames = () => page.evaluate(() => (window as unknown as { personalSseFrames: string[] }).personalSseFrames);
    const count = async (event: string) => (await frames()).filter(frame => frame.includes(`event: ${event}`)).length;
    await page.goto("/login");
    await page.locator('input[name="email"]').fill(`arrival-${role}@example.test`);
    await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByTestId("header-notifications-trigger")).toBeVisible({ timeout: 60_000 });
    await page.goto("/app/notifications");
    await expect(page.getByTestId("notifications-page")).toBeVisible();
    await expect.poll(() => count("ready")).toBeGreaterThan(0);
    const card = page.getByTestId("personal-arrival-card");
    await expect(card).toHaveCount(0);
    const arrival = (delaySeconds = 0) => JSON.parse(execFileSync(process.env.E2E_PYTHON!, ["e2e/search-notifications-runtime.py", "arrive", role, "high", String(delaySeconds)], { env: process.env, encoding: "utf8" }));
    const before = await count("changed");
    const first = arrival();
    await expect(card).toBeVisible({ timeout: 5000 });
    const firstLatencyMs = Date.now() - first.committed_ms;
    expect(firstLatencyMs).toBeLessThan(5000);
    await expect.poll(() => count("changed")).toBeGreaterThan(before);
    expect((await frames()).filter(frame => frame.startsWith("event:")).every(frame => /data: \{\}$/.test(frame))).toBe(true);
    // Capture the settled card, not an intermediate frame of its slide-in.
    await expect.poll(() => card.evaluate(node => !node.closest("[data-entering]"))).toBe(true);
    const geometry = await card.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const button = node.querySelector(".platforma-notice-actions button")!.getBoundingClientRect();
      return { contained: rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        actionInside: button.top >= rect.top && button.bottom <= rect.bottom,
        scrolling: node.scrollHeight > node.clientHeight + 1 };
    });
    expect(geometry).toEqual({ contained: true, actionInside: true, scrolling: false });
    await page.screenshot({ path: info.outputPath("immediate-card.png") });
    await card.getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(card).toHaveCount(0);

    const scheduled = arrival(2);
    await expect(card).toHaveCount(0);
    await expect(card).toBeVisible({ timeout: 5000 });
    const scheduledLatencyMs = Date.now() - scheduled.due_ms;
    expect(scheduledLatencyMs).toBeGreaterThanOrEqual(0);
    expect(scheduledLatencyMs).toBeLessThan(5000);
    await card.getByRole("button", { name: "Закрыть", exact: true }).click();

    const readyBefore = await count("ready");
    await context.setOffline(true);
    // Chromium's offline emulation can retain an established streaming socket.
    // Explicitly abort that real connection while offline to model a lost socket.
    await page.evaluate(() => (window as unknown as { disconnectPersonalSse: () => void }).disconnectPersonalSse());
    arrival(); // A committed event missed while disconnected must be recovered.
    await context.setOffline(false);
    await expect.poll(() => count("ready")).toBeGreaterThan(readyBefore);
    await expect(card).toHaveCount(1);
    await card.getByRole("button", { name: "Закрыть", exact: true }).click();
    const changedBefore = await count("changed");
    const next = arrival();
    await expect(card).toBeVisible({ timeout: 5000 });
    const reconnectedLatencyMs = Date.now() - next.committed_ms;
    expect(reconnectedLatencyMs).toBeLessThan(5000);
    await expect.poll(() => count("changed")).toBeGreaterThan(changedBefore);
    await card.getByRole("button", { name: "Закрыть", exact: true }).click();
    await page.reload();
    await expect(page.getByTestId("notifications-page")).toBeVisible();
    await expect.poll(() => count("ready")).toBeGreaterThan(0);
    await expect(card).toHaveCount(0);
    await writeFile(info.outputPath("delivery.json"), JSON.stringify({ role, firstLatencyMs, scheduledLatencyMs, reconnectedLatencyMs, transport: "real Redis + ASGI + same-origin SSE", safetyPollMs: 3_600_000 }, null, 2));
  });
}
