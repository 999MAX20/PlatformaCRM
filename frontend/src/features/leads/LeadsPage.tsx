import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { LeadOfflineQueueStatus } from "./components/LeadOfflineQueueStatus";
import { useCallback, useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router";

import { CrmWorkspacePage } from "../../components/crm";
import {
  CrmEntityDrawer,
  type CrmDrawerEntity,
} from "../../components/crm/CrmEntityDrawer";
import { useNotification } from "../../components/notifications/NotificationProvider";
import { ErrorState, PageSkeleton } from "../../components/ui/StateViews";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useClientCreateIntent } from "../../hooks/useClientCreateIntent";
import { useAuth } from "../auth/AuthProvider";
import type { Client, Id, Lead, Task } from "../../types";
import { LeadsActionOverlays } from "./components/LeadsActionOverlays";
import { LeadsModals } from "./components/LeadsModals";
import { LeadsWorkspaceTable } from "./components/LeadsWorkspaceTable";
import { leadTitle } from "./utils/leadFormat";
import { useLeadActions } from "./hooks/useLeadActions";
import { useLeadActionHistory } from "./hooks/useLeadActionHistory";
import { useLeadBulkActions } from "./hooks/useLeadBulkActions";
import { useLeadInteractions } from "./hooks/useLeadInteractions";
import { useLeadsPageHeader } from "./hooks/useLeadsPageHeader";
import { useLeadsTableState } from "./hooks/useLeadsTableState";
import { useLeadsWorkspaceData } from "./hooks/useLeadsWorkspaceData";
import { toDateTimeLocal } from "./utils/leadStorage";
import { LeadCaptureFormsModal } from "./components/LeadCaptureFormsModal";
import { ImportPanel } from "../integrations/components/ImportPanel";

