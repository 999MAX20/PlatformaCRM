import { useLayoutEffect, useRef, useState } from "react";
import { todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { useActionConfirm } from "../actions/ActionConfirmProvider";
import { Button } from "../ui/Button";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { Select } from "../ui/Select";
import { VisitLockedSelect } from "./BookingVisit";
import {
  bookingSlotQuery, editSlotDraft, resolveSlotCheck, slotDuration,
  type CheckedBookingSlot, type LoadBookingSlots, type NewBookingSlot, type NewBookingSlotDraft,
} from "./newBookingSlotDraft";
import "./newBookingSlot.css";

type Option = { id: number; name: string };

export function NewBookingSlotDialog({ initial, branch, timeZone, doctors, rooms, assistant, second, load, onCancel, onApply }: {
  initial: NewBookingSlotDraft;
  branch: Option;
  timeZone: string;
  doctors: Option[];
  rooms: Option[];
  assistant?: string;
  second?: { doctor: number; room: number };
  load: LoadBookingSlots;
  onCancel: () => void;
  onApply: (slot: CheckedBookingSlot) => void;
}) {
  const { t } = useI18n();
  const confirm = useActionConfirm();
  const [draft, setDraft] = useState(initial);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const request = useRef<{ controller: AbortController; draft: NewBookingSlotDraft } | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => () => request.current?.controller.abort(), []);
  useLayoutEffect(() => { if (error) notice.current?.focus(); }, [error]);

  const value = draft.value;
  const duration = slotDuration(value);
  const today = todayInTimeZone(timeZone);
  const options = (rows: Option[], prompt: string) => [{ value: 0, label: prompt },
    ...rows.map(row => ({ value: row.id, label: row.name }))];
  const describe = (slot: NewBookingSlot, withDoctor = false) => [
    slot.date.split("-").reverse().join("."), [slot.from, slot.to].filter(Boolean).join("–"), branch.name,
    rooms.find(row => row.id === slot.room)?.name, withDoctor && doctors.find(row => row.id === slot.doctor)?.name,
  ].filter(Boolean).join(" / ");

  function edit(changes: Partial<NewBookingSlot>) {
    request.current?.controller.abort();
    request.current = null;
    setChecking(false);
    setError("");
    setSuggestions([]);
    setDraft(current => editSlotDraft(current, changes));
  }

  async function apply() {
    if (request.current) return;
    if (!value.date || value.date < today) return setError(t("appointment.pastSlot"));
    if (!doctors.some(row => row.id === value.doctor)) return setError(t("appointment.selectSpecialist"));
    if (!rooms.some(row => row.id === value.room)) return setError(t("medical.booking.schedule.chooseRoom"));
    if (second && (!second.doctor || !second.room || second.doctor === value.doctor || second.room === value.room)) {
      return setError(t("medical.booking.secondValidation"));
    }
    const query = bookingSlotQuery(draft, branch.id, second);
    if (!query) return setError(t("booking.slot.step"));

    const controller = new AbortController();
    request.current = { controller, draft };
    const { signal } = controller;
    setError("");
    setSuggestions([]);
    try {
      if (slotDuration(draft.original) > 0 && duration !== slotDuration(draft.original)) {
        const result = await confirm({ title: t("booking.slot.confirm"),
          description: describe(draft.original, true) + " → " + describe(value, true), confirmLabel: t("booking.slot.apply"),
          cancelLabel: t("booking.stay"), tone: "brand", signal });
        if (!result.confirmed || signal.aborted) return;
      }
      setChecking(true);
      const checked = await load(query);
      if (signal.aborted) return;
      const slot = resolveSlotCheck(request.current?.draft ?? null, draft, checked);
      if (slot && Date.parse(slot.start) > Date.now()) return onApply(slot);
      setError(t(second ? "medical.booking.secondConflict" : "booking.slot.busy"));
      setSuggestions(checked.options.slice(0, 4).map(row =>
        String(Math.floor(row.minute / 60)).padStart(2, "0") + ":" + String(row.minute % 60).padStart(2, "0")));
    } catch {
      if (!signal.aborted) setError(t("booking.slot.failed"));
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setChecking(false);
      }
    }
  }

  return <Modal open title={t("booking.slot")} testId="new-booking-slot" className="bk-slot-dialog"
    closeOnBackdrop={false} bodyClassName="bk-slot-body" onClose={onCancel}
    footer={<div className="flex items-center justify-between gap-2">
      <Button type="button" variant="secondary" onClick={onCancel}>{t("booking.cancelEntry")}</Button>
      <Button type="button" isLoading={checking} onClick={() => void apply()}>{t("booking.slot.apply")}</Button>
    </div>}>
    <small>{t("booking.slot.current")}</small>
    <b>{describe(initial.original)}</b>
    <div className="bk-slot-times">
      <DateRangePicker label={t("appointment.date")} range={false} allowClear={false} today={today} min={today}
        value={{ from: value.date, to: value.date }} onChange={next => edit({ date: next.from })} />
      <Input label={t("branches.start")} type="time" step={900} value={value.from}
        onChange={event => edit({ from: event.target.value })} />
      <Input label={t("branches.end")} type="time" step={900} value={value.to}
        onChange={event => edit({ to: event.target.value })} />
    </div>
    <div className="bk-slot-pair">
      <VisitLockedSelect label={t("branches.branch")} value={branch.name} />
      <Select label={t("calendar.shiftRoom")} portal value={value.room}
        options={options(rooms, t("medical.booking.schedule.chooseRoom"))} onChange={event => edit({ room: Number(event.target.value) })} />
    </div>
    <div className="bk-slot-pair">
      <Select label={t("medical.booking.draft.doctor")} portal value={value.doctor}
        options={options(doctors, t("appointment.selectSpecialist"))} onChange={event => edit({ doctor: Number(event.target.value) })} />
      <VisitLockedSelect label={t("medical.booking.assistant")} value={assistant} />
    </div>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={!!second} disabled />{t("medical.booking.team.second")}
    </label>
    {second && <div className="bk-slot-pair">
      <VisitLockedSelect label={t("medical.booking.team.second")} value={doctors.find(row => row.id === second.doctor)?.name} />
      <VisitLockedSelect label={t("medical.booking.secondRoom")} value={rooms.find(row => row.id === second.room)?.name} />
    </div>}
    <small>{t("booking.slot.next")}</small>
    <strong aria-live="polite">{describe(value)}{duration > 0 && " / " + t("calendar.card.minutes", { count: duration })}</strong>
    {error && <p ref={notice} tabIndex={-1} role="alert" className="text-platforma-danger">{error}</p>}
    {suggestions.length > 0 && <div className="flex flex-wrap items-center gap-1">
      <small className="w-full">{t("booking.slot.alternatives")}</small>
      {suggestions.map(from => <Button key={from} type="button" variant="secondary" onClick={() => edit({ from })}>{from}</Button>)}
    </div>}
  </Modal>;
}
