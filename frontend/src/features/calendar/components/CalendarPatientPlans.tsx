import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { visitPlansApi } from "../../../api/visitPlans";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";

export function CalendarPatientPlans({ businessId, clientId, userId, openPlans }: {
  businessId: number; clientId: number; userId?: number; openPlans?: (id?: number) => void;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const plans = useQuery({
    queryKey: ["visit-plans", "calendar-patient", businessId, clientId, userId, page],
    queryFn: ({ signal }) => visitPlansApi.list({ business: businessId, client: clientId, page, archived: false }, signal), retry: false,
  });
  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-semibold">{t("calendar.card.patientPlans")}</h3>
        {openPlans && <p className="text-sm text-platforma-subtle">{t("calendar.card.noLinkedPlan")}</p>}
      </div>
      {openPlans && <Button type="button" variant="secondary" onClick={() => openPlans()}>{t("plans.title")}</Button>}
    </div>
    {plans.isPending ? <LoadingState /> : plans.error ? <ErrorState inFlow error={plans.error} onReadRetry={() => plans.refetch()} retrying={plans.isFetching} />
      : <>
        {plans.data.results.length > 0 && <ul className="divide-y divide-platforma-border rounded-card border border-platforma-border px-4">
          {plans.data.results.map(plan => <li key={plan.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div className="min-w-0 break-words">
              <p className="font-semibold">{t("plans.plan")} #{plan.id}</p>
              <p className="text-platforma-subtle">{plan.steps.filter(step => !step.removed_at).map(step => step.service_name).join(", ")}</p>
            </div>
            {openPlans && <Button size="sm" variant="secondary" onClick={() => openPlans(plan.id)}>{t("calendar.card.openPlan")}</Button>}
          </li>)}
        </ul>}
        {!openPlans && plans.data.results.length === 0 && <p className="text-sm text-platforma-subtle">{t("medical.booking.draft.noSteps")}</p>}
        {(plans.data.previous || plans.data.next) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!plans.data.previous} onClick={() => setPage(current => current - 1)}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={!plans.data.next} onClick={() => setPage(current => current + 1)}>{t("pagination.next")}</Button>
        </div>}
      </>}
  </section>;
}
