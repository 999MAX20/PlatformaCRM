import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { webcrypto } from "node:crypto";

function fixture() {
  let generation = 0, access = null, get = async () => ({ data: { csrf_token: "masked-token" } });
  const calls = [], exports = {};
  const saved = new Map();
  const localStorage = { getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  let post = async () => ({ data: { access: "new-access" } }), broadcasts = 0;
  const axios = {
    CanceledError: class extends Error {},
    get: async (...args) => { calls.push(["GET", ...args]); return get(); },
    post: async (...args) => { calls.push(["POST", ...args]); return post(); },
  };
  const tokenStorage = { getGeneration: () => generation, getAccess: () => access, getUserId: () => null,
    broadcastLogout() { broadcasts++; },
    clear() { generation++; access = null; }, setAccess(value) { access = value; }, setEmail() {} };
  const imports = { axios: { default: axios }, "../lib/storage": { tokenStorage },
    "./sessionIdentity": { readSessionIdentity: () => null, SessionIdentityChangedError: class extends Error {} } };
  const source = fs.readFileSync(new URL("../../src/api/token.ts", import.meta.url), "utf8").replace("import.meta.env.VITE_API_URL", '""');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText,
    { exports, navigator: {}, localStorage, crypto: webcrypto, require: name => { assert.ok(name in imports, name); return imports[name]; } });
  return { api: exports, calls, tokenStorage, get: fn => { get = fn; }, post: fn => { post = fn; }, broadcasts: () => broadcasts,
    stored: () => Object.fromEntries(saved) };
}

test("each public cookie operation obtains a token and sends it with credentials", async () => {
  for (const [method, args, endpoint] of [
    ["loginWithCredentials", [{ email: "test@example.invalid", password: "synthetic" }], "token/"],
    ["loginWithSocial", [{ provider: "google", idToken: "synthetic" }], "social/"],
    ["signupOwner", [{}], "signup/owner/"],
    ["confirmMfaEnrollment", ["challenge", "123456"], "mfa/enrollment/confirm/"],
    ["verifyMfaLogin", ["challenge", "123456"], "mfa/verify/"],
    ["refreshToken", [], "token/refresh/"],
    ["clearRefreshCookie", [], "logout/"],
    ["confirmPasswordReset", [{}], "password-reset/confirm/"],
  ]) {
    const f = fixture(); await f.api[method](...args);
    assert.equal(f.calls[0][0], "GET"); assert.equal(f.calls[0][1], "/api/auth/csrf/");
    assert.equal(f.calls[0][2].withCredentials, true);
    assert.equal(f.calls[1][1], `/api/auth/${endpoint}`);
    assert.equal(f.calls[1][3].headers["X-CSRFToken"], "masked-token");
    assert.equal(f.calls[1][3].withCredentials, true);
  }
});

test("failed bootstrap sends no credentials; a later explicit retry recovers", async () => {
  const f = fixture(); f.get(async () => { throw new Error("503"); });
  await assert.rejects(f.api.loginWithCredentials({}), /503/);
  assert.equal(f.calls.filter(call => call[0] === "POST").length, 0);
  f.get(async () => ({ data: { csrf_token: "recovered" } }));
  await f.api.loginWithCredentials({});
  assert.equal(f.calls.at(-1)[3].headers["X-CSRFToken"], "recovered");
});

test("session changes during bootstrap cancel the cookie mutation before POST", async () => {
  const f = fixture(); let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  f.get(() => new Promise(resolve => { release = resolve; started(); }));
  const request = f.api.loginWithCredentials({}); await ready;
  f.tokenStorage.clear(); release({ data: { csrf_token: "old-session-token" } });
  await assert.rejects(request, /Authentication session changed/);
  assert.equal(f.calls.filter(call => call[0] === "POST").length, 0);
});

test("cookie operations refresh the CSRF token instead of reusing a deleted cookie", async () => {
  const f = fixture(); await f.api.loginWithCredentials({});
  f.get(async () => ({ data: { csrf_token: "replacement-token" } }));
  await f.api.clearRefreshCookie();
  assert.equal(f.calls.at(-1)[3].headers["X-CSRFToken"], "replacement-token");
  assert.equal(f.calls.filter(call => call[0] === "GET").length, 2);
});

for (const failure of ["503", "network"]) test(`logout ${failure} preserves local session and permits retry`, async () => {
  const f = fixture(); f.tokenStorage.setAccess("current-access");
  f.post(async () => { throw new Error(failure); });
  await assert.rejects(f.api.clearRefreshCookie(), new RegExp(failure));
  assert.equal(f.tokenStorage.getAccess(), "current-access");
  assert.equal(f.tokenStorage.getGeneration(), 0); assert.equal(f.broadcasts(), 0);
  f.post(async () => ({ data: {} })); await f.api.clearRefreshCookie();
  assert.equal(f.tokenStorage.getAccess(), null);
  assert.equal(f.tokenStorage.getGeneration(), 1); assert.equal(f.broadcasts(), 1);
});

