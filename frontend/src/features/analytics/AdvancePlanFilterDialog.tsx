import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { visitPlansApi } from "../../api/visitPlans";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function AdvancePlanFilterDialog({ business, user, client, onClose, onSelect }: {
  business: Id; user: Id; client?: string; onClose: () => void; onSelect: (plan?: number) => void;
}) {
  const { t } = useI18n();
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const plans = useQuery({
    queryKey: ["visit-plans", "advance-filter", business, user, client, page, archived],
    queryFn: ({ signal }) => visitPlansApi.list({ business, client: client ? Number(client) : undefined, page, archived }, signal),
    retry: false,
    gcTime: 0,
  });
  const data = plans.error ? undefined : plans.data;
  return <Modal open title={t("financeBalances.choosePlan")} onClose={onClose}>
    <div className="space-y-3 min-w-0">
      <Select label={t("plans.status")} value={archived ? "archived" : "active"}
        options={[{ value: "active", label: t("plans.active") }, { value: "archived", label: t("plans.archived") }]}
        onChange={event => { setArchived(event.target.value === "archived"); setPage(1); }} />
      <Button variant="secondary" onClick={() => onSelect()}>{t("common.clearSelection")}</Button>
      {plans.isPending && <LoadingState />}
      {plans.error && <ErrorState error={plans.error} onReadRetry={() => plans.refetch()} retrying={plans.isFetching} />}
      {data && (data.results.length
        ? <ul className="divide-y divide-platforma-border">
          {data.results.map(plan => <li key={plan.id}>
            <Button className="w-full justify-start whitespace-normal text-start break-words" variant="ghost"
              onClick={() => onSelect(plan.id)}>
              {t("plans.plan")} № {plan.id} · {plan.client_name}
            </Button>
          </li>)}
        </ul>
        : <EmptyState title={t("plans.empty")} />)}
      {(data?.previous || data?.next) && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={!data.previous}
          onClick={() => setPage(current => current - 1)}>{t("pagination.previous")}</Button>
        <Button variant="secondary" disabled={!data.next}
          onClick={() => setPage(current => current + 1)}>{t("pagination.next")}</Button>
      </div>}
    </div>
  </Modal>;
}
