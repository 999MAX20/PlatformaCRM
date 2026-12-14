import { VisitCardActions, VisitContact, VisitDemographics, VisitDetails, VisitHead, VisitIdentity, VisitLinks, VisitLockedSelect, VisitPatient, VisitRecordNumber } from "../../../components/forms/BookingVisit";
import type { ReactNode } from "react";

import type { PatientAdministration } from "../../../api/medicalPatients";
import { BookingAllergyProbes } from "../../../components/forms/BookingAllergyProbes";
import { bookingFieldPair, bookingRecordGrid, bookingScheduleArea, bookingScheduleRow } from "../../../components/forms/bookingRecordLayout";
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
  recordNumber?: string | null;
  visitNotes: ReactNode;
  visitActions: ReactNode;
  details?: ReactNode;
  openCard?: () => void;
};

function ScheduleValue({ label, value }: { label: string; value?: string | null }) {
  return <div><dt className="sr-only">{label}</dt><dd><VisitLockedSelect label={label} value={value} /></dd></div>;
}

export function CalendarSavedBookingFields({ appointment, client, identity, timeZone, currency, canViewPrice,
  patientState, patientActions, scheduleActionTarget, reasonTarget, statusTarget, recordNumber, visitActions, visitNotes, details, openCard }: Props) {
  const { language, t } = useI18n();
  const primaryRoom = appointment.reserved_resources?.find(row => appointment.primary_room === undefined
    ? row.resource !== appointment.second_room : row.resource === appointment.primary_room);
  const reminder = appointment.booking_reminder;
  const patient = identity?.demographics;
  const name = client?.full_name || appointment.client_name || "";
  const day = new Intl.DateTimeFormat(language, {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone,
  }).format(new Date(appointment.start_at));
  const contacts = { phones: client?.booking_contacts?.phones ?? [], preferred_phone: client?.booking_contacts?.preferred_phone ?? "" };
  return <div className={bookingRecordGrid} data-testid="booking-appointment-layout">
    <VisitPatient>
      <VisitIdentity name={name} cardId={client?.id} birth={patient?.date_of_birth} />
      {client && <VisitContact key={client.id} phone={client.phone} contacts={contacts} identity={identity} />}
      <div className={bookingFieldPair}>
        <div ref={statusTarget} className="empty:hidden" />
        <VisitRecordNumber number={recordNumber} />
      </div>
      {identity && <VisitDemographics identity={identity} contacts={contacts} />}
      <div className="visit-flags">
        <label className="visit-check"><input type="checkbox" disabled checked={!!appointment.booking_first_visit} />{t("booking.visitUI.firstVisit")}</label>
        {client && appointment.branch && <BookingAllergyProbes businessId={appointment.business} branchId={appointment.branch}
          timeZone={timeZone} clientId={client.id} appointmentId={appointment.id} />}
      </div>
      <VisitCardActions identity={identity} open={openCard} />
      {patientState}
    </VisitPatient>
    <section className={bookingScheduleArea}>
      <VisitHead title={t("medical.booking.draft.parameters")} />
      <VisitDetails>
        {appointment.responsible_user_name && <Input label={t("appointment.responsible")} value={appointment.responsible_user_name} readOnly />}
        {appointment.service_name && <Input label={t("appointment.service")} value={appointment.service_name} readOnly />}
        {patientActions}
      </VisitDetails>
      <div className={bookingScheduleRow}>
        <Input label={t("appointment.date")} value={day} readOnly />
        <Input label={t("branches.start")} value={formatTime(appointment.start_at, language, timeZone)} readOnly />
        <Input label={t("branches.end")} value={formatTime(appointment.end_at, language, timeZone)} readOnly />
      </div>
      <dl className={bookingFieldPair}>
        <ScheduleValue label={t("branches.branch")} value={appointment.branch_name} />
        <ScheduleValue label={t("calendar.shiftRoom")} value={primaryRoom?.resource_name} />
      </dl>
      <div className="visit-reschedule empty:hidden" ref={scheduleActionTarget} />
      <dl className={bookingFieldPair}>
        <ScheduleValue label={t("medical.booking.draft.doctor")} value={appointment.resource_name} />
        <ScheduleValue label={t("medical.booking.assistant")} value={appointment.booking_assistant_name} />
      </dl>
      <label className="visit-check"><input type="checkbox" disabled checked={!!appointment.second_resource} />{t("medical.booking.team.second")}</label>
      {appointment.second_resource && <div className={bookingFieldPair}>
          <Input label={t("medical.booking.team.second")} value={appointment.second_resource_name || ""} readOnly />
          <Input label={t("medical.booking.secondRoom")} value={appointment.second_room_name || ""} readOnly />
      </div>}
      <div ref={reasonTarget} className="empty:hidden" />
      {canViewPrice && <div className="visit-price">
        <small>{t("visitCalculation.bookedPrice")}</small>
        <strong>{appointment.booked_price == null ? t("booking.noPrice") : formatMoney(appointment.booked_price, currency, language).replace(/KZT$/, "₸")}</strong>
      </div>}
      <label className="visit-check"><input type="checkbox" disabled checked={!!reminder?.send_at} />{t("medical.booking.saveReminder")}</label>
      {reminder?.send_at && <section className="visit-stack grid-cols-1" aria-label={t("medical.booking.reminderSaved")}>
        <Input label={t("medical.booking.recipient")} value={reminder.phone || ""} readOnly />
        <Input label={t("medical.booking.channel")} value={reminder.channel === "whatsapp" ? "WhatsApp" : "SMS"} readOnly />
        <Input label={t("medical.booking.sendTime")} value={formatDateTime(reminder.send_at, timeZone, true, language)} readOnly />
        {reminder.template && <Input label={t("medical.booking.template")}
          value={t(`medical.booking.reminderTemplate.${reminder.template}`)} readOnly />}
        <small>{t("medical.booking.reminderSaved")}</small>
      </section>}
      {visitActions}
    </section>
    <VisitLinks>{visitNotes}{details}</VisitLinks>
  </div>;
}
