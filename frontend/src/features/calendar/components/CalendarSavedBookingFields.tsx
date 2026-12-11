import type { ReactNode } from "react";

import type { PatientAdministration } from "../../../api/medicalPatients";
import { BookingContactsEditor, BookingWhatsAppLink } from "../../../components/forms/BookingVisitExtras";
import { bookingDetailsArea, bookingFieldCard, bookingFieldPair, bookingPatientArea, bookingPatientCard, bookingRecordGrid, bookingScheduleArea, bookingScheduleRow } from "../../../components/forms/bookingRecordLayout";
import { Input } from "../../../components/ui/Input";
import { formatDateTime, formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Appointment, Client } from "../../../types";
import { formatTime } from "../calendarUtils";

type Props = {
  appointment: Appointment;
  client: Client | null;
  identity?: PatientAdministration;
  timeZone: string;
  currency: string;
  canViewPrice: boolean;
  patientState: ReactNode;
  patientActions: ReactNode;
  scheduleActionTarget: (element: HTMLDivElement | null) => void;
  reasonTarget: (element: HTMLDivElement | null) => void;
  statusTarget: (element: HTMLDivElement | null) => void;
  recordNumber?: string;
  visitNotes: ReactNode;
  details?: ReactNode;
  history?: ReactNode;
};

function ScheduleValue({ label, value }: { label: string; value?: string | null }) {
  return <div className="min-w-0">
    <dt className="text-sm font-medium text-platforma-subtle">{label}</dt>
    <dd className="mt-1 break-words text-sm font-medium">{value || "—"}</dd>
  </div>;
}

export function CalendarSavedBookingFields({ appointment, client, identity, timeZone, currency, canViewPrice,
  patientState, patientActions, scheduleActionTarget, reasonTarget, statusTarget, recordNumber, visitNotes, details, history }: Props) {
  const { language, t } = useI18n();
  const primaryRoom = appointment.reserved_resources?.find(row => row.resource !== appointment.second_room);
  const reminder = appointment.booking_reminder;
  const patient = identity?.demographics;
  const name = client?.full_name || appointment.client_name || "";
  const day = new Intl.DateTimeFormat(language, {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone,
  }).format(new Date(appointment.start_at));
  return <div className={bookingRecordGrid} data-testid="booking-appointment-layout">
    <div className={bookingPatientArea}>
      <section className={bookingPatientCard} data-testid="booking-patient-card">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t("appointment.client")}</h3>
          {patientActions}
        </header>
        <Input label={t("medical.fullName")} value={name} title={name} readOnly />
        {client && <div className="flex items-end gap-2"><div className="min-w-0 flex-1">
          <Input label={t("medical.search.phone")} value={client.phone} type="tel" readOnly />
        </div><BookingWhatsAppLink phone={client.phone} /></div>}
        <div className={bookingFieldPair}>
          <div ref={statusTarget} className="empty:hidden" />
          {(identity || recordNumber) && <Input label={t("medical.booking.recordNumber")} value={recordNumber || ""}
            placeholder={t("medical.booking.recordPending")} readOnly />}
          {identity && <>
            <Input label={t("medical.birth")} value={patient?.date_of_birth || ""} readOnly />
            <Input label={t("medical.sex")} value={patient?.sex === "male" || patient?.sex === "female" ? t(`medical.booking.${patient.sex}`) : patient?.sex || ""} readOnly />
            <Input label={t("medical.iin")} value={identity.iin ? `•••• ${identity.iin.slice(-4)}` : ""} readOnly />
            <Input label={t("medical.address")} value={patient?.address || ""} readOnly />
            {(["mother", "father"] as const).map(parent => {
              const parentName = patient?.[`${parent}_name`];
              const phone = patient?.[`${parent}_phone`];
              return parentName || phone ? <Input key={parent} label={t(`calendar.card.${parent}_name`)}
                value={[parentName, phone].filter(Boolean).join(" · ")} readOnly /> : null;
            })}
          </>}
        </div>
        {appointment.booking_first_visit && <p className="text-sm font-medium">{t("medical.booking.firstVisit")}</p>}
        {patientState}
      </section>
      {client && <BookingContactsEditor primary={client.phone} value={{
        phones: client.booking_contacts?.phones ?? [], preferred_phone: client.booking_contacts?.preferred_phone ?? "",
      }} />}
    </div>
    <div className={bookingScheduleArea}>
      <section className={bookingFieldCard}>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t("medical.booking.draft.parameters")}</h3>
          <div ref={scheduleActionTarget} className="empty:hidden" />
        </header>
        <div className={bookingScheduleRow}>
          <Input label={t("appointment.date")} value={day} readOnly />
          <Input label={t("branches.start")} value={formatTime(appointment.start_at, language, timeZone)} readOnly />
          <Input label={t("branches.end")} value={formatTime(appointment.end_at, language, timeZone)} readOnly />
        </div>
        <dl className={bookingFieldPair}>
          <ScheduleValue label={t("branches.branch")} value={appointment.branch_name} />
          <ScheduleValue label={t("calendar.shiftRoom")} value={primaryRoom?.resource_name} />
          <ScheduleValue label={t("medical.booking.draft.doctor")} value={appointment.resource_name} />
          <ScheduleValue label={t("medical.booking.assistant")} value={appointment.booking_assistant_name} />
        </dl>
        <div className={bookingFieldPair}>
          {!!appointment.service_name && <Input label={t("appointment.service")} value={appointment.service_name} readOnly />}
          {canViewPrice && appointment.booked_price != null && <Input label={t("visitCalculation.bookedPrice")}
            value={formatMoney(appointment.booked_price, currency, language)} readOnly />}
          {appointment.second_resource && <>
            <Input label={t("medical.booking.secondStaff")} value={appointment.second_resource_name || ""} readOnly />
            <Input label={t("medical.booking.secondRoom")} value={appointment.second_room_name || ""} readOnly />
          </>}
        </div>
        <div ref={reasonTarget} className="empty:hidden" />
        {history}
        {appointment.responsible_user_name && <details>
          <summary className="platforma-focus-ring cursor-pointer text-sm font-semibold">{t("common.additionalDetails")}</summary>
          {appointment.responsible_user_name && <Input label={t("appointment.responsible")} value={appointment.responsible_user_name} readOnly />}
        </details>}
      </section>
      {reminder?.send_at && <section className={bookingFieldCard} aria-label={t("medical.booking.reminderSaved")}>
        <h3 className="font-semibold">{t("medical.booking.reminderSaved")}</h3>
        <div className={bookingFieldPair}>
          <Input label={t("medical.booking.recipient")} value={reminder.phone || ""} readOnly />
          <Input label={t("medical.booking.channel")} value={reminder.channel === "whatsapp" ? "WhatsApp" : "SMS"} readOnly />
          {reminder.template && <Input label={t("medical.booking.template")}
            value={t(`medical.booking.reminderTemplate.${reminder.template}`)} readOnly />}
          <Input label={t("medical.booking.sendTime")} value={formatDateTime(reminder.send_at, timeZone, true, language)} readOnly />
        </div>
      </section>}
    </div>
    <div className={bookingDetailsArea}>
      <section className={bookingFieldCard}>
        <h3 className="font-semibold">{t("medical.booking.catalog.links")}</h3>
        {visitNotes}
        {details}
      </section>
    </div>
  </div>;
}
