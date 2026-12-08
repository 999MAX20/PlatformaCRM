import { queryOptions } from "@tanstack/react-query";
import { paymentsApi } from "../../../api/payments";
import type { Appointment } from "../../../types";

export function calendarAppointmentPaymentQuery(appointment: Pick<Appointment, "business" | "id">, clientId: number, userId: number, page = 1) {
  return queryOptions({
    queryKey: ["client-payments", "calendar", appointment.business, appointment.id, clientId, userId, page],
    queryFn: ({ signal }) => paymentsApi.forAppointment({ business: appointment.business, client: clientId, appointment: appointment.id, page }, signal),
    retry: false,
  });
}

export function netAppointmentPayment(total: { received: string; refunded: string }) {
  return Math.round(Number(total.received) * 100) - Math.round(Number(total.refunded) * 100);
}
