import { MessageCircle } from "lucide-react";
import { useI18n } from "../../lib/i18n";
import type { BookingReminder, Resource } from "../../types";
import type { BookingContact, BookingContacts } from "../../types/crm";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";

const roles = ["patient", "mother", "father", "representative", "other"] as const;

export function bookingPhoneKey(phone: string) {
  return phone.replace(/[^0-9]/g, "").replace(/^8(?=\d{10}$)/, "7");
}

export function bookingPhoneOptions(primary: string, contacts: BookingContact[]) {
  const options = new Map<string, BookingContact>();
  for (const contact of [{ phone: primary, role: "patient" as const }, ...contacts]) {
    const key = bookingPhoneKey(contact.phone);
    if (key.length >= 7 && key.length <= 15 && !options.has(key)) options.set(key, contact);
  }
  return options;
}

export function BookingWhatsAppLink({ phone, disabled = false }: { phone: string; disabled?: boolean }) {
  const key = bookingPhoneKey(phone);
  if (disabled || key.length < 7 || key.length > 15) return null;
  return <a aria-label="WhatsApp" title="WhatsApp"
    className="platforma-focus-ring inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control border border-platforma-control bg-surface-card text-brand-700 hover:bg-surface-hover"
    href={`https://wa.me/${key}`} target="_blank" rel="noopener noreferrer">
    <MessageCircle size={18} aria-hidden="true" />
  </a>;
}

export function BookingContactsEditor({ value, primary, onChange, disabled = false, editable = false }: {
  value: BookingContacts; primary: string; onChange?: (value: BookingContacts) => void; disabled?: boolean; editable?: boolean;
}) {
  const { t } = useI18n();
  const options = bookingPhoneOptions(primary, value.phones);
  const contact = options.get(value.preferred_phone) ?? options.values().next().value;
  const setPhone = (index: number, change: Partial<BookingContact>) => {
    const phones = value.phones.map((row, i) => i === index ? { ...row, ...change } : row);
    const preferred = value.preferred_phone === bookingPhoneKey(value.phones[index].phone) && value.preferred_phone;
    onChange?.({ phones, preferred_phone: preferred ? bookingPhoneKey(phones[index].phone) : value.preferred_phone });
  };
  if (!editable && !value.phones.length && !contact) return null;
  return <section className="space-y-2" aria-label={t("medical.booking.contacts")}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {editable && <Button type="button" variant="secondary" size="sm" disabled={disabled || value.phones.length >= 8}
        onClick={() => onChange?.({ ...value, phones: [...value.phones, { phone: "", role: "other" }] })}>{t("medical.booking.addPhone")}</Button>}
    </div>
    {value.phones.map((row, index) => <div key={index} className="grid min-w-0 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
      <Input label={t("medical.booking.additionalPhone", { number: index + 1 })} type="tel" maxLength={32} value={row.phone}
        disabled={disabled} readOnly={!editable} onChange={event => setPhone(index, { phone: event.target.value })} />
      <Select portal label={t("medical.booking.phoneRole")} value={row.role} disabled={disabled || !editable}
        options={roles.map(role => ({ value: role, label: t(`medical.booking.contactRole.${role}`) }))}
        onChange={event => setPhone(index, { role: event.target.value as BookingContact["role"] })} />
      {editable && <Button type="button" variant="secondary" size="sm" disabled={disabled}
        aria-label={t("medical.booking.removePhone", { number: index + 1 })}
        onClick={() => onChange?.({ phones: value.phones.filter((_, item) => item !== index),
          preferred_phone: value.preferred_phone === bookingPhoneKey(row.phone) ? "" : value.preferred_phone })}>
        {t("medical.booking.removeContact")}
      </Button>}
    </div>)}
    {value.phones.length > 0 && <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-40 flex-1"><Select portal label={t("medical.booking.preferredPhone")}
        value={bookingPhoneKey(contact?.phone ?? "")} disabled={disabled || !editable || !options.size}
        options={options.size ? [...options].map(([value, row]) => ({ value, label: `${t(`medical.booking.contactRole.${row.role}`)} · ${row.phone}` }))
          : [{ value: "", label: t("medical.booking.choosePhone") }]}
        onChange={event => onChange?.({ ...value, preferred_phone: event.target.value })} /></div>
      {contact && bookingPhoneKey(contact.phone) !== bookingPhoneKey(primary) &&
        <BookingWhatsAppLink phone={contact.phone} disabled={disabled} />}
    </div>}
  </section>;
}

