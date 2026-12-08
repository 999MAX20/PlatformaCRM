import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { medicalDocumentsApi, type DocumentRegistryKind, type DocumentRegistryMatch } from "../../../api/medicalDocuments";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { DocumentPdf } from "./DocumentPdf";
import { DocumentSavedRules } from "./DocumentSavedRules";

const kindLabels = { form_058: "058/у", other: "medical.registry.otherDocuments" } as const;
const stateLabels: Record<string, string> = { draft: "medical.clinical.state.draft",
  ready_for_review: "medical.documents.readyForReview", reviewed: "medical.documents.reviewed",
  finalized: "medical.signing.finalized" };

export function DocumentRegistryLookup({ businessId }: { businessId: number }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const [input, setInput] = useState("");
  const [id, setId] = useState<number | null>(null);
  const [kind, setKind] = useState<DocumentRegistryKind | "">("");
  const [opened, setOpened] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [denied, setDenied] = useState(false);
  const lookup = useQuery({
    queryKey: ["medical-document-registry", user?.id, businessId, id, kind],
    enabled: id !== null && !denied, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalDocumentsApi.registryMatch({ business_id: businessId, document_id: id!, kind: kind || undefined }, signal),
  });
  const refetch = lookup.refetch;
  const onDenied = useCallback(() => setDenied(true), []);
  const onUnavailable = useCallback(() => { setOpened(null); void refetch(); }, [refetch]);
  const result = lookup.data;
  function filter(value: DocumentRegistryKind | "") {
    setKind(value);
    setOpened(null);
  }
  function submit() {
    const value = input.trim();
    const number = Number(value);
    setOpened(null);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(number)) {
      setInvalid(true);
      setId(null);
      return;
    }
    setInvalid(false);
    if (id === number) void lookup.refetch();
    else setId(number);
  }
  if (denied || medicalRoleDenied(lookup.error)) return <ForbiddenState />;
  return <div className="mt-4 space-y-4" data-testid="medical-document-registry">
    <form className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
      onSubmit={event => { event.preventDefault(); submit(); }}>
      <Input label={t("medical.registry.documentId")} value={input} inputMode="numeric" maxLength={16} autoComplete="off"
        error={invalid ? t("medical.registry.documentIdError") : undefined}
        onChange={event => { setInput(event.target.value); setInvalid(false); }} />
      <Select label={t("medical.registry.documentType")} value={kind}
        options={[{ value: "", label: t("medical.registry.allDocumentTypes") }, { value: "form_058", label: kindLabels.form_058 },
          { value: "other", label: t(kindLabels.other) }]}
        onChange={event => filter(event.target.value as DocumentRegistryKind | "")} />
      <Button type="submit">{t("common.search")}</Button>
    </form>
    {kind && <Button type="button" variant="ghost" onClick={() => filter("")}>
      {t("medical.registry.clearType", { type: kind === "form_058" ? kindLabels.form_058 : t(kindLabels.other) })}
    </Button>}
    {id !== null && (lookup.isFetching ? <LoadingState /> : lookup.error ?
      <ErrorState error={lookup.error} onReadRetry={() => lookup.refetch()} /> : result ?
      <article className="min-w-0 space-y-3 rounded-card border border-platforma-border p-4">
        <h2 className="break-words font-semibold">{result.title}</h2>
        <p className="break-words text-sm text-platforma-subtle">
          {t("medical.registry.documentIdValue", { id: result.document_id })} · {t("medical.templates.version", { revision: result.revision })} · {t(stateLabels[result.state] ?? "medical.documents.recorded")}
        </p>
        <p className="break-words text-sm text-platforma-subtle">
          {result.author || t("medical.clinical.authorUnknown")} · {formatDateTime(result.created_at, undefined, true, localeByLanguage[language])}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="secondary" aria-expanded={opened === result.version_id}
            onClick={() => setOpened(opened === result.version_id ? null : result.version_id)}>
            {t(opened === result.version_id ? "common.close" : "medical.registry.openVersion")}
          </Button>
          <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${result.appointment_id}?tab=documents`}>
            {t("medical.registry.appointment")}
          </Link>
        </div>
        {opened === result.version_id && <ExactVersion key={opened} businessId={businessId} result={result}
          onDenied={onDenied} onUnavailable={onUnavailable} />}
      </article> : <p role="status" className="entity-empty">{t(kind ? "medical.registry.filteredDocumentEmpty" : "medical.registry.documentEmpty")}</p>)}
  </div>;
}

function ExactVersion({ businessId, result, onDenied, onUnavailable }: {
  businessId: number; result: DocumentRegistryMatch; onDenied: () => void; onUnavailable: () => void;
}) {
  const { user } = useAuth();
  const { t } = useI18n();
  const query = useQuery({
    queryKey: ["medical-document-registry-version", user?.id, businessId, result.document_id, result.version_id],
    queryFn: ({ signal }) => medicalDocumentsApi.registryMatch({ business_id: businessId, document_id: result.document_id,
      version_id: result.version_id }, signal), retry: false, gcTime: 0,
  });
  useEffect(() => {
    if (medicalRoleDenied(query.error)) onDenied();
    else if (query.isSuccess && query.data === null) onUnavailable();
  }, [query.error, query.isSuccess, query.data, onDenied, onUnavailable]);
  if (medicalRoleDenied(query.error)) return <ForbiddenState />;
  if (query.isError) return <ErrorState error={query.error} onReadRetry={() => query.refetch()} />;
  if (query.isFetching) return <LoadingState />;
  if (!query.data) return <p role="status" className="text-sm text-platforma-subtle">{t("medical.registry.documentEmpty")}</p>;
  if (query.data.kind === "form_058") return <DocumentPdf scope={query.data.scope} versionId={query.data.version_id}
    title="058/у" compact pdfLanguage="ru" allowPrintWithoutExport onDenied={onDenied} />;
  return <>
    <div data-testid="registry-exact-document" className="whitespace-pre-wrap break-words rounded-control border border-platforma-border p-4 text-sm">
      {query.data.text}
    </div>
    <DocumentSavedRules rules={query.data.rules} scope={query.data.scope} versionId={query.data.version_id} onDenied={onDenied} />
  </>;
}
