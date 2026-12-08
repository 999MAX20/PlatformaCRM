import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { normalizeAppError } from "../../api/appError";
import { receivableTermsApi } from "../../api/receivableTerms";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function ReceivableTermsDialog({ business, user, fact, day, onClose, onSaved }: {
  business: Id; user: Id; fact: Id; day: string; onClose: () => void; onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const [date, setDate] = useState("");
  const [evidence, setEvidence] = useState("");
  const [saved, setSaved] = useState(false);
  const attempt = useRef<{ payload: string; key: string }>(null);
  const before = cursors.at(-1);
  const history = useQuery({ queryKey: ["receivable-terms", business, user, fact, day, before],
    queryFn: ({ signal }) => receivableTermsApi.history(business, fact, day, before, signal), gcTime: 0, retry: false });
  const data = !history.error && history.data?.state === "ready" ? history.data : undefined;
  const latest = data?.current?.revision ?? 0;
  const save = useMutation({
    mutationFn: () => {
      const payload = JSON.stringify({ latest, date, evidence });
      if (attempt.current?.payload !== payload) attempt.current = { payload, key: crypto.randomUUID() };
      return receivableTermsApi.record(business, fact, latest, date, evidence, attempt.current.key);
    },
    onSuccess: () => {
      setSaved(true);
      setDate("");
      setEvidence("");
      void history.refetch();
      onSaved();
    },
  });
  const refresh = normalizeAppError(save.error).status === 409;
  return <Modal open title={t("receivableTerms.title")} onClose={() => { if (!save.isPending) onClose(); }}>
    <div className="space-y-3">
      {history.isPending && <LoadingState />}
      {history.error && <ErrorState error={history.error} onReadRetry={() => history.refetch()} />}
      {history.data?.state === "setup_required" && <StatusNotice tone="info" title={t("receivableTerms.setup")} />}
      {data && <>
        <p className="text-sm text-platforma-subtle">{t("financeOverview.asOf", { date: formatDate(day, "UTC", language) })}</p>
        {data.current ? <div className="space-y-1">
          <p className="font-semibold">{formatDate(data.current.due_date, "UTC", language)}</p>
          {data.days_overdue !== null && <p className="text-sm">
            {data.days_overdue > 0 ? t("receivableTerms.overdue", { count: data.days_overdue }) : t("receivableTerms.onTime")}
          </p>}
        </div> : <p className="font-semibold">{t("receivableTerms.unknown")}</p>}
        {data.balance_issue && <p className="text-sm text-platforma-subtle">{t("receivableTerms.balanceUnavailable")}</p>}
        {saved && <StatusNotice tone="success" title={t("common.saved")} />}
        {data.items.length > 0 && <div className="space-y-2 rounded-lg border border-platforma-border p-3">
          <h3 className="font-semibold">{t("receivableTerms.history")}</h3>
          <ul className="max-h-48 divide-y divide-platforma-border overflow-auto">{data.items.map(term => <li key={term.revision} className="space-y-1 py-2">
            <p className="text-sm font-medium">{t("receivableTerms.version", { revision: term.revision })} · {formatDate(term.due_date, "UTC", language)}</p>
            <p className="break-words text-sm text-platforma-subtle">{term.evidence}</p>
          </li>)}</ul>
          {(cursors.length > 1 || data.next) && <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
            <Button variant="secondary" disabled={!data.next} onClick={() => setCursors(current => [...current, data.next ?? undefined])}>{t("pagination.next")}</Button>
          </div>}
        </div>}
        {data.can_record && !before && <form className="space-y-3" onSubmit={event => {
          event.preventDefault(); if (date && evidence.trim() && !save.isPending && !history.isFetching && !refresh) save.mutate();
        }}>
          <fieldset disabled={save.isPending} className="min-w-0 space-y-3">
            <Input label={t("receivableTerms.date")} required type="date" min="0002-01-01" max="9998-12-31"
              value={date} onChange={event => { setDate(event.target.value); setSaved(false); }} />
            <Input label={t("receivableTerms.evidence")} required maxLength={300}
              value={evidence} onChange={event => { setEvidence(event.target.value); setSaved(false); }} />
          </fieldset>
          {save.error && <ErrorState error={save.error} />}
          {refresh && <Button variant="secondary" type="button" isLoading={history.isFetching} onClick={() => {
            void history.refetch().then(result => { if (!result.error) save.reset(); });
          }}>{t("common.retry")}</Button>}
          <Button type="submit" isLoading={save.isPending} disabled={!date || !evidence.trim() || history.isFetching || refresh}>
            {t("receivableTerms.save")}
          </Button>
        </form>}
      </>}
    </div>
  </Modal>;
}
