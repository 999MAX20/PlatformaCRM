import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";

import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { dealsApi } from "../../api/deals";
import {
  CrmEntityDrawer,
  type CrmDrawerEntity,
} from "../../components/crm/CrmEntityDrawer";
import {
  CrmDataTable,
  CrmPagination,
  CrmTableSurface,
  CrmWorkspacePage,
  CRM_TABLE_CONTENT_CLASS,
  CRM_TABLE_EMBEDDED_CLASS,
} from "../../components/crm";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { useActionFeedback } from "../../components/actions/useActionFeedback";
import { useUndoToast } from "../../components/actions/UndoToastProvider";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { useNotification } from "../../components/notifications/NotificationProvider";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useClientCreateIntent } from "../../hooks/useClientCreateIntent";
import { useAuth } from "../auth/AuthProvider";
import type { Client, Deal, Id } from "../../types";
import { DealsList } from "./components/DealsList";
import { DealsFilters } from "./components/DealsFilters";
import {
  DealActionModal,
  CreateDealModal,
  NextActionModal,
} from "./components/DealModals";
import { useDealActions } from "./hooks/useDealActions";
import { useDealFilters } from "./hooks/useDealFilters";
import { useDealMetrics } from "./hooks/useDealMetrics";
import { useDealSelection } from "./hooks/useDealSelection";
import { useDeals } from "./hooks/useDeals";

