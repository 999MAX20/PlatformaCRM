import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { medicalDocumentsApi as api, type HeadDocumentScope } from "../../../api/medicalDocuments";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import type { RoleDraftState } from "../roles/MedicalRoleCommand";
import { DocumentHeadReview } from "./DocumentHeadReview";
import { DocumentSavedRules } from "./DocumentSavedRules";

function positiveId(value: string | null) {
  const id = Number(value);
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(id) ? id : null;
}

export default function HeadDocumentReviewPage() {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const version = positiveId(params.get("version"));
  const patient = positiveId(params.get("patient"));
  const branch = positiveId(params.get("branch"));
  if (isLoading) return <LoadingState scope="page" />;
  if (!business || !user || !version || !patient || !branch) return <ForbiddenState />;
  return <ReviewSource key={`${user.id}:${business.id}:${patient}:${branch}:${version}`} userId={user.id}
    businessId={business.id} patient={patient} branch={branch} version={version} />;
}

function ReviewSource({ userId, businessId, patient, branch, version }: {
  userId: number; businessId: number; patient: number; branch: number; version: number;
}) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const inspectFields = params.get("fields") === "1";
  const [denied, setDenied] = useState(false);
  const onDenied = useCallback(() => setDenied(true), []);
  const scope = useMemo<HeadDocumentScope>(() => ({ business_id: businessId, patient_id: patient, head_branch_id: branch }),
    [businessId, patient, branch]);
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const control = useMemo(() => ({ guard, onDraft: () => undefined, onSaved: () => undefined, onDenied }), [onDenied]);
  const query = useQuery({ queryKey: ["head-document-source", userId, scope, version],
    queryFn: ({ signal }) => api.version(scope, version, signal), enabled: !denied, retry: false, staleTime: 0, gcTime: 0 });
  if (denied || medicalRoleDenied(query.error)) return <ForbiddenState />;
  if (query.isError) return <ErrorState error={query.error} onReadRetry={() => query.refetch()} />;
  if (query.isPending) return <LoadingState scope="page" />;
  const document = query.data;
  if (document.version_id !== version) return <ForbiddenState />;
  return <section className="mx-auto min-w-0 max-w-4xl space-y-4 p-4 sm:p-6" data-testid="head-document-review-page">
    <h1 className="break-words text-xl font-semibold">{document.snapshot.template.title}</h1>
    <p className="text-sm text-platforma-subtle">{t("medical.templates.version", { revision: document.revision })}</p>
    <div className="whitespace-pre-wrap break-words rounded-control border border-platforma-border p-4 text-sm">
      {document.snapshot.document_text ?? document.snapshot.template.text}
    </div>
    <DocumentSavedRules key={String(inspectFields)} rules={document.snapshot.document_rules} scope={scope}
      versionId={version} onDenied={onDenied} inspectFields={inspectFields} />
    <DocumentHeadReview scope={scope} versionId={version} control={control} />
  </section>;
}
