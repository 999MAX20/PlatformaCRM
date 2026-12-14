import type { DocumentReadScope } from "../../../api/medicalDocuments";

type ViewerLinkScope = { patient_id: number; appointment_id?: number; participation_id?: number; head_branch_id?: number; correction_access_id?: number };

export function documentViewerPath(scope: ViewerLinkScope, version: number, options?: {
  document?: number; form058?: boolean; encounter?: number; client?: number; branch?: number;
}) {
  const search = new URLSearchParams({ patient: String(scope.patient_id) });
  if ("appointment_id" in scope && scope.appointment_id) search.set("appointment", String(scope.appointment_id));
  if ("participation_id" in scope && scope.participation_id) search.set("participation", String(scope.participation_id));
  if (scope.head_branch_id) search.set("head", String(scope.head_branch_id));
  if (scope.correction_access_id) search.set("correction", String(scope.correction_access_id));
  if (options?.document) search.set("document", String(options.document));
  if (options?.form058) search.set("form", "058");
  if (options?.encounter) search.set("encounter", String(options.encounter));
  if (options?.client) search.set("client", String(options.client));
  if (options?.branch) search.set("branch", String(options.branch));
  return `/app/documents/view/${version}?${search}`;
}

export function fileViewerPath(scope: ViewerLinkScope, file: number, version: number) {
  return documentViewerPath(scope, version).replace("/documents/view/", `/documents/file/${file}/`);
}

export function readDocumentId(value: string | null | undefined) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export function documentViewerScope(business_id: number, search: URLSearchParams): DocumentReadScope | undefined {
  const patient_id = readDocumentId(search.get("patient"));
  if (!patient_id) return;
  const context = { business_id, patient_id };
  const appointment_id = readDocumentId(search.get("appointment"));
  const participation_id = readDocumentId(search.get("participation"));
  const head_branch_id = readDocumentId(search.get("head"));
  const correction_access_id = readDocumentId(search.get("correction"));
  if ([appointment_id, participation_id, head_branch_id, correction_access_id].filter(Boolean).length !== 1) return;
  if (appointment_id) return { ...context, appointment_id };
  if (participation_id) return { ...context, participation_id };
  if (head_branch_id) return { ...context, head_branch_id };
  if (correction_access_id) return { ...context, correction_access_id };
}

export function documentViewerReturn(value: unknown, fallback: string) {
  return typeof value === "string" && /^\/app\/(?:patients|clients|appointments|calendar|documents|payments|dashboard)(?:[/?#]|$)/.test(value)
    && !/^\/app\/documents\/(?:view|payment|file|form-057)\//.test(value) ? value : fallback;
}
