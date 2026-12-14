import { useEffect } from "react";
import { usePageHeader } from "../../../components/layout/PageHeaderContext";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { SectionForbidden } from "../../../app/routeGuards";
import { useAuth } from "../../auth/AuthProvider";
import { routeMetadata } from "../../../app/routeMetadata";
import { ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useDentalWorkspace } from "../PatientWorkspaceScope";
import { useTemplateAccess } from "../templates/useTemplateAccess";
import { PatientDocumentRegistry } from "./PatientDocumentRegistry";
import { PatientDocumentsTable } from "./PatientDocumentsTable";
import { Form057Preview } from "./Form057Preview";
import { form057Period } from "./form057Period";

export default function DentalDocumentsPage() {
  const { t } = useI18n();
  const { business, isLoading } = useActiveBusiness();
  const dental = useDentalWorkspace();
  const templateAccess = useTemplateAccess();
  const { section } = useParams();
  const [searchParams] = useSearchParams();
  const period = form057Period(searchParams.get("date_from"), searchParams.get("date_to"));
  const basePath = routeMetadata.documents.path;
  const { user } = useAuth();
  const capability = user?.capabilities?.[String(business?.id)];
  const access = capability?.medical_workspace;
  const canViewDocuments = access?.record_registry && (access.form_057 || access.director);
  const clinicReport = section === "form-057";
  const explicitRecord = section === "records" || searchParams.has("record");
  const explicitDocument = section === "registry" || (section === "patients" && !explicitRecord)
    || searchParams.has("document") || (explicitRecord && searchParams.has("version"));
  const recordsOnly = Boolean(access?.record_registry && !canViewDocuments);
  const recordHistory = explicitRecord || recordsOnly;
  const title = clinicReport ? "medical.documents.clinicSection"
    : recordsOnly ? "medical.colleagues.medical_records"
    : recordHistory ? "medical.clinical.title" : "medical.documents.patientSection";
  const { setPageHeader } = usePageHeader();
  useEffect(() => {
    if (!recordsOnly) return;
    setPageHeader({ title: t("medical.colleagues.medical_records") });
    return () => setPageHeader(null);
  }, [recordsOnly, setPageHeader, t]);

  if (isLoading) return <LoadingState scope="page" />;
  if (!dental) return <ForbiddenState />;
  if (capability?.modules.medical_records === false) return <SectionForbidden message={t("actions.errorModuleDisabled")} />;
  if (explicitDocument && !canViewDocuments) return <SectionForbidden />;
  if (!section && !explicitRecord && !access?.record_registry && access?.form_057) {
    return <Navigate replace to={{ pathname: basePath + "/form-057", search: searchParams.toString() }} />;
  }
  if (clinicReport ? !access?.form_057 : !access?.record_registry) return <SectionForbidden />;
  if (section === "registry") return <Navigate replace to={{ pathname: `${basePath}/patients`, search: searchParams.toString() }} />;
  if (section && !["patients", "records", "form-057"].includes(section)) return <SectionForbidden />;

  return <section data-dental-documents aria-labelledby="dental-documents-section" className="min-w-0 space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 id="dental-documents-section" className="text-xl font-semibold">{t(title)}</h1>
      <div className="flex flex-wrap items-center gap-3">
        {(clinicReport || recordHistory) && canViewDocuments &&
          <Link className="entity-text-link platforma-focus-ring min-h-11" to={basePath}>{t("medical.documents.patientSection")}</Link>}
        {!clinicReport && !recordHistory &&
          <Link className="entity-text-link platforma-focus-ring min-h-11" to={`${basePath}/records`}>{t("medical.clinical.title")}</Link>}
        {!clinicReport && access?.form_057 &&
          <Link className="entity-text-link platforma-focus-ring min-h-11" to={`${basePath}/form-057`}>{t("medical.documents.clinicSection")}</Link>}
        {!clinicReport && templateAccess.allowed &&
          <Link className="entity-text-link platforma-focus-ring min-h-11" to="/app/settings#medical-templates">{t("settings.section.medical-templates")}</Link>}
      </div>
    </header>
    {!clinicReport && business && (recordHistory ?
      <PatientDocumentRegistry key={business.id} businessId={business.id} /> :
      <PatientDocumentsTable key={`${user?.id}:${business.id}`} businessId={business.id} timezone={business.timezone} />)}
    {clinicReport && business && <Form057Preview
      key={`${user?.id}:${business.id}:${period?.date_from ?? ""}:${period?.date_to ?? ""}`}
      businessId={business.id} today={todayInTimeZone(business.timezone)} timezone={business.timezone} initialPeriod={period} />}
  </section>;
}
