import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { SectionForbidden } from "../../app/routeGuards";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { managementApi, type ManagementKind, type ManagementResource, type ManagementService } from "../../api/management";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { BusinessSchedulePage } from "../business/BusinessSchedulePage";
import { ManagementLayout, managementSections, type ManagementSection } from "./ManagementLayout";
import { ServiceEditor } from "./ServiceEditor";
import { ServicePriceScenario } from "./ServicePriceScenario";
import { StockServiceKitDialog, kitBranches } from "./StockServiceKitDialog";
import { RoomPassport } from "./RoomPassport";
import { ResourceEditor } from "./ResourceEditor";
import { BranchEditor } from "./BranchEditor";
import { BranchDetail } from "./BranchDetail";
import { EntityActions } from "./EntityActions";
import { AbsenceDialog } from "./AbsenceDialog";
import { StockPage } from "./StockPage";

export function ManagementPage({ section = "services" }: { section?: ManagementSection }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  useEffect(() => { setPageHeader({ title: t("nav.business") }); return () => setPageHeader(null); }, [setPageHeader, t]);
  return <ManagementLayout section={section}>{section === "stock"
    ? <StockPage />
    : section === "working-hours" || section === "shifts"
    ? <BusinessSchedulePage key={section} embedded shifts={section === "shifts"} />
    : <ManagementCatalogPage key={section} section={section} />}</ManagementLayout>;
}

