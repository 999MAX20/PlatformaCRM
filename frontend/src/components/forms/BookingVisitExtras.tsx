import { MessageCircle, Plus, X } from "lucide-react";
import { useRef } from "react";
import { useI18n } from "../../lib/i18n";
import type { BookingReminder, Resource } from "../../types";
import type { BookingContact, BookingContacts } from "../../types/crm";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { formatDateTime } from "../../lib/format";
import { reminderBeforeVisit } from "./bookingDateRules";

const roles = ["patient", "mother", "father", "representative", "other"] as const;

export function bookingPhoneKey(phone: string) {
  return phone.replace(/[^0-9]/g, "").replace(/^8(?=\d{10}$)/, "7");
}

function validContact(phone: string, key: string) {
  return /^\+?[0-9 ()-]+$/.test(phone.trim()) && key.length >= 7 && key.length <= 15;
}

export function bookingPhoneOptions(primary: string, contacts: BookingContact[]) {
  const options = new Map<string, BookingContact>();
  for (const contact of [{ phone: primary, role: "patient" as const }, ...contacts]) {
    const key = bookingPhoneKey(contact.phone);
    if (validContact(contact.phone, key) && !options.has(key)) options.set(key, contact);
  }
  return options;
}

export function BookingWhatsAppLink({ phone, disabled = false }: { phone: string; disabled?: boolean }) {
  const key = bookingPhoneKey(phone);
  if (disabled || !validContact(phone, key)) return null;
  return <a aria-label="WhatsApp" title="WhatsApp"
    className="platforma-focus-ring inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-platforma-control bg-surface-card text-brand-700 hover:bg-surface-hover"
    href={`https://wa.me/${key}`} target="_blank" rel="noopener noreferrer">
    <MessageCircle size={18} aria-hidden="true" />
  </a>;
}

export type BookingContactControls = {
  onChange?: (value: BookingContacts) => void;
  disabled?: boolean;
};

export function BookingContactsEditor({ value, primary, onChange, disabled, collapsed = false, onExpand }: BookingContactControls & {
  value: BookingContacts; primary: string; collapsed?: boolean; onExpand?: () => void;
}) {
  const { t } = useI18n();
  const editor = useRef<HTMLElement>(null);
  const editable = !!onChange;
  const options = bookingPhoneOptions(primary, value.phones);
  const contact = options.get(value.preferred_phone) ?? options.values().next().value;
  const setPhone = (index: number, change: Partial<BookingContact>) => {
    const phones = value.phones.map((row, i) => i === index ? { ...row, ...change } : row);
    const preferred = value.preferred_phone === bookingPhoneKey(value.phones[index].phone) && value.preferred_phone;
    onChange?.({ phones, preferred_phone: preferred ? bookingPhoneKey(phones[index].phone) : value.preferred_phone });
  };
  const canAdd = editable && value.phones.length < 8;
  if (!canAdd && (collapsed || !value.phones.length)) return null;
  return <section ref={editor} className="visit-stack" aria-label={t("medical.booking.contacts")}>
    {!collapsed && value.phones.map((row, index) => <div key={index} className={editable
      ? "grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2"
      : "grid min-w-0 grid-cols-2 items-end gap-2"}>
      <Input label={t("settings.number") + " " + (index + 2)} type="tel" maxLength={32} value={row.phone}
        disabled={disabled} readOnly={!editable} onChange={event => setPhone(index, { phone: event.target.value })} />
      <Select portal label={t("medical.booking.phoneRole")} value={row.role} disabled={disabled || !editable}
        options={roles.map(role => ({ value: role, label: t(`medical.booking.contactRole.${role}`) }))}
        onChange={event => setPhone(index, { role: event.target.value as BookingContact["role"] })} />
      {editable && <button type="button" className="visit-icon platforma-focus-ring disabled:cursor-not-allowed disabled:bg-surface-muted" disabled={disabled}
        aria-label={t("medical.booking.removePhone", { number: index + 2 })}
        title={t("medical.booking.removePhone", { number: index + 2 })}
        onClick={() => onChange?.({ phones: value.phones.filter((_, item) => item !== index),
          preferred_phone: value.preferred_phone === bookingPhoneKey(row.phone) ? "" : value.preferred_phone })}>
        <X size={18} aria-hidden />
      </button>}
    </div>)}
    {!collapsed && value.phones.length > 0 && <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-40 flex-1"><Select portal label={t("medical.booking.preferredPhone")}
        value={bookingPhoneKey(contact?.phone ?? "")} disabled={disabled || !editable || !options.size}
        options={options.size ? [...options].map(([value, row]) => ({ value, label: `${t(`medical.booking.contactRole.${row.role}`)} · ${row.phone}` }))
          : [{ value: "", label: t("medical.booking.choosePhone") }]}
        onChange={event => onChange?.({ ...value, preferred_phone: event.target.value })} /></div>
      {contact && bookingPhoneKey(contact.phone) !== bookingPhoneKey(primary) &&
        <BookingWhatsAppLink phone={contact.phone} disabled={disabled} />}
    </div>}
    {canAdd && <Button type="button" variant="ghost" size="sm" className="visit-link justify-self-start"
      disabled={disabled} onClick={() => {
        onExpand?.();
        onChange({ ...value, phones: [...value.phones, { phone: "", role: "other" }] });
        requestAnimationFrame(() => editor.current?.querySelectorAll<HTMLInputElement>('input[type="tel"]')[value.phones.length]?.focus());
      }}>
      <Plus size={16} aria-hidden />{t("medical.booking.addPhone")}
    </Button>}
  </section>;
}

