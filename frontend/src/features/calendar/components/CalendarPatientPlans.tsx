import { useQuery } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { visitPlansApi, type VisitPlan } from "../../../api/visitPlans";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { canViewFinanceAmounts, canViewVisitPlans, hasPermission } from "../../../lib/permissions";
import type { Appointment } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { BookingPlanEditor, type PlanEdit } from "./BookingPlanEditor";

export function CalendarPatientPlans({ businessId, clientId, userId, appointment, patient, timezone }: {
  businessId: number; clientId: number; userId?: number; appointment?: Appointment; patient?: string; timezone: string;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<PlanEdit>();
  const [saved, setSaved] = useState(false);
  const allowed = canViewVisitPlans(user, businessId);
  const financial = canViewFinanceAmounts(user, businessId);
  const id = appointment?.visit_plan;
  const plans = useQuery({
    queryKey: ["visit-plans", "calendar-patient", businessId, clientId, userId, page],
    queryFn: ({ signal }) => visitPlansApi.list({ business: businessId, client: clientId, page, archived: false }, signal),
    enabled: allowed, retry: false,
  });
  const linked = useQuery({
    queryKey: ["visit-plans", "calendar-linked", businessId, clientId, userId, id],
    queryFn: () => visitPlansApi.get(businessId, id!), enabled: allowed && !!id, retry: false,
  });
  if (!allowed) return null;
  const belongs = (plan: VisitPlan) => plan.business === businessId && plan.client === clientId;
  const current = linked.data && belongs(linked.data) ? linked.data : undefined;
  const entries = (plans.data?.results ?? []).filter(plan => belongs(plan) && plan.id !== current?.id);
  if (current) entries.unshift(current);
  const open = (target: PlanEdit) => { setSaved(false); setEdit(target); };
  const showList = !entries.length && plans.isSuccess && (!id || linked.isSuccess);
  const listUrl = `/app/appointments?view=plans&client=${clientId}`;
  return <section className="book-pt">
    <div className="bp-top">
      <h3>{t("plans.title")}</h3>
      {hasPermission(user, businessId, "appointments", "create") && <button type="button" className="bt-btn bp-create"
        onClick={() => open("create")}><Plus size={16} aria-hidden />{t("plans.create")}</button>}
    </div>
    {saved && <p role="status">{t("common.saved")}</p>}
    {(plans.isPending || (id && linked.isPending)) && <LoadingState />}
    {plans.error && <ErrorState inFlow error={plans.error} onReadRetry={() => plans.refetch()} retrying={plans.isFetching} />}
    {id && linked.error && <ErrorState inFlow error={linked.error} onReadRetry={() => linked.refetch()} retrying={linked.isFetching} />}
    {showList && <div className="bp-block"><p>{t("plans.empty")}</p>
      <a href={listUrl} className="platforma-focus-ring underline" target="_blank" rel="noopener noreferrer">{t("medical.booking.plan.full")}</a>
    </div>}
    {entries.map(plan => {
      const terms = financial && plan.money?.terms_current ? plan.money.terms : null;
      const money = terms && new Intl.NumberFormat(language, {
        style: "currency", currency: terms.currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 2,
      });
      return <section className="bp-block" key={plan.id}>
        <div className="bt-head">
          <h3>{t("plans.plan")} №{plan.id}</h3>
          {id === plan.id && <span className="bp-tag" data-success>{t("medical.booking.plan.linked")}</span>}
        </div>
        {!plan.steps.length && <p>{t("plans.emptySteps")}</p>}
        {plan.steps.map((step, index) => {
          const amount = terms?.lines.find(line => line.step === step.id)?.amount;
          const date = step.start_at && new Intl.DateTimeFormat(language, {
            day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: timezone,
          }).format(new Date(step.start_at));
          const status = step.removed_at ? t("plans.removed") : !step.appointment ? t("medical.booking.plan.noDate")
            : step.status === "created" || step.status === "rescheduled" ? t("records.planned")
            : step.status === "completed" ? t("medical.booking.plan.done") : t(`status.${step.status}`);
          return <div className="bt-row" key={step.id} aria-current={step.appointment === appointment?.id ? "step" : undefined}>
            <div>
              <strong>{index + 1}. {step.service_name}</strong>
              <small>{step.resource_name}{date && <span className="bp-date">{step.resource_name && " / "}{date}</span>}</small>
            </div>
            <div className="bp-values">
              {money && amount != null && <span>{money.format(Number(amount))}</span>}
              <span className="bp-tag" data-success={step.status === "completed" && !step.removed_at}>{status}</span>
            </div>
          </div>;
        })}
        <div className="bp-foot">
          <small>{terms ? t("medical.booking.plan.source") : plan.responsible_user_name}</small>
          {money && terms && <strong>{t("medical.booking.plan.total")} {money.format(Number(terms.total))}</strong>}
        </div>
        <button type="button" className="bt-btn" onClick={() => open({ plan })}>
          <Pencil size={16} aria-hidden />{t("medical.booking.plan.open")}
        </button>
      </section>;
    })}
    {(plans.data?.previous || plans.data?.next) && <div className="mt-3 flex flex-wrap gap-2">
      <Button variant="secondary" disabled={!plans.data.previous} onClick={() => setPage(value => value - 1)}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!plans.data.next} onClick={() => setPage(value => value + 1)}>{t("pagination.next")}</Button>
    </div>}
    {edit && <BookingPlanEditor business={businessId} client={clientId} timezone={timezone}
      patient={patient || appointment?.client_name || entries[0]?.client_name || ""}
      edit={edit} close={changed => { setEdit(undefined); if (changed) { setPage(1); setSaved(true); } }} />}
  </section>;
}