export function DealsPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { setPageHeader } = usePageHeader();
  const confirmAction = useActionConfirm();
  const showUndoToast = useUndoToast();
  const showNotification = useNotification();
  const { notifyError } = useActionFeedback();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [viewMode, setViewMode] = useState<"table" | "kanban">(() => localStorage.getItem("platforma.deals.view") === "table" ? "table" : "kanban");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const { filters, updateFilters, resetFilters, activeFilterCount } =
    useDealFilters();
  const {
    business,
    data,
    queries,
    deals,
    board,
    teamMembers,
    isLoading,
    summary,
    boardHasMoreByStage,
    boardIsFetchingMore,
    loadMoreBoardDeals,
    boardLoadMoreError,
    retryBoard,
  } = useDeals(filters, viewMode, page, pageSize);
  useEffect(() => setPage(1), [filters, pageSize]);
  const { activePipeline, activeStages, rows } = useDealMetrics(
    data,
    filters,
    t,
  );
  useEffect(() => {
    if (data.pipelines.length && filters.pipelineId && !data.pipelines.some((pipeline) => String(pipeline.id) === filters.pipelineId)) {
      updateFilters({ pipelineId: String(activePipeline), stageFilter: "all" });
    }
  }, [data.pipelines, filters.pipelineId, activePipeline, updateFilters]);
  const sortedRows = useMemo(() => {
    return [...rows].sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    );
  }, [rows]);
  const quickCounts = useMemo(() => ({
    all: summary.isError || summary.isPlaceholderData ? undefined : summary.data?.total,
    mine: summary.isError || summary.isPlaceholderData ? undefined : summary.data?.mine,
    hot: summary.isError || summary.isPlaceholderData ? undefined : summary.data?.hot,
    overdue: summary.isError || summary.isPlaceholderData ? undefined : summary.data?.overdue,
    no_tasks: summary.isError || summary.isPlaceholderData ? undefined : summary.data?.no_tasks,
  }), [summary.data, summary.isError, summary.isPlaceholderData]);

  const selection = useDealSelection(sortedRows);
  const actions = useDealActions({
    businessId: business?.id,
    activeStages,
    tasksByDeal: data.tasksByDeal,
    onSelect: selection.openDeal,
    t,
  });
  const openLinkedDeal = useCallback((client: Client | null) => {
    actions.setForm({ title: "", client: client ? String(client.id) : "", pipeline: "", stage: "", amount: "0", source: "manual" });
    actions.setCreateOpen(true);
  }, [actions.setCreateOpen, actions.setForm]);
  const createContext = useClientCreateIntent({ businessId: business?.id, allowed: hasPermission(user, business?.id, "deals", "create"), onOpen: openLinkedDeal });
  const [drawerEntity, setDrawerEntity] = useState<CrmDrawerEntity | null>(
    null,
  );

  const defaultPipeline =
    data.pipelines.find((pipeline) => pipeline.id === activePipeline) ||
    data.pipelines[0];
  const stagesForForm = data.stages.filter(
    (stage) =>
      stage.pipeline === Number(actions.form.pipeline || defaultPipeline?.id) &&
      stage.is_active && !stage.is_won && !stage.is_lost,
  );

  const archiveMutation = useMutation({
    mutationFn: async ({ ids, reason }: { ids: Id[]; reason: string }) =>
      Promise.all(ids.map((id) => dealsApi.archive({ id, reason }))),
    onSuccess: async (_, variables) => {
      await queryClient.invalidateQueries({ queryKey: ["deals"] });
      selection.setSelectedIds([]);
      showUndoToast({
        message: t("deals.noticeArchived", { count: variables.ids.length }),
        onRecover: async () => { await queryClient.invalidateQueries({ queryKey: ["deals"] }); },
        onUndo: async () => {
          await Promise.all(variables.ids.map((id) => dealsApi.restore(id)));
          await queryClient.invalidateQueries({ queryKey: ["deals"] });
          showNotification({
            message: t("deals.noticeRestored", { count: variables.ids.length }),
            tone: "success",
          });
        },
      });
    },
    onError: (error) =>
      notifyError(error, {
        actionLabel: t("common.refresh"),
        retry: () => queryClient.invalidateQueries({ queryKey: ["deals"] }),
      }),
  });

  async function requestArchiveSelectedDeals() {
    if (!selection.selectedIds.length) return;
    const result = await confirmAction({
      title: t("deals.archiveSelectedTitle"),
      description: t("deals.archiveSelectedText", {
        count: selection.selectedIds.length,
      }),
      confirmLabel: t("deals.archive"),
      tone: "warning",
      reason: {
        label: t("deals.archiveReason"),
        placeholder: t("deals.archiveReasonPlaceholder"),
        required: true,
        minLength: 3,
      },
    });
    if (!result.confirmed || !result.reason) return;
    archiveMutation.mutate({
      ids: selection.selectedIds,
      reason: result.reason,
    });
  }

  useEffect(() => {
    setPageHeader({
      title: t("nav.deals"),
      primaryAction: {
        label: t("deals.create"),
        icon: Plus,
        onClick: () => actions.setCreateOpen(true),
      },
    });
    return () => setPageHeader(null);
  }, [actions.setCreateOpen, setPageHeader, t]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target;
      if (event.defaultPrevented || (target instanceof Element && target.closest('input, textarea, select, button, [contenteditable="true"], [role="dialog"]'))) return;
      const index = sortedRows.findIndex(
        (deal) => deal.id === selection.selectedDealId,
      );
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        actions.setCreateOpen(true);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        document
          .querySelector<HTMLInputElement>(
            'input[placeholder^="Сделка"], input[placeholder^="Мәміле"], input[placeholder^="Deal"]',
          )
          ?.focus();
      }
      if (event.key === "Escape") selection.setMobileDetailOpen(false);
      if (event.key === "Enter" && selection.selectedDealId)
        selection.setMobileDetailOpen(true);
      if (event.key === "ArrowDown" && sortedRows[index + 1])
        selection.openDeal(sortedRows[index + 1].id);
      if (event.key === "ArrowUp" && sortedRows[index - 1])
        selection.openDeal(sortedRows[index - 1].id);
      if (event.key === "Delete" && selection.selectedIds.length)
        void requestArchiveSelectedDeals();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions, selection, sortedRows]);

  function openDealDrawer(deal: Deal) {
    selection.openDeal(deal.id);
    setDrawerEntity({ type: "deal", id: deal.id });
  }

  function closeDrawer() {
    setDrawerEntity(null);
    const next = new URLSearchParams(searchParams);
    next.delete("deal");
    setSearchParams(next, { replace: true });
  }

  useEffect(() => {
    if (!actions.stageGuard) return;
    showNotification({ message: actions.stageGuard, tone: "warning" });
  }, [actions.stageGuard, showNotification]);

  const sectionFailure = useSectionQueryFailure(viewMode === "kanban" ? board : deals);
  const legacyDealId = Number(searchParams.get("deal") || "");
  if (Number.isFinite(legacyDealId) && legacyDealId > 0) {
    return <Navigate to={`/app/deals/${legacyDealId}`} replace />;
  }

  if (!business) return <ErrorState message={t("deals.noBusiness")} />;
  if (createContext.error) return <ErrorState message={createContext.error} />;
  if (createContext.isLoading) return <LoadingState scope="page" />;
  if (sectionFailure) return sectionFailure;
  if (isLoading) return <LoadingState scope="page" />;

  const dealWorkspaceError =
    queries.clients.error ||
    queries.pipelines.error ||
    queries.pipelineStages.error ||
    deals.error ||
    board.error ||
    boardLoadMoreError ||
    summary.error ||
    teamMembers.error;
  const dealWorkspaceReady =
    data.pipelines.length > 0 &&
    !dealWorkspaceError &&
    !summary.isLoading &&
    !teamMembers.isLoading;

  return (
    <>
      <CrmWorkspacePage
        edgeToEdge
        heightClassName="h-[calc(100dvh-var(--app-header-height)-5.5rem-env(safe-area-inset-bottom))] min-h-[320px] lg:h-[calc(100dvh-var(--app-header-height))] lg:min-h-0"
        contentClassName="gap-0"
        maxWidthClassName="max-w-none"
        testId={dealWorkspaceReady ? "deals-workspace-ready" : undefined}
      >
        {dealWorkspaceError ? <ErrorState error={dealWorkspaceError} message={getApiErrorMessage(dealWorkspaceError)} action={<Button variant="secondary" onClick={() => {
          void Promise.all([
            viewMode === "table" ? deals.refetch() : retryBoard(),
            summary.refetch(), queries.clients.refetch(), queries.pipelines.refetch(), queries.pipelineStages.refetch(),
            hasPermission(user, business.id, "team") ? teamMembers.refetch() : undefined,
          ]);
        }}>{t("common.retry")}</Button>} /> : null}
        {!data.pipelines.length ? (
          <ErrorState message={t("deals.noPipeline")} />
        ) : (
          <CrmTableSurface
            frameless
            filters={
                <DealsFilters
                  filters={filters}
                  pipelines={data.pipelines}
                  activePipeline={activePipeline}
                  viewMode={viewMode}
                  onViewModeChange={(value) => { setViewMode(value); localStorage.setItem("platforma.deals.view", value); }}
                  stages={activeStages}
                  teamMembers={data.teamMembers}
                  quickCounts={quickCounts}
                  onChange={updateFilters}
                  onReset={resetFilters}
                  t={t}
                />
            }
          >
              <CrmDataTable
                className={CRM_TABLE_EMBEDDED_CLASS}
                contentClassName={CRM_TABLE_CONTENT_CLASS}
              >
                <DealsList
                  rows={sortedRows}
                  viewMode={viewMode}
                  stages={activeStages}
                  selectedDealId={selection.selectedDealId}
                  selectedIds={selection.selectedIds}
                  onSelect={openDealDrawer}
                  onOpen={openDealDrawer}
                  onCheck={(deal) => selection.toggleSelected(deal.id)}
                  onSelectAll={selection.selectAll}
                  onCreate={() => actions.setCreateOpen(true)}
                  hasFilters={activeFilterCount > 0}
                  onResetFilters={resetFilters}
                  onMore={openDealDrawer}
                  onStageChange={actions.handleStageChange}
                  stageCounts={new Map((board.data?.stages || []).map((stage) => [String(stage.id), stage.count]))}
                  hasMoreByStage={boardHasMoreByStage}
                  onLoadMoreStage={loadMoreBoardDeals}
                  isLoadingMore={boardIsFetchingMore}
                  t={t}
                />
              </CrmDataTable>
              {viewMode === "table" ? <CrmPagination compact shown={rows.length} total={deals.data?.count || 0} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
                rangeLabel={t("leads.tableShowingRange", { start: rows.length ? (page - 1) * pageSize + 1 : 0, end: (page - 1) * pageSize + rows.length, total: deals.data?.count || 0 })}
                previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} pageSizeAriaLabel={t("leads.pageSize")} pageSizeLabel={(size) => String(size)} /> : null}
          </CrmTableSurface>
        )}
      </CrmWorkspacePage>
      <CreateDealModal
        open={actions.createOpen}
        form={actions.form}
        clients={createContext.includeClient(data.clients)}
        pipelines={data.pipelines}
        defaultPipeline={defaultPipeline}
        stages={stagesForForm}
        isPending={actions.createMutation.isPending}
        onClose={() => actions.setCreateOpen(false)}
        onCreateClient={hasPermission(user, business.id, "clients", "create") ? () => navigate("/app/clients?create=1") : undefined}
        onFormChange={actions.setForm}
        onSubmit={() =>
          actions.createMutation.mutate({
            business: business.id,
            title: actions.form.title,
            client: Number(actions.form.client),
            pipeline: Number(actions.form.pipeline || defaultPipeline?.id),
            stage: Number(actions.form.stage || stagesForForm[0]?.id),
            amount: actions.form.amount,
            currency: "KZT",
            source: actions.form.source,
          })
        }
        t={t}
      />
      <DealActionModal
        actionFlow={actions.actionFlow}
        draft={actions.actionDraft}
        isPending={actions.quickActionMutation.isPending}
        onClose={() => actions.setActionFlow(null)}
        onDraftChange={actions.setActionDraft}
        onSubmit={() =>
          actions.actionFlow &&
          actions.quickActionMutation.mutate({
            id: actions.actionFlow.deal.id,
            action: actions.actionFlow.type,
            amount: actions.actionDraft.amount,
            lost_reason: actions.actionDraft.lost_reason,
          })
        }
        t={t}
      />
      <NextActionModal
        deal={actions.nextActionDeal}
        draft={actions.nextActionDraft}
        teamMembers={data.teamMembers}
        isPending={actions.createTaskMutation.isPending}
        onClose={() => actions.setNextActionDeal(null)}
        onDraftChange={actions.setNextActionDraft}
        onSubmit={() =>
          actions.nextActionDeal &&
          actions.createNextAction(actions.nextActionDeal)
        }
        t={t}
      />
      <CrmEntityDrawer entity={drawerEntity} onClose={closeDrawer} />
    </>
  );
}