export type SecondDraft = { enabled: boolean; doctor: string; room: string };
export const emptySecondAssignment: SecondDraft = { enabled: false, doctor: "", room: "" };
export type ReminderDraft = BookingReminder & { enabled: boolean; leadHours: number };

export function BookingSecondAssignment({ second, setSecond, doctors, rooms, disabled, showOvertime = true, bookingTeam = false }: {
  second: SecondDraft; setSecond: (value: SecondDraft) => void; doctors: Resource[];
  rooms: { id: number; name: string }[]; disabled: boolean; showOvertime?: boolean; bookingTeam?: boolean;
}) {
  const { t } = useI18n();
  return <section className={bookingTeam ? "bt-second" : "visit-stack"}>
    <div className="flex flex-wrap items-center gap-3">
      <label className={bookingTeam ? "bt-check" : "flex min-h-8 items-center gap-2 text-sm font-medium"}>
        <input type="checkbox" className="platforma-focus-ring h-4 w-4 accent-brand-600" checked={second.enabled}
          disabled={disabled || (!second.enabled && (!doctors.length || !rooms.length))}
          onChange={event => setSecond({ enabled: event.target.checked, doctor: "", room: "" })} />{t("medical.booking.team.second")}
      </label>
      {showOvertime && <label className="flex min-h-8 items-center gap-2 text-sm text-platforma-subtle" title={t("medical.booking.draft.overtimeHint")}>
        <input type="checkbox" className="h-4 w-4" disabled />{t("medical.booking.overtime")}
      </label>}
    </div>
      {second.enabled && <div className={bookingTeam ? "bt-pair" : "visit-pair"}>
        <Select portal label={t("medical.booking.team.second")} value={second.doctor} disabled={disabled}
          options={[{ value: "", label: t("appointment.selectResource") }, ...doctors.map(doctor => ({ value: doctor.id, label: doctor.name }))]}
          onChange={event => setSecond({ ...second, doctor: event.target.value })} />
        <Select portal label={t("medical.booking.secondRoom")} value={second.room} disabled={disabled}
          options={[{ value: "", label: t("medical.booking.unspecified") }, ...rooms.map(room => ({ value: room.id, label: room.name }))]}
          onChange={event => setSecond({ ...second, room: event.target.value })} />
      </div>}
    </section>;
}

export function BookingReminderEditor({ start, timeZone, reminder, setReminder, contacts, preferred, disabled }: {
  start: string; timeZone: string;
  reminder: ReminderDraft; setReminder: (value: ReminderDraft) => void;
  contacts: Map<string, BookingContact>; preferred: string; disabled: boolean;
}) {
  const { t, language } = useI18n();
  const recipient = reminder.phone || (contacts.has(preferred) ? preferred : contacts.keys().next().value || "");
  const scheduled = reminderBeforeVisit(start, reminder.leadHours);
  return <section className="visit-stack">
      <label className="flex min-h-8 items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="platforma-focus-ring h-4 w-4 accent-brand-600" checked={reminder.enabled} disabled={disabled}
          onChange={event => setReminder({ ...reminder, enabled: event.target.checked })} />{t("medical.booking.saveReminder")}
      </label>
      {reminder.enabled && <>
        <div className="visit-stack grid-cols-1">
          <Select portal label={t("medical.booking.recipient")} value={contacts.has(recipient) ? recipient : ""} disabled={disabled}
            options={[{ value: "", label: t("medical.booking.choosePhone") },
              ...[...contacts].map(([value, row]) => ({ value, label: `${t(`medical.booking.contactRole.${row.role}`)} · ${row.phone}` }))]}
            onChange={event => setReminder({ ...reminder, phone: event.target.value })} />
          <Select portal label={t("medical.booking.channel")} value={reminder.channel} disabled={disabled}
            options={[{ value: "whatsapp", label: "WhatsApp" }, { value: "sms", label: "SMS" }]}
            onChange={event => setReminder({ ...reminder, channel: event.target.value as BookingReminder["channel"] })} />
          <Select portal label={t("booking.leadTime")} value={String(reminder.leadHours)} disabled={disabled}
            options={[{ value: "1", label: t("booking.leadOne") }, { value: "2", label: t("booking.leadTwo") },
              { value: "24", label: t("booking.leadDay") }, { value: "0", label: t("booking.leadCustom") }]}
            onChange={event => setReminder({ ...reminder, leadHours: Number(event.target.value) })} />
          {!reminder.leadHours && <Input label={t("medical.booking.sendTime")} type="datetime-local" value={reminder.send_at} disabled={disabled}
            onChange={event => setReminder({ ...reminder, send_at: event.target.value })} />}
          <Select portal label={t("medical.booking.template")} value={reminder.template} disabled={disabled}
            options={["reminder", "confirmation"].map(value => ({ value, label: t(`medical.booking.reminderTemplate.${value}`) }))}
            onChange={event => setReminder({ ...reminder, template: event.target.value as BookingReminder["template"] })} />
        </div>
        {scheduled && <small role="status">{t("medical.booking.sendTime")} · <time dateTime={scheduled}>
          {formatDateTime(scheduled, timeZone, true, language)}</time>
          {Date.parse(scheduled) <= Date.now() && <span className="block text-platforma-danger">{t("booking.reminderPast")}</span>}
        </small>}
        <small>{t("medical.booking.reminderDraftHint")}</small>
      </>}
    </section>;
}