test("pending logout retains identity; success invalidates a queued refresh before it sends", async () => {
  const f = fixture(); f.tokenStorage.setAccess("current-access");
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  f.post(() => new Promise(resolve => { release = resolve; started(); }));
  const logout = f.api.clearRefreshCookie(); await ready;
  assert.equal(f.tokenStorage.getAccess(), "current-access"); assert.equal(f.broadcasts(), 0);
  const refresh = f.api.refreshToken();
  const rejected = assert.rejects(refresh, /Authentication session changed/);
  release({ data: {} }); await logout; await rejected;
  assert.equal(f.calls.filter(c => c[0] === "POST").length, 1);
  assert.equal(f.tokenStorage.getAccess(), null);
});

test("logout queued for an old generation never revokes a new session", async () => {
  const f = fixture(); let release;
  const held = f.api.sessionCookieRequest(undefined, () => new Promise(resolve => { release = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  const logout = f.api.clearRefreshCookie();
  f.tokenStorage.clear(); f.tokenStorage.setAccess("new-account");
  release(); await held;
  await assert.rejects(logout, /Authentication session changed/);
  assert.equal(f.calls.length, 0); assert.equal(f.tokenStorage.getAccess(), "new-account");
});

test("a refresh taking 31 seconds delivers the rotated cookie before the browser retries", async () => {
  const f = fixture();
  let serverCookie = "original";
  let browserCookie = serverCookie;
  f.post(async () => {
    if (browserCookie !== serverCookie) {
      throw Object.assign(new Error("Stale refresh cookie"), { response: { status: 401 } });
    }
    serverCookie = "rotated";
    const { timeout } = f.calls.at(-1)[3];
    if (timeout > 0 && timeout < 31_000) {
      throw Object.assign(new Error("Client timed out before receiving the rotated cookie"), { code: "ECONNABORTED" });
    }
    browserCookie = serverCookie;
    return { data: { access: "renewed-access" } };
  });
  const outcome = await f.api.refreshToken().catch(error => error);
  if (outcome?.code === "ECONNABORTED") {
    await assert.rejects(f.api.refreshToken(), error => error.response?.status === 401);
    assert.fail("The timed-out refresh rotated the server token and its retry received 401");
  }
  assert.equal(outcome, "renewed-access");
  assert.equal(browserCookie, serverCookie);
  assert.equal(f.tokenStorage.getAccess(), "renewed-access");
  assert.equal(f.calls.filter(call => call[0] === "POST").length, 1);
});

test("a lost response retains only the operation intent and retries the same operation", async () => {
  const f = fixture();
  f.post(async () => { throw new Error("Lost response"); });
  await assert.rejects(f.api.refreshToken(), /Lost response/);
  const pending = JSON.parse(Object.values(f.stored())[0]);
  assert.deepEqual(Object.keys(pending).sort(), ["activity", "operation_id"]);
  f.post(async () => ({ data: { access: "recovered-access" } }));
  await f.api.refreshToken();
  const posts = f.calls.filter(call => call[0] === "POST");
  assert.equal(posts[0][2].operation_id, posts[1][2].operation_id);
  assert.equal(Object.keys(f.stored()).length, 0);
});

test("foreground use first settles a pending background operation then gets a new operation", async () => {
  const f = fixture();
  f.post(async () => { throw new Error("Lost response"); });
  await assert.rejects(f.api.refreshToken());
  f.post(async () => ({ data: { access: "recovered-access" } }));
  await f.api.refreshToken({ activity: true });
  const posts = f.calls.filter(call => call[0] === "POST");
  assert.equal(posts.length, 3);
  assert.equal(posts[0][2].operation_id, posts[1][2].operation_id);
  assert.notEqual(posts[1][2].operation_id, posts[2][2].operation_id);
  assert.equal(posts[1][2].activity, false);
  assert.equal(posts[2][2].activity, true);
});

test("logout sends the pending operation directly without requiring another refresh", async () => {
  const f = fixture();
  f.post(async () => { throw new Error("Refresh unavailable"); });
  await assert.rejects(f.api.refreshToken());
  const operation = f.calls.at(-1)[2].operation_id;
  f.post(async () => {
    assert.equal(f.calls.at(-1)[1], "/api/auth/logout/");
    return { data: { ok: true } };
  });
  await f.api.clearRefreshCookie();
  assert.equal(f.calls.at(-1)[2].operation_id, operation);
  assert.equal(Object.keys(f.stored()).length, 0);
});

test("a new login settles the old cookie without installing its access token", async () => {
  const f = fixture();
  f.post(async () => { throw new Error("Lost response"); });
  await assert.rejects(f.api.refreshToken());
  f.post(async () => {
    const endpoint = f.calls.at(-1)[1];
    if (endpoint.endsWith("refresh/")) return { data: { access: "old-recovered-access" } };
    assert.equal(f.tokenStorage.getAccess(), null);
    return { data: { access: "new-login-access" } };
  });
  await f.api.loginWithCredentials({ email: "new@example.invalid", password: "synthetic" });
  assert.equal(f.tokenStorage.getAccess(), "new-login-access");
});
