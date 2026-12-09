import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { payrollContractsApi, type PayrollContractTerms } from "../../api/payrollContracts";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDate, formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";

const initial: PayrollContractTerms = { kind: "contract", number: "", signed_on: "", ends_on: "" };

export function PayrollContractsDialog({ business, user, member, close }: { business: Business; user: Id; member: Id; close: () => void }) {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined]);
  const [terms, setTerms] = useState<PayrollContractTerms>(initial);
  const [file, setFile] = useState<File>();
  const [uploadedRevision, setUploadedRevision] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ file: File; payload: string; key: string } | null>(null);
  const prefix = ["payroll-contracts", business.id, user, member];
  const contracts = useQuery({ queryKey: [...prefix, cursors.at(-1)],
    queryFn: ({ signal }) => payrollContractsApi.list(business.id, member, cursors.at(-1), signal), retry: false, gcTime: 0 });
  const upload = useMutation({
    mutationFn: (selected: File) => {
      const payload = JSON.stringify(terms);
      if (attempt.current?.file !== selected || attempt.current.payload !== payload) {
        attempt.current = { file: selected, payload, key: crypto.randomUUID() };
      }
      return payrollContractsApi.upload(business.id, member, selected, terms, attempt.current.key);
    },
    onSuccess: async draft => {
      setUploadedRevision(draft.revision);
      setFile(undefined);
      setTerms(initial);
      setCursors([undefined]);
      attempt.current = null;
      if (input.current) input.current.value = "";
      await client.invalidateQueries({ queryKey: prefix });
    },
  });
  const download = useMutation({ mutationFn: (draft: Parameters<typeof payrollContractsApi.download>[2]) =>
    payrollContractsApi.download(business.id, member, draft) });
  const review = useMutation({ mutationFn: (contract: Id) => payrollContractsApi.review(business.id, member, contract) });
  const date = (value: string) => formatDate(value, "UTC", language);
  const data = contracts.isSuccess ? contracts.data : undefined;
  const saving = upload.isPending;
  const canSubmit = file && (!terms.signed_on || !terms.ends_on || terms.signed_on <= terms.ends_on);
  return <Modal open title={t("payrollContracts.title")} size="lg" onClose={() => { if (!saving) close(); }}>
    <div className="space-y-4">
      {contracts.isPending && <LoadingState />}
      {contracts.error && <ErrorState inFlow error={contracts.error} onReadRetry={() => contracts.refetch()} />}
      {data?.state === "setup_required" && <StatusNotice tone="info" title={t("payrollContracts.setup")} />}
      {data?.can_upload && <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (canSubmit && file && !saving) upload.mutate(file);
      }}>
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">{t("payrollContracts.add")}</legend>
          <Select label={t("payrollContracts.kind")} value={terms.kind} options={[
            { value: "contract", label: t("payrollContracts.contract") }, { value: "addendum", label: t("payrollContracts.addendum") },
          ]} onChange={event => setTerms({ ...terms, kind: event.target.value === "addendum" ? "addendum" : "contract" })} />
          <Input label={t("payrollContracts.number")} maxLength={120} value={terms.number}
            onChange={event => setTerms({ ...terms, number: event.target.value })} />
          <Input label={t("payrollContracts.signedOn")} type="date" value={terms.signed_on} max={terms.ends_on || undefined}
            onChange={event => setTerms({ ...terms, signed_on: event.target.value })} />
          <Input label={t("payrollContracts.endsOn")} type="date" value={terms.ends_on} min={terms.signed_on || undefined}
            onChange={event => setTerms({ ...terms, ends_on: event.target.value })} />
          <Input className="sm:col-span-2" ref={input} label={t("payrollContracts.file")} type="file"
            accept=".pdf,.docx,.jpg,.jpeg,.png" required onChange={event => setFile(event.target.files?.[0])} />
        </fieldset>
        <Button type="submit" disabled={!canSubmit} isLoading={saving}>{t("payrollContracts.upload")}</Button>
      </form>}
      {uploadedRevision !== undefined && <StatusNotice tone="success" title={t("payrollContracts.saved", { number: uploadedRevision })} />}
      {upload.error && <ErrorState inFlow error={upload.error} />}
      {download.error && <ErrorState inFlow error={download.error} />}
      {data?.state === "ready" && <section className="space-y-2">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t("payrollContracts.history")}</h3>
          <Button variant="ghost" isLoading={contracts.isFetching} onClick={() => contracts.refetch()}>{t("payrollContracts.refresh")}</Button>
        </header>
        {data.items.length === 0 ? <EmptyState title={t("payrollContracts.empty")} /> : <ul className="divide-y divide-platforma-border">
          {data.items.map(draft => <li key={draft.id} className="space-y-1 py-3">
            <h4 className="break-words font-semibold">{draft.filename}</h4>
            <p className="text-sm text-platforma-subtle">{t("payrollContracts.version", { number: draft.revision })} · {t(`payrollContracts.${draft.kind}`)}
              {draft.number && ` · ${draft.number}`}</p>
            {(draft.signed_on || draft.ends_on) && <p className="text-sm text-platforma-subtle">
              {draft.signed_on ? date(draft.signed_on) : "—"} – {draft.ends_on ? date(draft.ends_on) : "—"}
            </p>}
            <p className="text-sm text-platforma-subtle">{formatDateTime(draft.created_at, business.timezone, true, language)}</p>
            <p className="text-sm">{t(`payrollContracts.scan.${draft.scan_status}`)}</p>
            {draft.can_download && <>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" isLoading={review.isPending && review.variables === draft.id}
                  disabled={review.isPending} onClick={() => review.mutate(draft.id)}>{t("payrollContracts.review.action")}</Button>
                <Button variant="secondary" isLoading={download.isPending && download.variables?.id === draft.id}
                  disabled={download.isPending} onClick={() => download.mutate(draft)}>{t("payrollContracts.download")}</Button>
              </div>
              {review.variables === draft.id && review.error && <ErrorState inFlow error={review.error} />}
              {review.data?.contract === draft.id && <StatusNotice tone="warning" title={t("payrollContracts.review.required")}
                description={<>
                  <p>{t(`payrollContracts.review.${review.data.reason}`)}</p>
                  {review.data.signals.length > 0 && <ul className="mt-2 space-y-1">
                    {review.data.signals.map(signal => <li key={signal.basis}>
                      {t(`payrollFixedTerms.${signal.basis}`)} · {t("payrollContracts.review.paragraph", { number: signal.paragraph })}
                    </li>)}
                  </ul>}
                </>} />}
            </>}
          </li>)}
        </ul>}
        {(cursors.length > 1 || data.next !== null) && <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={cursors.length < 2}
            onClick={() => setCursors(cursors.slice(0, -1))}>{t("pagination.previous")}</Button>
          <Button variant="secondary" disabled={data.next === null} onClick={() => {
            if (data.next !== null) setCursors([...cursors, data.next]);
          }}>{t("pagination.next")}</Button>
        </div>}
      </section>}
    </div>
  </Modal>;
}
