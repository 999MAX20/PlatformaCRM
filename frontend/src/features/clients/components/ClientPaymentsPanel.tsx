import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { paymentsApi } from "../../../api/payments";
import { CrmDataTable } from "../../../components/crm/CrmDataTable";
import { CrmListToolbar } from "../../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../../components/crm/CrmPagination";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { canViewFinanceAmounts } from "../../../lib/permissions";
import { useAuth } from "../../auth/AuthProvider";
import { PaymentDocumentButton } from "../../payments/PaymentDocumentButton";
import { PaymentsButton } from "../../payments/PaymentsButton";
import type { Client } from "../../../types";

export function ClientPaymentsPanel({ client, userId, timeZone }: { client: Client; userId: number; timeZone: string }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [kind, setKind] = useState("");
  const query = useQuery({ queryKey: ["client-payments", "client-page", client.business, client.id, userId, page, pageSize, kind],
    queryFn: ({ signal }) => paymentsApi.list({ business: client.business, client: client.id, page, page_size: pageSize, q: "", kind }, signal) });
  const canOpenDocument = canViewFinanceAmounts(user, client.business);
  return <section className="min-w-0 space-y-3">
    <CrmListToolbar>
      <h2 className="!m-0">{t("payments.title")}</h2>
      <Select aria-label={t("payments.kind")} value={kind} onChange={event => { setKind(event.target.value); setPage(1); }}
        options={[{ value: "", label: t("payments.all") }, { value: "receipt", label: t("payments.receipt") },
          { value: "refund", label: t("payments.refundKind") }]} />
    </CrmListToolbar>
    {query.isPending ? <LoadingState /> : query.error ?
      <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> :
      query.data.results.length ? <CrmDataTable footer={<CrmPagination compact total={query.data.count} shown={query.data.results.length}
        page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}>
        <ul className="divide-y divide-platforma-border">
          {query.data.results.map(item => <li key={item.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto_auto]">
            <div className="min-w-0">
              <strong>{t(item.kind === "receipt" ? "payments.receipt" : "payments.refundKind")}</strong>
              <p className="text-platforma-subtle">{formatDateTime(item.occurred_at, timeZone, true, language)}</p>
            </div>
            <p className="col-span-2 min-w-0 break-words text-platforma-subtle md:col-span-1">{item.note}</p>
            <strong className="col-start-2 row-start-1 break-words text-right tabular-nums md:col-start-3">{item.amount} {item.currency}</strong>
            {canOpenDocument && item.source === "manual" && <div className="col-span-2 md:col-span-1"><PaymentDocumentButton payment={item} /></div>}
          </li>)}
        </ul>
      </CrmDataTable> : <p className="entity-empty">{t("clients.pageNoPayments")}</p>}
    <PaymentsButton client={client} />
  </section>;
}
