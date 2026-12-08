import assert from "node:assert/strict";
import test from "node:test";

import { buildFallbackInventory, constantApiArguments, verifyFallbackInventory } from "../check-fallback-inventory.mjs";

let scanned;
const inventoryForRun = () => scanned ??= buildFallbackInventory();

test("constant API paths resolve lexically without executing or guessing dynamic values", () => {
  const source = [
    'const path = "/api/client-payments/";',
    'apiClient.get(path);',
    'apiClient.get(`${path}link-options/`);',
    'function shadow(path: string) { apiClient.post(path); }',
    'const dynamic = getEndpoint(); apiClient.get(dynamic);',
    'let mutable = "/api/old/"; mutable = "/api/new/"; apiClient.get(mutable);',
  ].join("\n");
  const values = constantApiArguments(source);
  assert.equal(values.get(source.indexOf("apiClient.get(path)")), "/api/client-payments/");
  assert.equal(values.get(source.indexOf("apiClient.get(`${path}")), "/api/client-payments/link-options/");
  assert.equal(values.has(source.indexOf("apiClient.post(path)")), false);
  assert.equal(values.has(source.indexOf("apiClient.get(dynamic)")), false);
  assert.equal(values.has(source.indexOf("apiClient.get(mutable)")), false);
});

test("fallback registry covers routes, API operations, jobs and provider states", () => {
  const inventory = inventoryForRun();
  assert.ok(inventory.routes.length > 0);
  assert.ok(inventory.apiOperations.some((operation) => operation.kind === "query"));
  assert.ok(inventory.apiOperations.some((operation) => operation.kind === "mutation"));
  assert.ok(inventory.backgroundTasks.length > 0);
  assert.ok(inventory.providerStatuses.length > 0);
  assert.deepEqual(inventory.unresolvedApiCalls, []);
  const receipt = inventory.apiOperations.find((operation) => operation.method === "POST" && operation.endpoint === "/api/client-payments/");
  assert.ok(receipt);
  assert.equal(receipt.idempotency, "business_submission_id_and_request_hash");
  assert.equal(receipt.automaticRetryAllowed, false);
  assert.match(receipt.permissionOwner, /payments:view\/create\/manage/);
  assert.ok(inventory.apiOperations.some((operation) => operation.method === "GET" && operation.endpoint === "/api/client-payments/link-options/"));
  assert.ok(inventory.apiOperations.filter((operation) => operation.kind === "mutation").every((operation) => !operation.automaticRetryAllowed));
});

test("API wrapper inventory expands static branches and preserves unknown boundaries", () => {
  const source = [
    'const root = (id: string, platform: boolean) => platform ? `/api/platform/${id}/` : `/api/support/${id}/`;',
    'function messages(id: string, platform: boolean) { apiClient.get(`${root(id, platform)}messages/`); }',
    'function shadow(root: unknown) { apiClient.get(root(id)); }',
    'const unsafe = (id: string) => lookup(id); apiClient.post(unsafe(id));',
    'let mutable = () => "/api/old/"; apiClient.post(mutable());',
  ].join("\n");
  const values = constantApiArguments(source, { patterns: true });
  assert.deepEqual(values.get(source.indexOf('apiClient.get(`${root')), ["/api/platform/:param/messages/", "/api/support/:param/messages/"]);
  for (const call of ["apiClient.get(root(id))", "apiClient.post(unsafe(id))", "apiClient.post(mutable())"]) {
    assert.equal(values.has(source.indexOf(call)), false, call);
  }
});

test("local wrappers inventory all concrete caller routes and flag unknown callers", () => {
  const source = [
    'const root = "/api/medical/documents/";',
    'function read(path = "") { apiClient.get(root + path); }',
    'read(); read("workspace/");',
    'function update(path: string) { apiClient.post(path); }',
    'update(root + "save/"); update(dynamic());',
    'const portal = (slug: string) => `/api/public/${encodeURIComponent(slug)}/`;',
    'function file(slug: string) { apiClient.get(`${portal(slug)}archive/`); }',
  ].join("\n");
  const values = constantApiArguments(source, { patterns: true });
  assert.deepEqual(values.get(source.indexOf("apiClient.get(root")), [
    "/api/medical/documents/", "/api/medical/documents/workspace/",
  ]);
  assert.equal(values.has(source.indexOf("apiClient.post(path)")), false);
  assert.deepEqual(values.get(source.indexOf('apiClient.get(`${portal')), ["/api/public/:param/archive/"]);
});

test("generated fallback report is current", () => {
  const result = verifyFallbackInventory({ inventory: inventoryForRun() });
  assert.ok(result.routes > 0);
  assert.ok(result.errorCodes > 0);
});
