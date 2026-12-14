import { skipToken, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { crmCardsApi } from "../../api/crmCards";

export function useBookingDocumentReturn(businessId: number | undefined, userId: number | undefined, enabled: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state;
  const appointmentId = state?.bookingFilesAppointment ?? state?.bookingDocumentsAppointment;
  const query = useQuery({
    queryKey: ["crm-card", "appointment", appointmentId, businessId, userId],
    queryFn: enabled && businessId && userId && Number.isSafeInteger(appointmentId) && appointmentId > 0
      ? ({ signal }) => crmCardsApi.get({ type: "appointment", id: appointmentId, business: businessId }, signal)
      : skipToken,
    retry: false,
  });
  const candidate = query.data?.appointment;
  const appointment = enabled && !query.error && candidate?.business === businessId && !candidate?.is_archived
    ? candidate : undefined;
  const closeReturn = () => {
    if (!appointmentId) return;
    void navigate(location.pathname + location.search + location.hash, { replace: true,
      state: { ...state, bookingDocumentsAppointment: undefined, bookingFilesAppointment: undefined } });
  };
  return { appointment, closeReturn };
}
