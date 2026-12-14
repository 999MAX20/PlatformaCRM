import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { appointmentsApi, type AppointmentCreatePayload } from "../../api/appointments";
import { branchesApi } from "../../api/branches";
import { clientsApi } from "../../api/clients";
import { inboxApi } from "../../api/inbox";
import { teamApi } from "../../api/team";
import { DraftGuard } from "../../components/actions/DraftGuard";
import { useActionFeedback } from "../../components/actions/useActionFeedback";
import { CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { AppointmentForm } from "../../components/forms/AppointmentForm";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { usePageLoading } from "../../components/ui/PageLoadingBoundary";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { SectionForbidden } from "../../app/routeGuards";
import { canViewVisitPlans, hasPermission } from "../../lib/permissions";
import type { Appointment } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { RecordsToolbar } from "./RecordsToolbar";
import { dentalVisitRefreshInterval } from "./appointmentDisplayStatus";
import { RecordsTableView } from "./RecordsTable";
import { useCustomColumns } from "../../components/crm/CustomFieldColumns";
import { useSectionReadRetry } from "../../components/ui/useSectionReadRetry";
import { RecordsLoadError } from "./RecordsLoadError";
import { recordWorkspaceParams, resetRecordFilters } from "./recordFilters";
import { useCalendarCatalog } from "./useCalendarCatalog";
import { VisitPlansPage } from "./VisitPlansPage";
import { RecordsEmptyState } from "./RecordsEmptyState";
import { CalendarAppointmentDialog } from "./components/CalendarAppointmentDialog";
import { useBookingDocumentReturn } from "./useBookingDocumentReturn";

export function RecordsPage() {
  const [params] = useSearchParams();
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (params.get("view") !== "plans") return <RecordsListPage />;
  if (isLoading) return <LoadingState scope="page" />;
  return canViewVisitPlans(user, business?.id) ? <VisitPlansPage /> : <SectionForbidden />;
}

function RecordsListPage() {
  const sectionRetry = useSectionReadRetry();
  const [periodOpen, setPeriodOpen] = useState(false);
  const { t } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const { setPageHeader } = usePageHeader();
  const { notifyError, notifySuccess } = useActionFeedback();
  const cache = useQueryClient();
  const createView = useRef({ open: false, mounted: true, scope: "" });
  const submissionScope = useRef("");
  const createPending = useRef(false);
  const createSaved = useRef(false);
  const [createDirty, setCreateDirty] = useState(false);
  const [savedDentalBooking, setSavedDentalBooking] = useState<{ scope: string; appointment: Appointment; fromCreate: boolean } | null>(null);
  const createOpen = params.get("create") === "1";
  createView.current.scope = `${business?.id}:${user?.id}`;
  createView.current.open = createOpen;
  useEffect(() => { createView.current.mounted = true; return () => { createView.current.mounted = false; }; }, []);
  useEffect(() => {
    if (!createOpen) {
      createSaved.current = false;
      setCreateDirty(false);
      setSavedDentalBooking(current => current?.fromCreate ? null : current);
    }
  }, [createOpen]);
  const attempt = useRef<{ payload: string; key: string } | null>(null);
  const timeZone = business?.timezone || "Asia/Qyzylorda";
  const today = todayInTimeZone(timeZone);
  const filters = recordWorkspaceParams(params, today, business?.id || 0);
  const capabilities = user?.capabilities?.[String(business?.id)];
  const dental = capabilities?.business_type === "dentistry";
  const canCreate = hasPermission(user, business?.id, "appointments", "create");
  const canView = hasPermission(user, business?.id, "appointments", "view");
  const sourceClient = Number(params.get("client")) || undefined;
  const conversationParam = params.get("conversation");
  const conversationId = Number(conversationParam);
  const inboxBooking = dental && conversationParam !== null;
  const validConversation = Number.isSafeInteger(conversationId) && conversationId > 0;
  const booking = location.state?.taskBooking;
  const taskBooking = booking?.business === business?.id && Number.isSafeInteger(booking?.taskId)
    && booking.taskId > 0 && typeof booking.returnTo === "string"
    && (/^\/app\/tasks(?:\?|$)/.test(booking.returnTo) || booking.returnTo === `/app/tasks/${booking.taskId}`)
    ? booking : null;
  const documentReturn = useBookingDocumentReturn(business?.id, user?.id, dental && !taskBooking && canView);
  const sourceClientQuery = useQuery({
    queryKey: ["clients", "record-source", business?.id, user?.id, sourceClient, inboxBooking ? conversationId : undefined],
    queryFn: async () => {
      if (inboxBooking) {
        const context = await inboxApi.getContext(conversationId);
        if (context.conversation_id !== conversationId || context.business !== business?.id ||
          !context.actions.book || context.client.data?.id !== sourceClient) return null;
      }
      return clientsApi.get(sourceClient!);
    },
    enabled: createOpen && (inboxBooking ? validConversation : Boolean(conversationParam || taskBooking)) &&
      !!sourceClient && canCreate && hasPermission(user, business?.id, "clients", "view"),
    ...(inboxBooking ? { staleTime: 0, gcTime: 0, refetchOnWindowFocus: false } : {}),
    retry: false,
  });
  const catalog = useCalendarCatalog(business?.id, user?.id, false, false);
  const branches = useQuery({
    queryKey: ["branches", business?.id, user?.id],
    queryFn: () => branchesApi.listAll({ business: business!.id }),
    select: branches => dental ? branches.filter(branch => branch.can_work && !branch.archived_at) : branches,
    enabled: !!business,
  });
  const members = useQuery({ queryKey: ["team-members", "appointment", business?.id, user?.id], queryFn: () => teamApi.allMembers(business!.id), enabled: !!business && hasPermission(user, business.id, "team", "view") });
  const records = useQuery({ queryKey: ["appointments", "workspace", user?.id, filters], queryFn: () => appointmentsApi.workspace(filters), enabled: !!business && !!user,
    refetchInterval: dental ? dentalVisitRefreshInterval : 30_000, refetchOnWindowFocus: dental ? "always" : false,
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2] === user?.id &&
      (previousQuery?.queryKey[3] as { business?: number } | undefined)?.business === business?.id ? previous : undefined });
  const filtered = [filters.q, filters.workflow, filters.attention, filters.client, filters.resource, filters.physical_resource, filters.responsible_user, filters.confirmed, filters.branch, filters.custom_field, filters.my_practice].some(Boolean);
  const availability = useQuery({
    queryKey: ["appointments", "availability", business?.id, user?.id],
    queryFn: () => appointmentsApi.workspace({ business: business!.id, page_size: 1 }),
    enabled: !!business && !filtered && records.isSuccess && !records.isPlaceholderData && records.data.results.length === 0,
  });
  const isEmptyWorkspace = !filtered && records.isSuccess && !records.isPlaceholderData && records.data.results.length === 0 && availability.isSuccess && availability.data.count === 0;
  const customTable = useCustomColumns(business?.id || 0, "appointment", (records.data?.results || []).map(record => record.id));
  usePageLoading(records.isLoading);
  const update = (key: string, value: string) => setParams(current => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value); else next.delete(key);
    if (key !== "page" && key !== "create") next.delete("page");
    return next;
  });
  const withoutCreateParams = (current: URLSearchParams) => {
    const next = new URLSearchParams(current);
    ["create", "conversation", "learn"].forEach(key => next.delete(key));
    return next;
  };
  const clearCreateParams = () => setParams(withoutCreateParams);
  const closeCreate = () => {
    if (taskBooking) navigate(taskBooking.returnTo, { replace: true });
    else if (inboxBooking && validConversation) navigate(`/app/conversations/${conversationId}`, { replace: true });
    else clearCreateParams();
  };
  useEffect(() => {
    setPageHeader({ title: t("appointments.title"), primaryAction: canCreate ? { label: t(dental ? "calendar.newBooking" : "appointments.create"), icon: Plus, onClick: () => setParams(current => { const next = new URLSearchParams(current); next.set("create", "1"); return next; }) } : undefined });
    return () => setPageHeader(null);
  }, [setPageHeader, setParams, t, canCreate, dental]);
  const create = useMutation({
    mutationFn: (payload: AppointmentCreatePayload) => {
      createPending.current = true;
      submissionScope.current = createView.current.scope;
      const fingerprint = JSON.stringify(payload);
      if (attempt.current?.payload !== fingerprint) attempt.current = { payload: fingerprint, key: crypto.randomUUID() };
      return appointmentsApi.createRecord(payload, attempt.current.key);
    },
    onSuccess: async record => {
      const stayInCreate = createView.current.mounted && createView.current.open && submissionScope.current === createView.current.scope;
      attempt.current = null;
      notifySuccess(t("common.saved"));
      if (stayInCreate) {
        createSaved.current = true;
        if (taskBooking) navigate(taskBooking.returnTo, { replace: true, state: "id" in record ? {
          taskBookingResult: { business: taskBooking.business, taskId: taskBooking.taskId, appointmentId: record.id },
        } : undefined });
        else {
          clearCreateParams();
          if ("id" in record) navigate(`/app/appointments/${record.id}`);
        }
      }
      await refreshAppointmentQueries(cache, "id" in record ? record : undefined);
    },
    onError: error => notifyError(error),
    onSettled: () => { createPending.current = false; },
  });
  useEffect(() => {
    if (records.isError && normalizeAppError(records.error).status === 404 && Number(filters.page) > 1) {
      setParams(current => { const next = new URLSearchParams(current); next.delete("page"); return next; }, { replace: true });
    }
  }, [records.isError, records.error, filters.page, setParams]);
  if (!business) return <EmptyState title={t("appointments.noBusiness")} />;
  const requestedBranch = params.get("branch");
  if (dental && requestedBranch !== null && branches.isSuccess
      && !branches.data.some(branch => String(branch.id) === requestedBranch && !branch.archived_at)) return <SectionForbidden />;
  const catalogError = catalog.services.error || catalog.resources.error || branches.error || members.error;
  const unifiedBooking = dental && !taskBooking;
  const prefill = { service: Number(params.get("service")) || undefined, resource: Number(params.get("resource")) || undefined,
    date: filters.start_from, client: sourceClient, source_conversation: Number(params.get("conversation")) || undefined,
    branch: Number(filters.branch) || undefined };
  const source = (!inboxBooking || sourceClientQuery.isFetchedAfterMount) && !sourceClientQuery.error &&
    sourceClientQuery.data?.business === business.id ? sourceClientQuery.data : undefined;
  const scope = `${business.id}:${user?.id}`;
  const dentalReturn = withoutCreateParams(params).toString();
  const savedBooking = savedDentalBooking?.scope === scope && savedDentalBooking.fromCreate === createOpen
    ? savedDentalBooking.appointment : documentReturn.appointment;
  const needsInboxSource = unifiedBooking && createOpen && canCreate && inboxBooking && !savedBooking && !source;
  const recordReturnTo = `/app/appointments${dentalReturn ? `?${dentalReturn}` : ""}`;
  return <CrmListWorkspace title={t("appointments.title")} testId="records-workspace" busy={records.isFetching}>
    {!isEmptyWorkspace && <RecordsToolbar params={params} setParams={setParams} today={today} dental={dental} filters={filters} summary={records.data?.summary} periodOpen={periodOpen} setPeriodOpen={setPeriodOpen}
      resources={(catalog.resources.data || []).filter(item => item.resource_type === "staff").map(item => ({ value: item.id, label: item.name }))}
      physicalResources={(catalog.resources.data || []).filter(item => item.resource_type === "room" || item.resource_type === "equipment").map(item => ({ value: item.id, label: item.name }))}
      branches={(branches.data || []).map(item => ({ value: item.id, label: item.name }))}
      members={[{ value: user!.id, label: user!.full_name || user!.email }, ...(members.data || []).filter(item => item.user.id !== user?.id && item.is_active).map(item => ({ value: item.user.id, label: item.user.full_name || item.user.email }))]} />}
    {catalogError ? <ErrorState error={catalogError} action={<Button onClick={() => { void catalog.services.refetch(); void catalog.resources.refetch(); void branches.refetch(); if (members.isEnabled) void members.refetch(); }}>{t("common.retry")}</Button>} /> : null}
    {!isEmptyWorkspace && customTable.toolbar}
    {(records.error || sectionRetry.retryError) ? <RecordsLoadError section error={records.error || sectionRetry.retryError}
      retry={() => sectionRetry.retry(records.error, () => records.refetch({ cancelRefetch: false }))}
      retrying={records.isFetching || Boolean(sectionRetry.retryError)} />
      : records.isPending || (records.isPlaceholderData && !records.data?.results.length) ? <LoadingState />
      : records.data?.results.length ? <>{records.isPlaceholderData && <p role="status" className="text-sm text-platforma-subtle">{t("common.loading")}</p>}
        <RecordsTableView records={records.data.results} customColumns={customTable.columns} timeZone={timeZone} dental={dental} showBranch={(branches.data?.length || 0) > 0}
          clinicalReturnTo={unifiedBooking && filters.my_practice && !records.isPlaceholderData &&
            capabilities?.modules?.medical_records === true && capabilities?.medical_workspace?.record_registry === true ? recordReturnTo : undefined}
          onOpen={id => {
            const appointment = records.data.results.find(row => row.id === id && row.business === business.id);
            if (unifiedBooking && appointment) setSavedDentalBooking({ scope, appointment, fromCreate: false });
            else navigate(`/app/appointments/${id}`, { state: { recordReturnTo } });
          }} />
        <CrmPagination compact shown={records.data.results.length} total={records.data.count} page={Number(filters.page)} pageSize={Number(filters.page_size)} onPageChange={page => update("page", String(page))} onPageSizeChange={size => update("page_size", String(size))} previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />
      </> : <RecordsEmptyState businessId={business.id} userId={user?.id} filtered={filtered} singleDay={!!filters.start_from && (!params.get("to") || params.get("to") === filters.start_from)} canCreate={canCreate}
        onCreate={() => update("create", "1")} onChooseDate={() => setPeriodOpen(true)} onReset={() => setParams(current => resetRecordFilters(current, today))} />}
    {needsInboxSource && <Modal open title={t("calendar.newBooking")} onClose={closeCreate}>
      {sourceClientQuery.isFetching ? <LoadingState /> : sourceClientQuery.error
        ? <ErrorState inFlow error={sourceClientQuery.error} onReadRetry={sourceClientQuery.refetch} retrying={sourceClientQuery.isFetching} />
        : <EmptyState title={t("calendar.bookingSourceUnavailable")} />}
    </Modal>}
    {unifiedBooking && !needsInboxSource && (savedBooking ? canView : createOpen && canCreate) && <CalendarAppointmentDialog key={scope} business={business}
      visit={savedBooking ? { appointment: savedBooking } : { prefill, client: source, fixedClient: inboxBooking }}
      close={() => {
        if (createOpen) closeCreate();
        else {
          setSavedDentalBooking(null);
          documentReturn.closeReturn();
        }
      }}
      onSaved={appointment => setSavedDentalBooking({ scope, appointment, fromCreate: createOpen })}
      recordReturnTo={recordReturnTo} />}
    {!unifiedBooking && createOpen && canCreate && (createDirty || create.isPending) && <DraftGuard dirty={createDirty} pending={create.isPending} saved={createSaved} />}
    <Modal open={!unifiedBooking && createOpen && canCreate} onClose={() => { if (!createPending.current) closeCreate(); }} title={t("appointments.create")}>
      {sourceClientQuery.error ? <ErrorState error={sourceClientQuery.error} onReadRetry={() => sourceClientQuery.refetch({ cancelRefetch: false })} retrying={sourceClientQuery.isFetching} /> : null}
      {catalog.services.isPending || catalog.resources.isPending || (taskBooking && sourceClientQuery.isFetching) ? <LoadingState /> : catalog.services.error || catalog.resources.error ? <ErrorState error={catalog.services.error || catalog.resources.error} /> :
        taskBooking && sourceClientQuery.data?.business !== business.id ? null :
        <AppointmentForm recordFirst compactCreate={dental} surface="dialog" onCancel={closeCreate} onDirtyChange={setCreateDirty} businessId={business.id} currency={business.currency} timeZone={timeZone} clients={source ? [source] : []} services={catalog.services.data || []} resources={catalog.resources.data || []} leads={[]}
          prefill={prefill}
          onSubmit={payload => create.mutateAsync(payload)} />}
    </Modal>
  </CrmListWorkspace>;
}
