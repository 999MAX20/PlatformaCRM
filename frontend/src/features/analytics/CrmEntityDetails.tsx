import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { analyticsApi } from "../../api/analytics";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { WorkspaceEntitySelection } from "../../types/analyticsWorkspace";
import { ReportTable } from "./WorkspaceSections";

export function CrmEntityDetails({ business, userId, selection }: { business: Business; userId: Id; selection: WorkspaceEntitySelection }) {
  const { t, language } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const { kind, period, title } = selection;
  const rows = useQuery({
    queryKey: ["analytics-crm-entities", userId, business.id, kind, period, page, pageSize],
    queryFn: ({ signal }) => analyticsApi.crmEntities(business.id, period, kind, page, pageSize, signal), retry: false,
  });
  if (rows.isPending) return <LoadingState />;
  if (rows.error) return <ErrorState inFlow error={rows.error} onReadRetry={() => rows.refetch({ cancelRefetch: false })} retrying={rows.isFetching} />;
  const lead = kind === "converted_leads";
  return <div className="space-y-4" data-testid="analytics-crm-entity-details">
    <p className="text-sm text-platforma-subtle">{period.start} — {period.end} · {business.timezone}</p>
    <ReportTable title={title} columns={[lead ? t("nav.leads") : t("nav.deals"), t("appointment.date")]}
      rows={rows.data.results.map(row => [
        <Link className="platforma-focus-ring underline underline-offset-4" to={`/app/${lead ? "leads" : "deals"}/${row.id}`}>
          {lead ? t("crmCard.leadNumber", { id: row.id }) : row.title || t("conversations.dealFallback", { id: row.id })}
        </Link>, formatDateTime(row.created_at || row.won_at, business.timezone, true, language),
      ])} />
    <CrmPagination compact shown={rows.data.results.length} total={rows.data.count} page={page} pageSize={pageSize}
      onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />
  </div>;
}
