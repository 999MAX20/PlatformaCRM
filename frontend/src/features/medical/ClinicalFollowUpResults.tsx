import { useEffect } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import axios from "axios";
import { medicalReceptionApi, receptionPrimaryQueryKey, type FollowUpPlanStep, type FollowUpScope } from "../../api/medicalReception";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { formatDateTime, dateInTimeZone } from "../../lib/format";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { localeByLanguage } from "../calendar/calendarConstants";

export function ClinicalFollowUpResults({ scope, planSteps, planVersionId, onDenied, unsaved, appointmentPage = false }: {
  scope: FollowUpScope; onDenied: (cause: unknown) => void; unsaved: boolean; appointmentPage?: boolean;
  planSteps?: FollowUpPlanStep[]; planVersionId?: number;
}) {
  const { t, language } = useI18n();
  const navigate = useNavigate();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const results = useInfiniteQuery({
    queryKey: [...receptionPrimaryQueryKey(scope), user?.id],
    queryFn: ({ pageParam, signal }) => medicalReceptionApi.primary({ ...scope, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: page => page.next_offset ?? undefined,
    gcTime: 0,
    retry: false,
  });
  const error = results.error;
  const denied = axios.isAxiosError(error) && [401, 403, 404].includes(error.response?.status ?? 0);
  useEffect(() => {
    if (denied) onDenied(error);
  }, [denied, error, onDenied]);
  const rows = denied ? [] : results.data?.pages.flatMap(page => page.results) ?? [];
  const timeZone = business?.timezone || "UTC";
  return <section className="space-y-3 border-t border-platforma-border pt-4" data-testid="clinical-follow-up-results">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold">{t("medical.reception.results")}</h2>
      <Button type="button" size="lg" variant="secondary" disabled={results.isFetching} onClick={() => void results.refetch()}>{t("medical.clinical.reload")}</Button>
    </div>
    {error && !denied ? <ErrorState message={getApiErrorMessage(error)} /> : null}
    <ul className="divide-y divide-platforma-border">{rows.map(row => {
      const planStep = row.source_version_id === planVersionId && planSteps?.find(step => step.id === row.source_plan_step_id);
      return <li key={row.id} className="space-y-2 py-3" data-testid={`clinical-follow-up-${row.id}`}>
        <p className="break-words font-medium">{row.service_name} · {row.recommended_from} — {row.recommended_until}</p>
        {planStep && <p className="break-words text-sm">{t("medical.reception.planStep")} · {planStep.label}</p>}
        <p className="break-words text-sm">{t(`medical.reception.state.${row.state}`)}{row.assignee_name ? ` · ${row.assignee_name}` : ""}</p>
        {row.appointment_start_at ? <p className="text-sm">{formatDateTime(row.appointment_start_at, timeZone, true, localeByLanguage[language])}</p> : null}
        {row.booked_appointment_id && row.appointment_start_at ? <Button type="button" size="lg" variant="secondary" disabled={unsaved}
          onClick={() => navigate(appointmentPage ? `/app/appointments/${row.booked_appointment_id}` :
            `/app/calendar?appointment=${row.booked_appointment_id}&date=${dateInTimeZone(row.appointment_start_at!, timeZone)}`)}>
          {t(appointmentPage ? "clients.pageOpenAppointment" : "medical.plan.openBooking")}</Button> : null}
      </li>;
    })}</ul>
    {results.isFetching ? <LoadingState /> : !error && !rows.length ? <p className="text-sm text-platforma-subtle">{t("medical.reception.noRequests")}</p> : null}
    {results.hasNextPage && !error ? <Button type="button" size="lg" variant="secondary" disabled={results.isFetching} onClick={() => void results.fetchNextPage()}>{t("medical.templates.more")}</Button> : null}
  </section>;
}
