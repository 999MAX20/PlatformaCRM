import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createServer, resolveConfig } from "vite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const options = {
  root,
  envFile: false,
  mode: "document-security-test",
  logLevel: "silent",
  server: { host: "127.0.0.1", port: 0 },
  optimizeDeps: { noDiscovery: true, entries: [], include: [] },
};

test("dev Vite protects both static landing pages and React HTML with a per-response nonce", async () => {
  const vite = await createServer(options);
  try {
    await vite.listen();
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
    const pages = await Promise.all(
      ["/", "/landing/privacy.html?lang=ru", "/login", "/login"].map(path =>
        fetch(`${origin}${path}`, { headers: { Accept: "text/html" } }),
      ),
    );
    const nonces = new Set();
    for (const [index, response] of pages.entries()) {
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /^text\/html\b/);
      assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
      const policy = response.headers.get("content-security-policy");
      assert.match(policy, /(?:^|; )frame-ancestors 'self'(?:;|$)/);
      assert.match(policy, /(?:^|; )object-src 'none'(?:;|$)/);
      const scriptPolicy = policy.split("; ").find(entry => entry.startsWith("script-src "));
      const nonce = scriptPolicy?.match(/'nonce-([A-Za-z0-9+/]+)'/)?.[1];
      assert.ok(nonce, "the script policy must have an enforced nonce");
      assert.doesNotMatch(scriptPolicy, /unsafe-inline|unsafe-eval|\*/);
      nonces.add(nonce);

      const html = await response.text();
      if (index >= 2) {
        const preamble = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
          .find(([, , body]) => body.includes("@react-refresh"));
        assert.ok(preamble, "the React refresh preamble must still be present");
        assert.ok(preamble[1].includes(`nonce="${nonce}"`));
        const nonceMeta = html.match(/<meta\b[^>]*property="csp-nonce"[^>]*>/i)?.[0];
        assert.ok(nonceMeta?.includes(`nonce="${nonce}"`));
        assert.ok(policy.includes(origin.replace(/^http:/, "ws:")));
      } else {
        assert.match(html, /<script\b[^>]*src="\/landing\/app\.js/);
      }
      assert.doesNotMatch(html, /__PLATFORMA_VITE_CSP_NONCE__/);
    }
    assert.equal(nonces.size, pages.length);
  } finally {
    await vite.close();
  }
});

test("production build and local preview do not use the Vite dev nonce placeholder", async () => {
  const build = await resolveConfig(options, "build");
  const preview = await resolveConfig(options, "serve", "production", "production", true);
  assert.equal(build.html?.cspNonce, undefined);
  assert.equal(preview.html?.cspNonce, undefined);
});
