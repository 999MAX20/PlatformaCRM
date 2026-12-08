import { Navigate, NavLink, useParams, useSearchParams } from "react-router";
import { SectionForbidden } from "../../../app/routeGuards";
import { useAuth } from "../../auth/AuthProvider";
import { routeMetadata } from "../../../app/routeMetadata";
import { ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { cn } from "../../../lib/cn";
import { todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { useDentalWorkspace } from "../PatientWorkspaceScope";
import { PatientDocumentRegistry } from "./PatientDocumentRegistry";
import { DocumentRegistryLookup } from "./DocumentRegistryLookup";
import { Form057Preview } from "./Form057Preview";
import { form057Period } from "./form057Period";

const sections = [
  { id: "patients", title: "medical.documents.patientSection" },
  { id: "registry", title: "medical.registry.documentLookup" },
  { id: "form-057", title: "medical.documents.clinicSection" },
] as const;

export default function DentalDocumentsPage() {
  const { t } = useI18n();
  const { business, isLoading } = useActiveBusiness();
  const dental = useDentalWorkspace();
  const { section } = useParams();
  const [searchParams] = useSearchParams();
  const period = form057Period(searchParams.get("date_from"), searchParams.get("date_to"));
  const basePath = routeMetadata.documents.path;
  const { user } = useAuth();
  const capability = user?.capabilities?.[String(business?.id)];
  const access = capability?.medical_workspace;
  const visible = sections.filter(item => {
    if (item.id === "patients") return access?.record_registry;
    if (item.id === "registry") return access?.record_registry && (access.form_057 || access.owner_read_only);
    return access?.form_057;
  });
  const active = visible.find(item => item.id === section);

  if (isLoading) return <LoadingState scope="page" />;
  if (!dental) return <ForbiddenState />;
  if (capability?.modules.medical_records === false) return <SectionForbidden message={t("actions.errorModuleDisabled")} />;
  if (!visible.length || (section && !active)) return <SectionForbidden />;
  if (!active) return <Navigate replace to={`${basePath}/${visible[0].id}`} />;

  return (
    <div data-dental-documents className="grid items-start gap-4 lg:grid-cols-[216px_minmax(0,1fr)]">
      <nav aria-label={t("medical.documents.title")} className="min-w-0 space-y-1 py-1 lg:sticky lg:top-[calc(var(--app-header-height)+0.5rem)]">
        {visible.map(item => (
          <NavLink key={item.id} end to={`${basePath}/${item.id}`}
            className={({ isActive }) => cn(
              "platforma-focus-ring flex min-h-11 items-center rounded-control px-3 py-2 text-sm font-semibold transition-colors",
              isActive ? "bg-brand-50 text-brand-700" : "text-platforma-subtle hover:bg-surface-hover hover:text-platforma-text",
            )}>
            {t(item.title)}
          </NavLink>
        ))}
      </nav>
      <section aria-labelledby="dental-documents-section" className="min-w-0 rounded-card border border-platforma-border bg-surface-card p-5">
        <h1 id="dental-documents-section" className="text-xl font-semibold">{t(active.title)}</h1>
        {active.id === "patients" && business && <PatientDocumentRegistry key={business.id} businessId={business.id} />}
        {active.id === "registry" && business && <DocumentRegistryLookup key={`${user?.id}:${business.id}`} businessId={business.id} />}
        {active.id === "form-057" && business && <Form057Preview
          key={`${user?.id}:${business.id}:${period?.date_from ?? ""}:${period?.date_to ?? ""}`}
          businessId={business.id} today={todayInTimeZone(business.timezone)} timezone={business.timezone} initialPeriod={period} />}
      </section>
    </div>
  );
}
