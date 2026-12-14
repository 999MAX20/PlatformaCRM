import { useInfiniteQuery } from "@tanstack/react-query";
import { medicalClinicalApi, type ClinicalContent, type ClinicalReadScope } from "../../api/medicalClinical";
import { useI18n } from "../../lib/i18n";
import { canViewVisitPlans } from "../../lib/permissions";
import type { Appointment } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { useVisitLabels } from "./visitContext";

type Step = NonNullable<ClinicalContent["plan_steps"]>[number];

// Only a visible plan step can supply a destination. Service, tooth and date are not unique.
export function usePlanLinks(scope: ClinicalReadScope | undefined, zone: string, current?: Appointment) {
  const { user } = useAuth();
  const { t } = useI18n();
  const { date, clock, interval } = useVisitLabels(zone);
  const enabled = !!scope && canViewVisitPlans(user, scope.business_id);
  const plans = useInfiniteQuery({
    queryKey: ["patient-treatment-linked-visits", user?.id, scope, "pages"], enabled,
    initialPageParam: undefined as number | undefined, gcTime: 0, retry: false,
    queryFn: ({ signal, pageParam }) => medicalClinicalApi.patientPlans({ ...scope!, archived: false, before_id: pageParam }, signal),
    getNextPageParam: data => data.next_before_id ?? undefined,
  });
  const rows = enabled && !plans.error ? plans.data?.pages.flatMap(page => page.results) ?? [] : [];
  const links = new Map(rows.flatMap(plan => plan.steps.map(item => [item.id, item] as const)));
  const describe = (step: Step, withStatus = false) => {
    const plan = rows.find(item => item.id === step.visit_step?.plan_id);
    const linked = plan?.steps.find(item => item.id === step.visit_step?.id);
    const target = linked?.removed_at ? undefined : linked?.appointment;
    const when = linked?.start_at && date(linked.start_at) + ", " +
      (current && current.id === target ? interval(current) : clock(linked.start_at));
    const detail = linked?.removed_at ? t("plans.removed") : target ?
      [t("dental.page.visitId", { id: target }), when, withStatus && linked?.status && t(`status.${linked.status}`)].filter(Boolean).join(" / ")
      : step.visit_step && !linked ? step.visit_step.service_name : t("plans.unscheduled");
    const teeth = step.teeth?.map(n => t("dental.page.toothWhere", { n })).join(", ");
    return { target, linked, detail: [teeth, detail].filter(Boolean).join(" / ") };
  };
  return { plans, rows, links, describe };
}
