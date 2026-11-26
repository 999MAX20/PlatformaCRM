import test from "node:test";
import assert from "node:assert/strict";
import { invitationStatus } from "../../src/features/voice/invitationStatus.ts";

const row = (id, values = {}) => ({ id, business: 1, email: "person@example.invalid", status: "expired", created_at: "2026-11-26T12:00:00Z", ...values });

test("status lookup stays in the submitted business and normalized email", () => {
  const rows = [row(1, { business: 2, status: "pending" }), row(2, { email: "other@example.invalid", status: "pending" }), row(3)];
  assert.equal(invitationStatus(rows, "1", " PERSON@example.invalid ").id, 3);
  assert.equal(invitationStatus(rows, 9, "person@example.invalid"), undefined);
});

test("current active invitation takes precedence; terminal state remains truthful", () => {
  const rows = [row(1), row(2, { status: "pending", created_at: "2026-11-25T12:00:00Z" })];
  assert.equal(invitationStatus(rows, 1, rows[0].email).id, 2);
  rows[1].status = "revoked";
  assert.equal(invitationStatus(rows, 1, rows[0].email).status, "expired");
  assert.equal(rows[0].id, 1);
});