export function LeadsPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const showNotification = useNotification();
  const [searchParams, setSearchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<number | null>(
    () => Number(searchParams.get("lead")) || null,
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [createClientId, setCreateClientId] = useState<Id | undefined>();
  const [importOpen, setImportOpen] = useState(false);
  const [formsOpen, setFormsOpen] = useState(false);
  const openForms = useCallback(() => setFormsOpen(true), []);
  const [appointmentOpen, setAppointmentOpen] = useState(false);
  const [drawerEntity, setDrawerEntity] = useState<CrmDrawerEntity | null>(
    null,
  );
  const [selectedLeadIds, setSelectedLeadIds] = useState<Id[]>([]);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    lead: Lead;
  } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [lostLead, setLostLead] = useState<Lead | null>(null);
  const [lostReason, setLostReason] = useState("");
  const [nextActionOpen, setNextActionOpen] = useState(false);
  const [nextActionDraft, setNextActionDraft] = useState({
    title: t("leads.nextActionContactClient"),
    due_at: toDateTimeLocal(new Date(Date.now() + 24 * 60 * 60 * 1000)),
    assignee: "",
    priority: "normal" as Task["priority"],
  });
  const openCreateLead = useCallback(() => {
    setCreateClientId(undefined);
    setCreateOpen(true);
  }, []);
  const openLinkedLead = useCallback((client: Client | null) => {
    setCreateClientId(client?.id);
    setCreateOpen(true);
  }, []);
  const setNotice = useCallback(
    (
      message: string | null,
      tone: "success" | "info" | "warning" | "danger" = "info",
    ) => {
      if (!message) return;
      showNotification({ message, tone });
    },
    [showNotification],
  );
  const {
    filter,
    setFilter,
    source,
    setSource,
    search,
    setSearch,
    sortByAi,
    setSortByAi,
    page,
    setPage,
    pageSize,
    setPageSize,
    moreMenuOpen,
    setMoreMenuOpen,
    visibleColumns,
    setVisibleColumns,
    columnOrder,
    shareView,
  } = useLeadsTableState({ searchParams, t, onNotice: setNotice });
  const { pushHistory } = useLeadActionHistory({ t, onNotice: setNotice });


  const {
    business,
    clients,
    services,
    tasks,
    leadsQuery,
    pageError,
    retryWorkspace,
    pageErrorMessage,
    isPageLoading,
    allLeads,
    rows,
    pageRows,
    totalLeadCount,
    pageCount,
    safePage,
    offlineQueue,
    recoverOfflineAction, storageError, syncing, isOnline,
    enqueueOfflineAction,
    clientList,
    serviceList,
    resourceList,
    teamList,
    aiInsights,
    selected,
    filters,
    pageStart,
    pageEnd,
    visiblePages,
  } = useLeadsWorkspaceData({
    filter,
    source,
    search,
    sortByAi,
    page,
    pageSize,
    selectedId,
    t,
    setNotice,
    showWarning: (message) =>
      showNotification({ message, tone: "warning", durationMs: 8_000 }),
  });
  const {
    leadMutation,
    actionMutation,
    bulkContactMutation,
    mergeClientMutation,
    noteMutation,
    nextActionMutation,
    appointmentMutation,
    requestArchiveLeads,
  } = useLeadActions({
    businessId: business?.id,
    selected,
    nextActionDraft,
    t,
    enqueueOfflineAction,
    pushHistory,
    setNotice,
    setSelectedId,
    setCreateOpen,
    setSelectedLeadIds,
    setContextMenu,
    setNextActionOpen,
    setAppointmentOpen,
  });
  const { assignSelected, contactSelected, archiveSelected, resetSelection } =
    useLeadBulkActions({
      allLeads,
      selectedLeadIds,
      actionMutation,
      bulkContactMutation,
      requestArchiveLeads,
      setSelectedLeadIds,
    });
  const {
    openLead,
    closeDrawer,
    callLead,
    whatsAppLead,
    toggleBulkLead,
    toggleAllPageRows,
    exportRows,
    closeCreateModal,
  } = useLeadInteractions({
    searchParams,
    setSearchParams,
    rows,
    pageRows,
    selected,
    selectedLeadIds,
    clientList,
    serviceList,
    teamList,
    t,
    openCreateLead,
    setCreateOpen,
    setSelectedId,
    setDrawerEntity,
    setContextMenu,
    setShortcutsOpen,
    setSelectedLeadIds,
  });

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  useLeadsPageHeader({ t, onCreateLead: openCreateLead });
  const createContext = useClientCreateIntent({ businessId: business?.id, allowed: hasPermission(user, business?.id, "leads", "create"), onOpen: openLinkedLead });
  const sectionFailure = useSectionQueryFailure(leadsQuery);
  const legacyLeadId = Number(searchParams.get("lead") || "");
  if (Number.isFinite(legacyLeadId) && legacyLeadId > 0) {
    return <Navigate to={`/app/leads/${legacyLeadId}`} replace />;
  }

  if (sectionFailure && isOnline) return sectionFailure;
  if (!business) return <ErrorState message={t("leads.noBusiness")} />;
  if (createContext.error) return <ErrorState message={createContext.error} />;
  if (createContext.isLoading) return <PageSkeleton />;
  if (isPageLoading) return <PageSkeleton />;

  return (
    <CrmWorkspacePage
        edgeToEdge
        heightClassName="h-[calc(100dvh-var(--app-header-height)-5.5rem-env(safe-area-inset-bottom))] min-h-[320px] lg:h-[calc(100dvh-var(--app-header-height))] lg:min-h-0"
      contentClassName="gap-3"
      maxWidthClassName="max-w-none"
      testId="leads-workspace-ready"
    >
      <LeadOfflineQueueStatus queue={offlineQueue} recover={recoverOfflineAction} storageError={storageError} syncing={syncing} online={isOnline} />
      <LeadsWorkspaceTable
          filters={filters}
          error={pageError ? <ErrorState message={pageErrorMessage} action={<Button variant="secondary" onClick={retryWorkspace}>{t("common.retry")}</Button>} /> : undefined}
          moreMenuOpen={moreMenuOpen}
          columnOrder={columnOrder}
          visibleColumns={visibleColumns}
          rows={rows}
          pageRows={pageRows}
          selected={selected}
          selectedLeadIds={selectedLeadIds}
          clientList={clientList}
          serviceList={serviceList}
          teamList={teamList}
          aiInsights={aiInsights}
          allLeads={allLeads}
          safePage={safePage}
          pageCount={pageCount}
          pageSize={pageSize}
          visiblePages={visiblePages}
          pageStart={pageStart}
          pageEnd={pageEnd}
          totalLeadCount={totalLeadCount}
          t={t}
          onToggleMoreMenu={() => setMoreMenuOpen((value) => !value)}
          onToggleColumn={(column) =>
            setVisibleColumns((value) => ({
              ...value,
              [column]: !value[column],
            }))
          }
          onToggleSortByAi={() => setSortByAi((value) => !value)}
          onExportCsv={() => exportRows("csv")}
          onExportExcel={() => exportRows("excel")}
          onShareView={shareView}
          onOpenImport={() => setImportOpen(true)}
          onOpenForms={hasPermission(user, business.id, "leads", "view") ? openForms : undefined}
          onOpenCreate={openCreateLead}
          onSelectLead={openLead}
          onOpenLead={openLead}
          onToggleBulkLead={toggleBulkLead}
          onToggleAllPageRows={toggleAllPageRows}
          onAssignLead={(lead, userId) =>
            actionMutation.mutate({ action: "assign", lead, user_id: userId })
          }
          onCallLead={callLead}
          onWhatsAppLead={whatsAppLead}
          onOpenContextMenu={(event, lead) => {
            event.preventDefault();
            const trigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget.getBoundingClientRect() : null;
            setContextMenu({ x: trigger?.left ?? event.clientX, y: trigger ? trigger.bottom + 6 : event.clientY, lead });
          }}
          onArchiveLead={(lead) => void requestArchiveLeads([lead])}
          onTakeLead={(lead) => actionMutation.mutate({ action: "take", lead })}
          onPageChange={setPage}
          onPageSizeChange={(value) => {
            setPageSize(value);
            setPage(1);
          }}
        />

      {formsOpen && <LeadCaptureFormsModal key={`${business.id}:${user?.id}`} business={business.id} onClose={() => setFormsOpen(false)} />}

      <LeadsActionOverlays
        contextMenu={contextMenu}
        selectedLeadIds={selectedLeadIds}
        teamList={teamList}
        t={t}
        onCloseContextMenu={() => setContextMenu(null)}
        onOpenLead={openLead}
        onCallLead={callLead}
        onWhatsAppLead={whatsAppLead}
        onTakeLead={(lead) => actionMutation.mutate({ action: "take", lead })}
        onArchiveLead={(lead) => void requestArchiveLeads([lead])}
        onAssignSelected={assignSelected}
        onContactSelected={contactSelected}
        onArchiveSelected={archiveSelected}
        onResetSelection={resetSelection}
      />

      <LeadsModals
        businessId={business.id}
        shortcutsOpen={shortcutsOpen}
        createOpen={createOpen}
        createClientId={createClientId}
        appointmentOpen={appointmentOpen}
        nextActionOpen={nextActionOpen}
        lostLead={lostLead}
        lostReason={lostReason}
        selected={selected}
        nextActionDraft={nextActionDraft}
        clientList={createContext.includeClient(clientList)}
        serviceList={serviceList}
        resourceList={resourceList}
        teamList={teamList}
        allLeads={allLeads}
        nextActionPending={nextActionMutation.isPending}
        lostPending={actionMutation.isPending}
        t={t}
        onCloseShortcuts={() => setShortcutsOpen(false)}
        onCloseCreate={closeCreateModal}
        onCreateLead={(payload) => leadMutation.mutateAsync(payload)}
        onOpenClient={(id) => {
          setCreateOpen(false);
          setDrawerEntity({ type: "client", id });
        }}
        onCloseAppointment={() => setAppointmentOpen(false)}
        onCreateAppointment={(payload) =>
          appointmentMutation.mutateAsync(payload)
        }
        onCloseNextAction={() => setNextActionOpen(false)}
        onNextActionDraftChange={setNextActionDraft}
        onCreateNextAction={() =>
          selected && nextActionMutation.mutate(selected)
        }
        onCloseLost={() => setLostLead(null)}
        onLostReasonChange={setLostReason}
        onSubmitLost={() => {
          if (!lostLead) return;
          actionMutation.mutate({
            action: "lost",
            lead: lostLead,
            lost_reason: lostReason,
          });
          setLostLead(null);
          setLostReason("");
        }}
      />

      <Modal
        title={t("leads.import")}
        open={importOpen}
        onClose={() => setImportOpen(false)}
        size="xl"
        testId="leads-import-modal"
      >
        <ImportPanel
          businessId={business.id}
          allowedEntities={["leads"]}
          initialEntity="leads"
        />
      </Modal>

      <CrmEntityDrawer entity={drawerEntity} onClose={closeDrawer} />
    </CrmWorkspacePage>
  );
}