export type SecondDraft = { enabled: boolean; doctor: string; room: string };
export const emptySecondAssignment: SecondDraft = { enabled: false, doctor: "", room: "" };
type ReminderDraft = BookingReminder & { enabled: boolean };

export function BookingSecondAssignment({ second, setSecond, doctors, rooms, disabled, showOvertime = true }: {
  second: SecondDraft; setSecond: (value: SecondDraft) => void; doctors: Resource[];
  rooms: { id: number; name: string }[]; disabled: boolean; showOvertime?: boolean;
}) {
  const { t } = useI18n();
  return <section className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex min-h-8 items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="platforma-focus-ring h-4 w-4 accent-brand-600" checked={second.enabled}
          disabled={disabled || (!second.enabled && (!doctors.length || !rooms.length))}
          onChange={event => setSecond({ enabled: event.target.checked, doctor: "", room: "" })} />{t("medical.booking.secondStaff")}
      </label>
      {showOvertime && <label className="flex min-h-8 items-center gap-2 text-sm text-platforma-subtle" title={t("medical.booking.draft.overtimeHint")}>
        <input type="checkbox" className="h-4 w-4" disabled />{t("medical.booking.overtime")}
      </label>}
    </div>
      {second.enabled && <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Select portal label={t("medical.booking.secondStaff")} value={second.doctor} disabled={disabled}
          options={[{ value: "", label: t("appointment.selectResource") }, ...doctors.map(doctor => ({ value: doctor.id, label: doctor.name }))]}
          onChange={event => setSecond({ ...second, doctor: event.target.value })} />
        <Select portal label={t("medical.booking.secondRoom")} value={second.room} disabled={disabled}
          options={[{ value: "", label: t("medical.booking.unspecified") }, ...rooms.map(room => ({ value: room.id, label: room.name }))]}
          onChange={event => setSecond({ ...second, room: event.target.value })} />
      </div>}
    </section>;
}

export function BookingReminderEditor({ reminder, setReminder, contacts, preferred, disabled }: {
  reminder: ReminderDraft; setReminder: (value: ReminderDraft) => void;
  contacts: Map<string, BookingContact>; preferred: string; disabled: boolean;
}) {
  const { t } = useI18n();
  const recipient = reminder.phone || (contacts.has(preferred) ? preferred : contacts.keys().next().value || "");
  return <section className="space-y-2">
      <label className="flex min-h-8 items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="platforma-focus-ring h-4 w-4 accent-brand-600" checked={reminder.enabled} disabled={disabled}
          onChange={event => setReminder({ ...reminder, enabled: event.target.checked })} />{t("medical.booking.saveReminder")}
      </label>
      {reminder.enabled && <>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Select portal label={t("medical.booking.recipient")} value={contacts.has(recipient) ? recipient : ""} disabled={disabled}
            options={[{ value: "", label: t("medical.booking.choosePhone") },
              ...[...contacts].map(([value, row]) => ({ value, label: `${t(`medical.booking.contactRole.${row.role}`)} · ${row.phone}` }))]}
            onChange={event => setReminder({ ...reminder, phone: event.target.value })} />
          <Select portal label={t("medical.booking.channel")} value={reminder.channel} disabled={disabled}
            options={[{ value: "whatsapp", label: "WhatsApp" }, { value: "sms", label: "SMS" }]}
            onChange={event => setReminder({ ...reminder, channel: event.target.value as BookingReminder["channel"] })} />
          <Select portal label={t("medical.booking.template")} value={reminder.template} disabled={disabled}
            options={["reminder", "confirmation"].map(value => ({ value, label: t(`medical.booking.reminderTemplate.${value}`) }))}
            onChange={event => setReminder({ ...reminder, template: event.target.value as BookingReminder["template"] })} />
          <Input label={t("medical.booking.sendTime")} type="datetime-local" value={reminder.send_at} disabled={disabled}
            onChange={event => setReminder({ ...reminder, send_at: event.target.value })} />
        </div>
        <p className="text-sm text-platforma-subtle">{t("medical.booking.reminderDraftHint")}</p>
      </>}
    </section>;
}
