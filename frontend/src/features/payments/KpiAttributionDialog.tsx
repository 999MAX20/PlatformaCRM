import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { kpiAttributionApi } from "../../api/kpiAttribution";
import type { KpiBasis, KpiShare } from "../../api/kpiPreview";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function KpiAttributionDialog({ business, basis, event, shares, verified, staff, onClose }: {
  business: Id; basis: KpiBasis; event: Id; shares: KpiShare[]; verified: boolean;
  staff: { id: Id; name: string }[]; onClose: () => void;
}) {
  const { t } = useI18n();
  const [evidence, setEvidence] = useState("");
  const [saved, setSaved] = useState(false);
  const [cursors, setCursors] = useState([0]);
  const request = useRef<{ payload: string; key: string } | null>(null);
  const before = cursors.at(-1) || undefined;
  const query = useQuery({ queryKey: ["kpi-attribution", business, basis, event, before],
    queryFn: ({ signal }) => kpiAttributionApi.history(business, basis, event, before, signal), retry: false, gcTime: 0 });
  const selected = shares.filter(share => share.member && share.percent).map(share => ({
    member: Number(share.member), percent: share.percent,
  }));
  const save = useMutation({ mutationFn: () => {
    const latest = query.data?.items[0]?.revision ?? 0;
    const payload = JSON.stringify({ latest, selected, verified, evidence });
    if (request.current?.payload !== payload) request.current = { payload, key: crypto.randomUUID() };
    return kpiAttributionApi.record(business, basis, event, latest, selected, verified, evidence, request.current.key);
  }, onSuccess: () => { setSaved(true); void query.refetch(); } });
  const requiresRefresh = normalizeAppError(save.error).status === 409;
  const memberName = (id: Id) => staff.find(person => person.id === id)?.name || `#${id}`;
  const close = () => { if (!save.isPending) onClose(); };

  return <Modal open title={t("kpiAttribution.title")} onClose={close}>
    {query.isPending && <LoadingState />}
    {query.error && <ErrorState error={query.error} onReadRetry={() => query.refetch()} />}
    {query.data && <div className="space-y-3">
      {saved && <StatusNotice tone="success" title={t("common.saved")} />}
      {!query.data.eligible && <StatusNotice tone="warning" title={t("kpiAttribution.ineligible")} />}
      {query.data.items.length > 0 && <div className="space-y-2 rounded-lg border border-platforma-border p-3">
        <h3 className="font-semibold">{t("kpiAttribution.history")}</h3>
        <ul className="max-h-64 divide-y divide-platforma-border overflow-auto">
          {query.data.items.map(row => <li className="space-y-1 py-2 text-sm" key={row.revision}>
            <p className="font-medium">{t("kpiAttribution.revision", { revision: row.revision })} · {t(`kpiAttribution.${row.state}`)}</p>
            <p className="break-words text-platforma-subtle">{row.evidence}</p>
            {row.shares.map(share => <p key={share.member}>{memberName(share.member)} · {share.percent}%</p>)}
          </li>)}
        </ul>
        {(cursors.length > 1 || query.data.next) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length < 2} onClick={() => setCursors(current => current.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={!query.data.next} onClick={() => {
            if (query.data.next) setCursors(current => [...current, query.data.next!]);
          }}>{t("pagination.next")}</Button>
        </div>}
      </div>}
      {query.data.eligible && !before && !saved && <form className="space-y-3" onSubmit={submit => {
        submit.preventDefault(); if (!save.isPending && evidence.trim() && !requiresRefresh) save.mutate();
      }}>
        <p className="font-medium">{t(verified ? "kpiAttribution.confirmed" : "kpiAttribution.review_required")}</p>
        {selected.map(share => <p className="text-sm" key={share.member}>{memberName(share.member)} · {share.percent}%</p>)}
        <Input label={t("kpiAttribution.evidence")} required maxLength={300} value={evidence} onChange={change => setEvidence(change.target.value)} />
        {save.error && <ErrorState error={save.error} />}
        {requiresRefresh && <Button type="button" variant="secondary" onClick={() => {
          void query.refetch().then(result => { if (!result.error) save.reset(); });
        }}>{t("common.retry")}</Button>}
        <Button type="submit" isLoading={save.isPending} disabled={!evidence.trim() || requiresRefresh}>
          {t(verified ? "kpiAttribution.saveConfirmed" : "kpiAttribution.sendReview")}
        </Button>
      </form>}
    </div>}
  </Modal>;
}
