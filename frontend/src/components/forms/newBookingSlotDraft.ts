// The editor never carries patient, payment or appointment data. Each open and
// each edit creates a new identity, even when the values change A → B → A.
export type NewBookingSlot = Readonly<{
  date: string;
  from: string;
  to: string;
  doctor: number;
  room: number;
}>;

export type CalendarTimeOption = { start: string; end: string; endChoices: string[] };
export type BookingSlotQuery = {
  branch: number;
  date: string;
  doctor: number;
  room: number;
  duration: number;
  second?: { doctor: number; room: number };
};
export type LoadBookingSlots = (query: BookingSlotQuery) => Promise<{
  query: BookingSlotQuery;
  roomName: string;
  options: Array<CalendarTimeOption & { minute: number }>;
}>;
export type NewBookingSlotDraft = Readonly<{
  scope: string;
  original: NewBookingSlot;
  value: NewBookingSlot;
}>;

export function clockMinutes(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
    ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;
}

export function slotDuration(slot: NewBookingSlot) {
  return clockMinutes(slot.to) - clockMinutes(slot.from);
}

export function startSlotDraft(scope: string, original: NewBookingSlot, doctor = original.doctor): NewBookingSlotDraft {
  return { scope, original, value: { ...original, doctor } };
}

export function editSlotDraft(draft: NewBookingSlotDraft, changes: Partial<NewBookingSlot>): NewBookingSlotDraft {
  const value = { ...draft.value, ...changes };
  if (changes.from && changes.to === undefined) {
    const duration = slotDuration(draft.value);
    const end = clockMinutes(changes.from) + duration;
    if (duration > 0 && end < 1440) {
      value.to = String(Math.floor(end / 60)).padStart(2, "0") + ":" + String(end % 60).padStart(2, "0");
    }
  }
  return { ...draft, value };
}

export function bookingSlotQuery(draft: NewBookingSlotDraft, branch: number,
  second?: BookingSlotQuery["second"]): BookingSlotQuery | null {
  const { date, from, doctor, room } = draft.value;
  const duration = slotDuration(draft.value);
  if (!branch || !date || !doctor || !room || !(duration > 0) || duration % 15 || clockMinutes(from) % 15) return null;
  if (second && (!second.doctor || !second.room || second.doctor === doctor || second.room === room)) return null;
  return { branch, date, doctor, room, duration, second };
}

// Only the exact draft submitted for verification can consume its result.
// A session is discarded on cancel, source change or transition to a saved visit.
export function resolveSlotCheck(active: NewBookingSlotDraft | null, submitted: NewBookingSlotDraft,
  checked: Awaited<ReturnType<LoadBookingSlots>>) {
  if (active !== submitted || !checked.roomName) return null;
  const { date, from, doctor, room } = submitted.value;
  if (date !== checked.query.date || doctor !== checked.query.doctor || room !== checked.query.room ||
    slotDuration(submitted.value) !== checked.query.duration) return null;
  const match = checked.options.find(item => item.minute === clockMinutes(from) &&
    Date.parse(item.end) - Date.parse(item.start) === slotDuration(submitted.value) * 60_000);
  if (!match) return null;
  return { date, doctor, room, roomName: checked.roomName, start: match.start, end: match.end, endChoices: match.endChoices };
}

export type CheckedBookingSlot = NonNullable<ReturnType<typeof resolveSlotCheck>>;
