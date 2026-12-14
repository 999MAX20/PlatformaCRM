import assert from "node:assert/strict";
import test from "node:test";
import {
  bookingSlotQuery, editSlotDraft, resolveSlotCheck, slotDuration, startSlotDraft,
} from "../../src/components/forms/newBookingSlotDraft.ts";

const original = Object.freeze({ date: "2031-06-11", from: "09:00", to: "10:00", doctor: 1, room: 11 });
const target = { date: "2031-06-12", from: "11:00", to: "12:00", doctor: 2, room: 12 };
const initial = startSlotDraft("draft-A:branch-7:revision-0", original);
const draft = editSlotDraft(initial, { from: "11:00", date: target.date, doctor: 2, room: 12 });
const checked = {
  query: bookingSlotQuery(draft, 7),
  roomName: "Кабинет 2",
  options: [{ minute: 660, start: "2031-06-12T06:00:00Z", end: "2031-06-12T07:00:00Z",
    endChoices: ["2031-06-12T07:00:00Z"] }],
};

test("the visit and the team picker each open an independent draft and preserve duration", () => {
  assert.deepEqual(draft.value, target);
  assert.equal(slotDuration(draft.value), 60);
  assert.equal(startSlotDraft("draft-B", original, 2).value.doctor, 2);
  assert.deepEqual(initial.value, original);
  assert.deepEqual(draft.original, original);
});

test("applying returns only a verified interval and assignment", () => {
  assert.deepEqual(resolveSlotCheck(draft, draft, checked), {
    date: target.date, doctor: 2, room: 12, roomName: checked.roomName,
    start: checked.options[0].start, end: checked.options[0].end, endChoices: checked.options[0].endChoices,
  });
});

test("cancel, reopening and transition to a saved visit invalidate a pending check", () => {
  assert.equal(resolveSlotCheck(null, draft, checked), null);
  const reopened = startSlotDraft(initial.scope, original);
  assert.deepEqual(reopened.value, original);
  assert.equal(resolveSlotCheck(reopened, draft, checked), null);
});

test("a new patient, another branch and two distinct unsaved drafts cannot share a result", () => {
  for (const scope of ["draft-A:branch-7:revision-1", "draft-A:branch-8:revision-0", "draft-B:branch-7:revision-0"]) {
    assert.equal(resolveSlotCheck(startSlotDraft(scope, target), draft, checked), null);
  }
});

test("an edit invalidates a response even when the original choice is restored", () => {
  const changed = editSlotDraft(draft, { room: 11 });
  assert.equal(resolveSlotCheck(changed, draft, checked), null);
  assert.equal(resolveSlotCheck(editSlotDraft(changed, { room: 12 }), draft, checked), null);
});

test("busy, partial, misdirected or stale availability never replaces the original", () => {
  for (const update of [{ options: [] }, { roomName: "" },
    { options: [{ ...checked.options[0], minute: 645 }] },
    { options: [{ ...checked.options[0], end: "2031-06-12T06:45:00Z" }] },
    ...[{ doctor: 1 }, { room: 11 }, { date: original.date }, { duration: 45 }].map(change => ({ query: { ...checked.query, ...change } }))]) {
    assert.equal(resolveSlotCheck(draft, draft, { ...checked, ...update }), null);
  }
  assert.deepEqual(draft.original, original);
});

test("a missing assignment, invalid quarter or overlap with the second team is rejected", () => {
  for (const update of [{ from: "11:05", to: "12:05" }, { from: "" }, { to: "11:00" }, { to: "12:01" },
    { to: "24:30" }, { doctor: 0 }, { room: 0 }, { date: "" }]) {
    assert.equal(bookingSlotQuery(editSlotDraft(draft, update), 7), null);
  }
  assert.equal(bookingSlotQuery(draft, 0), null);
  assert.equal(bookingSlotQuery(draft, 7, { doctor: 2, room: 11 }), null);
  assert.equal(bookingSlotQuery(draft, 7, { doctor: 1, room: 12 }), null);
  assert.deepEqual(bookingSlotQuery(draft, 7, { doctor: 1, room: 11 }).second, { doctor: 1, room: 11 });
});
