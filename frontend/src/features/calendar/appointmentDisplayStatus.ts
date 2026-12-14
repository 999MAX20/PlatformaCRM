import type { Appointment } from "../../types";

export const dentalVisitRefreshInterval = 10_000;

export function appointmentDisplayStatus(appointment: Pick<Appointment, "status" | "visit_status">) {
  return appointment.visit_status ? `visit_${appointment.visit_status}` : appointment.status;
}

export function hasClinicalAppointmentEntry(appointment: Appointment) {
  // The CRM response can mask the client ID independently of assigned clinical access.
  return !appointment.is_archived && ["created", "confirmed", "rescheduled"].includes(appointment.status);
}

export function clinicalAppointmentEntryLabel(inProgress: boolean) {
  return inProgress ? "records.continueVisit" : "calendar.card.openVisit";
}
