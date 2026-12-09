import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { stockApi } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons, useStockKey } from "./StockForms";

export function StockReceiptMatchPicker({ business, branch, busy, error, onCancel, onChoose }: {
  business: Id; branch: Id; busy: boolean; error: unknown; onCancel: () => void; onChoose: (id: Id, key: string) => void;
}) {
  const { t } = useI18n();
  const [term, setTerm] = useState("");
  const [pages, setPages] = useState([0]);
  const [selected, setSelected] = useState<Id>();
  const search = useDebouncedValue(term.trim(), 250);
  const key = useStockKey();
  const query = useQuery({
    queryKey: ["stock", "receipt-match-catalog", business, branch, search, pages.at(-1)],
    queryFn: ({ signal }) => stockApi.receiptMatchCatalog(business, branch, search, pages.at(-1) ?? 0, signal),
    gcTime: 0, retry: false,
  });
  const options = query.isSuccess && term.trim() === search ? query.data.items.filter(item => !!item.sku.trim()) : [];
  const current = options.find(item => item.id === selected);
  const conflict = normalizeAppError(error).status === 409;
  return <div className="min-w-0 space-y-3 rounded-card bg-surface-muted p-3">
    <Input autoFocus label={t("stockReceiptPreview.searchCatalog")} maxLength={128} value={term} disabled={busy}
      onChange={event => { setTerm(event.target.value); setSelected(undefined); setPages([0]); }} />
    {query.isPending && <LoadingState />}
    {query.isError && <ErrorState error={query.error} onReadRetry={() => query.refetch()} />}
    {query.isSuccess && <>
      {options.length ? <Select label={t("stockReceiptPreview.catalogMaterial")} value={selected ?? ""} disabled={busy}
        options={[{ value: "", label: t("stockReceiptPreview.chooseMaterial") }, ...options.map(item => ({
          value: item.id, label: `${item.sku} · ${item.name} · ${t(`stock.unit.${item.unit}`)}`,
        }))]} onChange={event => setSelected(Number(event.target.value) || undefined)} /> :
        term.trim() === search && <p className="text-sm text-platforma-subtle">{t("stockReceiptPreview.noCatalogMatches")}</p>}
      <CursorButtons cursors={pages} next={query.data.next}
        previousPage={() => { if (!busy) { setSelected(undefined); setPages(pages.slice(0, -1)); } }}
        nextPage={value => { if (!busy) { setSelected(undefined); setPages([...pages, value]); } }} />
    </>}
    {conflict ? <StatusNotice tone="warning" title={t("stockReceiptPreview.matchChanged")} /> :
      Boolean(error) && <ErrorState error={error} />}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={busy} onClick={onCancel}>{t("common.cancel")}</Button>
      <Button type="button" isLoading={busy} disabled={!current || busy || conflict}
        onClick={() => { if (current) onChoose(current.id, key(current.id)); }}>
        {t("stockReceiptPreview.saveMatch")}
      </Button>
    </div>
  </div>;
}