function ManagementCatalogPage({ section }: { section: Exclude<ManagementSection, "working-hours" | "shifts" | "stock"> }) {
  const { t, language } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const canOpenSchedule = business?.business_type !== "dentistry" || hasPermission(user, business?.id, "clinic_schedule", "update");
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [state, setState] = useState("current");
  const [related, setRelated] = useState("");
  const [editor, setEditor] = useState<{ kind: ManagementKind; id?: Id } | null>(null);
  const [priceScenario, setPriceScenario] = useState<Id | null>(null);
  const [stockKit, setStockKit] = useState<Id | null>(null);
  const [passportId, setPassportId] = useState<Id | null>(null);
  const [absence, setAbsence] = useState<ManagementResource | null>(null);
  const catalogSection = section === "services" ? "services" : undefined;
  const query = useQuery({ queryKey: ["management", business?.id, catalogSection], queryFn: () => managementApi.catalog(business!.id, catalogSection), enabled: !!business });
  const data = query.data;
  const requestedBranch = params.get("branch");
  const deniedBranch = business?.business_type === "dentistry" && requestedBranch !== null
    && !data?.branches.some(branch => String(branch.id) === requestedBranch && !branch.archived_at);
  const requestedEntity = section === "branches" ? (params.get("edit") === "1" ? requestedBranch : null)
    : params.get(section === "services" ? "service" : "resource");
  const requestedAbsence = params.get("absence");
  const openedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedEntity) { openedRequest.current = null; return; }
    if (!data || deniedBranch) return;
    const request = `${section}:${requestedEntity}:${requestedAbsence || ""}`;
    if (openedRequest.current === request) return;
    const items = section === "services" ? data.services : section === "branches" ? data.branches : data.resources;
    const item = items.find(row => String(row.id) === requestedEntity);
    if (item?.can_manage) {
      openedRequest.current = request;
      if (requestedAbsence === "1" && section === "staff") setAbsence(item as ManagementResource);
      else setEditor({ kind: section === "resources" ? "rooms" : section, id: item.id });
    }
  }, [data, requestedEntity, requestedAbsence, section, deniedBranch]);
  const closeEditor = () => { setEditor(null); setAbsence(null); setParams(previous => { const next = new URLSearchParams(previous); next.delete("service"); next.delete("resource"); next.delete("absence"); next.delete("edit"); return next; }, { replace: true }); };
  const sectionFailure = useSectionQueryFailure(query);
  if (sectionFailure) return sectionFailure;
  if (query.isPending) return <LoadingState initial />;
  if (query.error || !data || !business) return <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} />;
  if (deniedBranch) return <SectionForbidden />;
  const currentBranches = data.branches.filter(row => !row.archived_at);
  const branchId = data.branches.find(row => String(row.id) === params.get("branch"))?.id || (currentBranches.length === 1 ? currentBranches[0].id : undefined);
  const filterBranchId = data.branches.find(row => String(row.id) === params.get("branch"))?.id;
  const kind: ManagementKind = section === "resources" ? "rooms" : section;
  const open = (kind: ManagementKind, id?: Id) => setEditor({ kind, id });
  const hasFilters = Boolean(search || related || filterBranchId || state !== "current");
  const emptyCatalogTitle = { services: "services.emptyTitle", staff: "management.noSpecialists", rooms: "management.emptyRooms", branches: "management.noBranches" }[kind];
  function resetFilters() {
    setSearch("");
    setRelated("");
    setState("current");
    setParams({});
  }
  const staff = data.resources.filter(row => row.resource_type === "staff" && !row.retired_at);
  const matchesState = (row: { is_active: boolean; archived_at?: string | null; is_archived?: boolean }) => state === "archived" ? !!(row.archived_at || row.is_archived) : !(row.archived_at || row.is_archived) && (state === "current" || row.is_active === (state === "active"));
  const rows = section === "services" ? data.services.filter(row => matchesState(row) && row.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())
    && (!filterBranchId || data.offers.some(offer => offer.branch === filterBranchId && offer.service === row.id && offer.is_active))
    && (!related || data.assignments.some(link => link.resource === Number(related) && link.service_ids.includes(row.id) && link.is_active && (!filterBranchId || link.branch === filterBranchId))))
    : data.resources.filter(row => !row.retired_at && (section === "staff" ? row.resource_type === "staff" : row.resource_type !== "staff") && matchesState(row)
      && `${row.name} ${row.profession}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())
      && (!filterBranchId || (section === "staff" ? data.assignments.some(link => link.resource === row.id && link.branch === filterBranchId && link.is_active) : row.branch === filterBranchId))
      && (section === "staff" || !related || data.room_options.some(link => link.resource_id === row.id && link.service_id === Number(related))));
  const title = managementSections.find(item => item.id === section)!.key;
  const createKey = { services: "management.addService", staff: "management.addSpecialist", rooms: "management.addRoom", branches: "management.addBranch" }[kind];
  const canCreate = kind === "services" ? data.can_create_service : kind === "branches" ? (data.can_create_branch ?? data.can_create_service) : data.can_create_resource;
  const branchName = (id: Id) => data.branches.find(row => row.id === id)?.name || "";
  const scheduleHref = (row: ManagementResource) => {
    const assignments = data.assignments.filter(link => link.resource === row.id && link.is_active && data.branches.some(branch => branch.id === link.branch && !branch.archived_at));
    const targetBranch = row.resource_type === "staff"
      ? (assignments.find(link => link.branch === branchId) || assignments[0])?.branch || branchId
      : row.branch || branchId;
    const target = new URLSearchParams({ view: row.resource_type === "staff" ? "staff" : "physical", resource: String(row.id) });
    if (targetBranch) target.set("branch", String(targetBranch));
    return `/app/business/working-hours?${target}`;
  };
  const names = (ids: Id[], pool: { id: Id; name: string }[]) => pool.filter(row => ids.includes(row.id)).map(row => row.name).join(", ") || t("management.notAssigned");
  const cell = (label: string, children: ReactNode, className = "") => <td data-label={t(label)} className={className}>
    {typeof children === "string" ? <span className="management-cell-text" title={children}>{children}</span> : children}
  </td>;
  const scenarioService = data.services.find(row => row.id === priceScenario && row.can_manage && row.is_active && !row.is_archived);
  const kitService = data.services.find(row => row.id === stockKit && row.can_manage && row.is_active && !row.is_archived);
  const passportRoom = data.resources.find(row => row.id === passportId && row.resource_type === "room" && !row.retired_at && !row.archived_at);
  const passportBranch = passportRoom && currentBranches.find(branch => branch.id === passportRoom.branch);
  const actions = (row: ManagementService | ManagementResource) => <EntityActions business={business.id} kind={kind} id={row.id} name={row.name} active={row.is_active} archived={"is_archived" in row ? row.is_archived : !!row.archived_at}
    canManage={row.can_manage} canDelete={data.can_delete} edit={() => open(kind, row.id)} branch={branchId}
    priceScenario={"is_archived" in row && row.can_manage && row.is_active && !row.is_archived
      && data.offers.some(offer => offer.service === row.id && offer.is_active
        && currentBranches.some(location => location.id === offer.branch && location.is_active))
      ? () => setPriceScenario(row.id) : undefined}
    materialKit={"is_archived" in row && row.can_manage && row.is_active && !row.is_archived
      && business.business_type === "dentistry" && kitBranches(data, row.id).length > 0
      ? () => setStockKit(row.id) : undefined}
    roomPassport={kind === "rooms" && business.business_type === "dentistry" && "resource_type" in row
      && row.resource_type === "room" && !row.archived_at && currentBranches.some(branch => branch.id === row.branch)
      ? () => setPassportId(row.id) : undefined}
    absence={kind !== "services" && row.can_manage && !("is_archived" in row) && !row.archived_at ? () => setAbsence(row) : undefined} />;
  const status = (row: ManagementService | ManagementResource) => <span className="text-xs text-platforma-subtle">{t(("is_archived" in row ? row.is_archived : row.archived_at) ? "management.archived" : row.is_active ? "management.active" : "management.inactive")}</span>;
  const selectedBranch = data.branches.find(row => row.id === branchId) || currentBranches[0] || data.branches[0];
  return <div className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t(title)} <span className="ml-2 text-sm font-normal text-platforma-subtle">{section === "branches" ? data.branches.length : rows.length}</span></h2>
      {canCreate && <Button onClick={() => open(kind)}><Plus size={17} aria-hidden="true" />{t(createKey)}</Button>}
    </header>
    {section !== "branches" ? <>
      <div className="management-toolbar">
        <div className="management-toolbar-search"><Input label={t("management.search")} value={search} onChange={event => setSearch(event.target.value)} /></div>
        {currentBranches.length > 1 && <div className="management-toolbar-field"><Select label={t("branches.branch")} value={branchId || ""} options={[{ value: "", label: t("branches.all") }, ...currentBranches.map(row => ({ value: row.id, label: row.name }))]} onChange={event => setParams(previous => { const next = new URLSearchParams(previous); event.target.value ? next.set("branch", event.target.value) : next.delete("branch"); return next; })} /></div>}
        {section !== "staff" && <div className="management-toolbar-field"><Select label={t(section === "services" ? "management.specialists" : "nav.services")} value={related} options={[{ value: "", label: t("management.all") }, ...(section === "services" ? staff : data.services.filter(row => !row.is_archived)).map(row => ({ value: row.id, label: row.name }))]} onChange={event => setRelated(event.target.value)} /></div>}
        <div className="management-toolbar-field management-toolbar-state"><Select label={t("management.state")} value={state} options={["current", "active", "inactive", "archived"].map(value => ({ value, label: t(`management.${value}`) }))} onChange={event => setState(event.target.value)} /></div>
        <Button variant="secondary" onClick={resetFilters} disabled={!hasFilters}>{t("management.reset")}</Button>
      </div>
      {rows.length ? <table className="management-table management-catalog-table"><caption className="sr-only">{t(title)}</caption><thead><tr className="border-y border-platforma-border text-platforma-subtle">
        {(section === "services" ? ["management.name", "management.duration", "management.price", "management.specialists", ...(currentBranches.length > 1 ? ["branches.title"] : []), "management.state", "management.actions"] : ["management.name", ...(section === "staff" ? ["management.profession"] : ["branches.branch", "nav.services"]), "nav.workingHours", "management.state", "management.actions"]).map(key => <th scope="col" key={key} data-column={key}>{t(key)}</th>)}
      </tr></thead><tbody>{rows.map(row => <tr key={row.id} className="border-b border-platforma-border">
        {cell("management.name", <><button type="button" className="platforma-focus-ring management-cell-text text-left font-semibold hover:underline" title={row.name} onClick={() => row.can_manage && open(kind, row.id)} disabled={!row.can_manage}>{row.name}</button>{"requires_room" in row && row.is_active && <ServiceReadiness service={row} branch={branchId} data={data} />}</>)}
        {"duration_minutes" in row ? <>
          {cell("management.duration", `${row.duration_minutes} ${t("management.minutes")}`, "management-number")}
          {cell("management.price", row.price_from === null ? t("management.notSpecified") : Number(row.price_from) === 0 ? t("management.free") : new Intl.NumberFormat(language === "kk" ? "kk-KZ" : language === "ru" ? "ru-KZ" : "en-GB", { maximumFractionDigits: 2 }).format(Number(row.price_from)), "management-number")}
          {cell("management.specialists", names(data.assignments.filter(link => link.is_active && link.service_ids.includes(row.id) && (!branchId || link.branch === branchId)).map(link => link.resource), staff))}
          {currentBranches.length > 1 && cell("branches.title", names(data.offers.filter(offer => offer.service === row.id && offer.is_active).map(offer => offer.branch), data.branches))}
        </> : <>
          {cell(section === "staff" ? "management.profession" : "branches.branch", section === "staff" ? row.profession || t("management.notSpecified") : row.branch ? branchName(row.branch) : t("management.notAssigned"))}
          {section !== "staff" && cell("nav.services", names(data.room_options.filter(link => link.resource_id === row.id).map(link => link.service_id), data.services))}
          {cell("nav.workingHours", canOpenSchedule ? <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-brand-700 underline" to={scheduleHref(row)}>{t(section === "staff" ? "management.editSchedule" : row.inherit_schedule ? "management.inheritHours" : "management.individualHours")}</Link> : <span aria-hidden="true">—</span>)}
        </>}
        {cell("management.state", status(row))}{cell("management.actions", actions(row))}
      </tr>)}</tbody></table> : <EmptyState title={t(hasFilters ? "common.noResults" : emptyCatalogTitle)} />}
    </> : <div className={data.branches.length > 1 ? "grid min-w-0 gap-6 xl:grid-cols-[170px_minmax(0,1fr)]" : "min-w-0"}>
      {data.branches.length > 1 && <nav className="flex gap-2 overflow-x-auto pb-2 xl:flex-col" aria-label={t("branches.title")}>{data.branches.map(row => <button type="button" key={row.id} aria-pressed={row.id === selectedBranch?.id} className={`platforma-focus-ring min-h-11 min-w-32 rounded-control p-3 text-left text-sm ${row.id === selectedBranch?.id ? "bg-brand-50 text-brand-700" : "hover:bg-surface-hover"}`} onClick={() => setParams({ branch: String(row.id) })}>{row.name}{row.archived_at && <span className="block text-xs">{t("management.archived")}</span>}</button>)}</nav>}
      {selectedBranch ? <BranchDetail branch={selectedBranch} data={data} business={business.id} edit={() => open("branches", selectedBranch.id)} openEntity={open} /> : <EmptyState title={t("management.noBranches")} />}
    </div>}
    {editor?.kind === "services" && <ServiceEditor data={data} business={business.id} item={data.services.find(row => row.id === editor.id)} selectedBranch={branchId} onClose={closeEditor} />}
    {scenarioService && <ServicePriceScenario key={`${business.id}:${scenarioService.id}`} service={scenarioService}
      data={data} initialBranch={branchId} currency={business.currency} onClose={() => setPriceScenario(null)} />}
    {kitService && <StockServiceKitDialog key={`${business.id}:${kitService.id}`} service={kitService} business={business.id}
      data={data} initialBranch={branchId} onClose={() => setStockKit(null)} />}
    {passportRoom && passportBranch && user && <RoomPassport key={`${business.id}:${passportRoom.id}`} room={passportRoom}
      branch={passportBranch} catalog={data} business={business.id} user={user.id}
      canOpenAppointments={hasPermission(user, business.id, "appointments")} onClose={() => setPassportId(null)} />}
    {editor && (editor.kind === "staff" || editor.kind === "rooms") && <ResourceEditor kind={editor.kind} data={data} business={business.id} item={data.resources.find(row => row.id === editor.id)} selectedBranch={branchId} onClose={closeEditor} />}
    {editor?.kind === "branches" && <BranchEditor data={data} business={business.id} item={data.branches.find(row => row.id === editor.id)} onClose={closeEditor} />}
    {absence && <AbsenceDialog item={absence} onClose={closeEditor} />}
  </div>;
}

function ServiceReadiness({ service, branch, data }: { service: ManagementService; branch?: Id; data: import("../../api/management").ManagementCatalog }) {
  const { t } = useI18n();
  const offers = data.offers.filter(row => row.service === service.id && row.is_active && (!branch || row.branch === branch) && data.branches.some(item => item.id === row.branch && item.is_active && !item.archived_at));
  const reasons = offers.map(offer => {
    const links = data.assignments.filter(row => row.branch === offer.branch && row.is_active && row.service_ids.includes(service.id));
    const people = data.resources.filter(row => row.is_active && !row.retired_at && !row.archived_at && links.some(link => link.resource === row.id));
    if (!people.length) return "management.missingSpecialist";
    if (service.requires_room && !data.room_options.some(row => row.service_id === service.id && row.branch_id === offer.branch && data.resources.some(room => room.id === row.resource_id && room.is_active && !room.archived_at))) return "management.missingRoom";
    if (!data.scheduled_pairs.some(row => row.branch === offer.branch && row.resource === null) || !people.some(person => data.scheduled_pairs.some(row => row.branch === offer.branch && row.resource === person.id))) return "management.missingSchedule";
    return null;
  });
  const reason = !offers.length ? "management.missingBranch" : reasons.includes(null) ? null : reasons[0];
  return reason ? <p className="management-cell-text mt-1 text-xs text-platforma-subtle" title={t(reason)}>{t(reason)}</p> : null;
}
