import { skipToken, useQuery } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router";

import { crmCardsApi } from "../../api/crmCards";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Appointment } from "../../types";

export type CalendarRecord = Pick<Appointment, "id" | "start_at">;

export function useCalendarRecordLink(businessId: number, userId: number | undefined, canView: boolean) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const requested = params.get("record");
  const id = requested && /^[1-9]\d*$/.test(requested) ? Number(requested) : 0;
  const enabled = canView && userId != null && Number.isSafeInteger(id) && id > 0;
  const query = useQuery({
    queryKey: ["crm-card", "appointment", id, businessId, userId],
    queryFn: enabled ? ({ signal }) => crmCardsApi.get({ type: "appointment", id, business: businessId }, signal) : skipToken,
    retry: false,
  });
  const appointment = query.data?.appointment;

  function open(id: number, date: string) {
    const next = new URLSearchParams(params);
    next.set("record", String(id));
    next.set("date", date);
    setParams(next, { replace: true, state });
  }

  function close() {
    const next = new URLSearchParams(params);
    next.delete("record");
    setParams(next, { replace: true, state: { ...state, bookingPaymentAppointment: undefined, bookingDocumentsAppointment: undefined, bookingFilesAppointment: undefined } });
  }

  return {
    id,
    active: requested !== null,
    appointment: enabled && !query.error && appointment?.business === businessId && !appointment.is_archived ? appointment : undefined,
    pending: enabled && query.isPending,
    error: query.error,
    retry: enabled && query.error ? () => query.refetch({ cancelRefetch: false }) : undefined,
    open,
    close,
  };
}

export function CalendarRecordLinkState({ pending, error, retry, close }: {
  pending: boolean; error: unknown; retry?: () => Promise<unknown>; close: () => void;
}) {
  const { t } = useI18n();
  return <div className="self-start px-4">
    {pending ? <LoadingState /> : <ErrorState inFlow error={error || undefined}
      message={error ? undefined : t("crmCard.loadError")} onReadRetry={retry} />}
    <Button type="button" variant="secondary" size="sm" onClick={close}>{t("common.close")}</Button>
  </div>;
}
