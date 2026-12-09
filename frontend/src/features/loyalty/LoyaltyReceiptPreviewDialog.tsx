import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { loyaltyProgramsApi } from "../../api/loyaltyPrograms";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { LoyaltyExpiryPreview } from "./LoyaltyExpiryPreview";

export function LoyaltyReceiptPreviewDialog({ business, program, user, account, client, close }: {
  business: Id; program: Id; user: Id; account: Id; client: Id; close: () => void;
}) {
  const { t, language } = useI18n();
  const { money, decimal } = exactFinanceAmounts(language);
  const [cursors, setCursors] = useState<(Id | undefined)[]>([undefined]);
  const [fact, setFact] = useState<Id>();
  const query = useQuery({ queryKey: ["loyalty-receipt-options", user, business, program, account, cursors.at(-1)],
    queryFn: ({ signal }) => loyaltyProgramsApi.receiptOptions(business, program, account, cursors.at(-1), signal), retry: false, gcTime: 0 });
  const preview = useQuery({ queryKey: ["loyalty-receipt-preview", user, business, program, account, fact],
    queryFn: ({ signal }) => loyaltyProgramsApi.receiptPreview(business, program, account, fact!, signal),
    enabled: fact !== undefined && query.isSuccess, retry: false, gcTime: 0 });
  const date = (value: string) => formatDate(value, "UTC", language);
  const options = query.data;
  const result = query.isSuccess && !preview.error ? preview.data : undefined;
  const page = (next: (Id | undefined)[]) => { setCursors(next); setFact(undefined); };
  return <Modal open title={t("loyaltyReceipt.title")} onClose={close}>
    <div className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("loyaltyReceipt.scope")}</p>
      {query.isPending && <LoadingState />}
      {query.error && <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />}
      {options && query.isSuccess && <>
        <p className="text-sm">{t("loyaltyAccounts.preparedNumber", { id: account })} · {t("loyaltyPrograms.version", { revision: options.revision })}</p>
        {options.items.length === 0 ? <EmptyState title={t("loyaltyReceipt.empty")} /> :
          <Select label={t("loyaltyReceipt.source")} value={fact ?? ""}
            options={[{ value: "", label: t("loyaltyReceipt.choose") }, ...options.items.map(item => ({
              value: item.fact, label: t("loyaltyReceipt.option", { id: item.payment, date: date(item.source_date), amount: money(item.amount) }),
            }))]} onChange={event => setFact(event.target.value ? Number(event.target.value) : undefined)} />}
        {(cursors.length > 1 || options.next !== null) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length < 2} onClick={() => page(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={options.next === null} onClick={() => {
            if (options.next !== null) page([...cursors, options.next]);
          }}>{t("pagination.next")}</Button>
        </div>}
      </>}
      {fact !== undefined && preview.isPending && <LoadingState />}
      {preview.error && <ErrorState inFlow error={preview.error} onReadRetry={() => preview.refetch()} />}
      {result && <div className="space-y-2" aria-live="polite">
        <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/payments?client=${client}&payment=${result.receipt.payment}`}>
          {t("loyaltyReceipt.open", { id: result.receipt.payment })}
        </Link>
        <p className="text-sm text-platforma-subtle">{t("loyaltyReceipt.posting", { date: date(result.receipt.posting_date) })}</p>
        {result.state === "estimate" && <>
          <StatusNotice tone="info" title={t("loyaltyPrograms.points", { value: result.points === null ? "—" : decimal(result.points) })}
            description={t(`loyaltyPrograms.budget.${result.budget}`)} />
          <LoyaltyExpiryPreview expiry={result.expiry} />
        </>}
        {result.state === "outside_period" && <StatusNotice tone="info" title={t("loyaltyPrograms.outsidePeriod")} />}
        {result.state === "review_required" && <StatusNotice tone="warning" title={t(`loyaltyReceipt.review.${result.reason}`)} />}
      </div>}
    </div>
  </Modal>;
}
