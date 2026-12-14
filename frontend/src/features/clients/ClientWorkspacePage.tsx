import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { dentalVisitRefreshInterval } from "../calendar/appointmentDisplayStatus";
import { hasPermission } from "../../lib/permissions";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ClientReferenceView } from "./components/ClientReferenceView";
import { ClientMergePreviewDialog } from "./components/ClientMergePreviewDialog";

import { appointmentsApi } from "../../api/appointments";
import { normalizeAppError } from "../../api/appError";
import { crmCardsApi } from "../../api/crmCards";
import { inboxApi } from "../../api/inbox";
import { tasksApi } from "../../api/tasks";
import { ClientForm } from "../../components/forms/ClientForm";
import { EntityWorkspaceEmptyState, EntityWorkspaceErrorState, EntityWorkspaceLoadingState } from "../../components/crm";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { useClientWorkspaceActions } from "./hooks/useClientWorkspaceActions";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { useRestoreClient } from "./hooks/useRestoreClient";
const RELATED_PAGE_SIZE = 8;

function asNumericId(value: string | undefined): number | null {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export function ClientWorkspacePage() {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const navigate = useNavigate();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const { id: routeId, section } = useParams();
  const clientId = asNumericId(routeId);
  const capabilities = user?.capabilities?.[String(business?.id)];
  const dental = capabilities?.business_type === "dentistry";
  const overviewInterval = dental && !section ? dentalVisitRefreshInterval : false;
  const actions = useClientWorkspaceActions(clientId);
  const restoreClient = useRestoreClient();
  const [editState, setEditState] = useState({ dirty: false, pending: false });
  useUnsavedEntryWarning(editState.dirty || editState.pending);
  const closeEdit = async () => {
    if (editState.pending || actions.mergeClient.isPending || (editState.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    actions.previewMerge.reset();
    actions.setEditOpen(false);
  };

  const cardQuery = useQuery({
    queryKey: ["crm-card", "client", clientId, business?.id, user?.id],
    queryFn: () => crmCardsApi.get({ type: "client", id: clientId as number, business: business?.id }),
    enabled: Boolean(clientId && business),
  });
  const appointmentsQuery = useQuery({
    queryKey: ["appointments", "client-workspace", clientId, business?.id, user?.id],
    queryFn: () =>
      appointmentsApi.list({
        business: business?.id,
        client_ids: String(clientId),
        page_size: RELATED_PAGE_SIZE,
      }),
    enabled: Boolean(clientId && business && hasPermission(user, business.id, "appointments", "view")),
    refetchInterval: dental && section === "visits" && !capabilities?.modules?.medical_records ? dentalVisitRefreshInterval : false,
  });
  const nextAppointmentQuery = useQuery({
    queryKey: ["appointments", "client-next-visits", clientId, business?.id, user?.id],
    enabled: Boolean(clientId && business && hasPermission(user, business.id, "appointments", "view")),
    refetchInterval: overviewInterval,
    queryFn: async () => {
      const now = Date.now();
      const upcoming: typeof appointmentsQuery.data = [];
      for (let page = 1; ; page += 1) {
        const result = await appointmentsApi.workspace({ business: business!.id, client: clientId!, workflow: "planned",
          start_from: dateInTimeZone(new Date(now - 86400000).toISOString(), business!.timezone), ordering: "start_at", page, page_size: 100 });
        const active = dental ? result.results.find(item => item.visit_status === "in_progress") : undefined;
        const planned = result.results.filter(item => item.client === clientId && item.business === business!.id && Date.parse(item.end_at) >= now);
        if (active) upcoming.unshift(active);
        upcoming.push(...planned.filter(item => item.id !== active?.id));
        if (upcoming.length >= (dental ? 2 : 1) || !result.next) return upcoming.slice(0, 2);
      }
    },
  });
  const recentAppointmentsQuery = useQuery({
    queryKey: ["appointments", "client-completed", clientId, business?.id, user?.id],
    enabled: Boolean(clientId && business && hasPermission(user, business.id, "appointments", "view")),
    queryFn: () => appointmentsApi.workspace({ business: business!.id, client: clientId!, status: "completed", ordering: "-start_at", page_size: 3 }),
    refetchInterval: overviewInterval,
  });
  const tasksQuery = useQuery({
    queryKey: ["tasks", "client-workspace", clientId, business?.id, user?.id],
    queryFn: () =>
      tasksApi.listPage({
        business: business?.id,
        client_ids: String(clientId),
        page_size: RELATED_PAGE_SIZE,
        status: "active",
      }),
    enabled: Boolean(clientId && business && hasPermission(user, business.id, "tasks", "view")),
  });
  const conversationsQuery = useQuery({
    queryKey: ["inbox-conversations", "client-workspace", clientId, business?.id, user?.id],
    queryFn: () => inboxApi.listConversations({ client_ids: String(clientId) }),
    enabled: Boolean(clientId && business && hasPermission(user, business.id, "conversations", "view")),
  });

  const pageError =
    cardQuery.error ||
    appointmentsQuery.error || nextAppointmentQuery.error || recentAppointmentsQuery.error ||
    tasksQuery.error ||
    conversationsQuery.error;
  const isLoading =
    cardQuery.isLoading ||
    appointmentsQuery.isLoading ||
    nextAppointmentQuery.isLoading || recentAppointmentsQuery.isLoading ||
    tasksQuery.isLoading ||
    conversationsQuery.isLoading;
  const card = cardQuery.data;
  const client = card?.client;
  const related = useMemo(
    () => ({
      appointments: dental && (appointmentsQuery.error || !appointmentsQuery.isEnabled) ? [] : appointmentsQuery.data || card?.appointments || [],
      conversations:
        dental && (conversationsQuery.error || !conversationsQuery.isEnabled) ? [] : conversationsQuery.data?.results || card?.conversations || [],
      tasks: dental && (tasksQuery.error || !tasksQuery.isEnabled) ? [] : tasksQuery.data?.results || card?.tasks || [],
    }),
    [
      dental, appointmentsQuery.isEnabled, appointmentsQuery.error, conversationsQuery.isEnabled, conversationsQuery.error,
      tasksQuery.isEnabled, tasksQuery.error, appointmentsQuery.data,
      card,
      conversationsQuery.data,
      tasksQuery.data,
    ],
  );

  const sectionFailure = useSectionQueryFailure(cardQuery);
  if (sectionFailure) return sectionFailure;
  if (!clientId)
    return <EntityWorkspaceErrorState message={t("clients.notFoundTitle")} />;
  if (isLoading) return <EntityWorkspaceLoadingState />;
  if (pageError && (!cardQuery.data || (!dental || !!cardQuery.error) && ["authentication", "permission", "not_found"].includes(normalizeAppError(pageError).category)))
    return (
      <ErrorState error={pageError} action={<Button variant="secondary" onClick={() => { void cardQuery.refetch(); if (appointmentsQuery.isEnabled) void appointmentsQuery.refetch(); if (recentAppointmentsQuery.isEnabled) void recentAppointmentsQuery.refetch(); if (nextAppointmentQuery.isEnabled) void nextAppointmentQuery.refetch(); if (tasksQuery.isEnabled) void tasksQuery.refetch(); if (conversationsQuery.isEnabled) void conversationsQuery.refetch(); }}>{t("common.retry")}</Button>} />
    );
  if (!client || client.id !== clientId || client.business !== business?.id) {
    return (
      <EntityWorkspaceEmptyState
        title={t("clients.notFoundTitle")}
        description={t("clients.notFoundText")}
      />
    );
  }

  const canEdit = !client.is_archived && card.available_action_details?.some(action => action.id === "add_note" && action.allowed) === true;
  const canArchive = hasPermission(user, client.business, "clients", "delete");
  const preview = actions.previewMerge.data;

  return (
    <>
      {pageError && <ErrorState error={pageError} action={<Button variant="secondary" onClick={() => { void cardQuery.refetch(); if (appointmentsQuery.isEnabled) void appointmentsQuery.refetch(); if (recentAppointmentsQuery.isEnabled) void recentAppointmentsQuery.refetch(); if (nextAppointmentQuery.isEnabled) void nextAppointmentQuery.refetch(); if (tasksQuery.isEnabled) void tasksQuery.refetch(); if (conversationsQuery.isEnabled) void conversationsQuery.refetch(); }}>{t("common.retry")}</Button>} />}
      <ClientReferenceView key={`${business?.id}:${client.id}:${user?.id}`}
        editState={editState} client={client} card={{ ...card, tasks: related.tasks, conversations: related.conversations }}
        appointments={related.appointments} recentAppointments={recentAppointmentsQuery.error ? [] : recentAppointmentsQuery.data?.results ?? []}
        upcoming={nextAppointmentQuery.error ? undefined : nextAppointmentQuery.data?.[0]}
        following={nextAppointmentQuery.error ? undefined : nextAppointmentQuery.data?.[1]}
        failed={{ upcoming: !!nextAppointmentQuery.error, recent: !!recentAppointmentsQuery.error, tasks: !!tasksQuery.error }}
        taskCount={tasksQuery.data?.count} timeZone={business?.timezone || "Asia/Almaty"}
        userId={Number(user?.id)} medical={!client.is_archived && user?.capabilities?.[String(business?.id)]?.modules?.medical_records === true}
        canEdit={canEdit} canBook={!client.is_archived && hasPermission(user, business?.id, "appointments", "create")}
        onEdit={() => actions.setEditOpen(true)} onTag={() => actions.setTagOpen(true)}
        createTaskAction={hasPermission(user, business?.id, "tasks", "create") && (
          <Button variant="secondary" onClick={() => navigate(`/app/tasks?create=1&client=${client.id}`)}>{t("taskWorkspace.create")}</Button>
        )}
        archiveAction={canArchive ? {
          pending: client.is_archived ? restoreClient.isPending : actions.archiveMutation.isPending,
          onSelect: client.is_archived
            ? () => void restoreClient.restore(client)
            : () => void actions.requestArchiveClient(client),
        } : undefined}
      />

      <Modal
        title={t("clients.editTitle")}
        open={actions.editOpen && canEdit}
        onClose={closeEdit}
      >
        {actions.business?.id ? (
          <ClientForm
            businessId={actions.business.id}
            initial={client}
            onStateChange={setEditState}
            onSubmit={(payload) =>
              actions.saveClientMutation.mutateAsync(payload)
            }
            onMergeDuplicate={canArchive ? async (id) => {
              if (editState.pending || actions.previewMerge.isPending || actions.mergeClient.isPending) return;
              if (!editState.dirty || await confirmCrm(t("medical.clinical.discard"))) actions.previewMerge.mutate(id);
            } : undefined}
            onCancel={() => void closeEdit()}
            onOpenClient={(id) => {
              if (editState.pending || actions.mergeClient.isPending) return;
              void (async () => {
                if (editState.dirty && !(await confirmCrm(t("medical.clinical.discard")))) return;
                actions.previewMerge.reset();
                actions.setEditOpen(false);
                navigate(`/app/clients/${id}`);
              })();
            }}
          />
        ) : (
          <ErrorState message={t("account.businessRequired")} />
        )}
      </Modal>

      <ClientMergePreviewDialog
        preview={canArchive && canEdit && actions.editOpen && preview?.target_client_id === client.id ? preview : null}
        targetName={client.full_name}
        pending={actions.mergeClient.isPending}
        onCancel={actions.previewMerge.reset}
        onConfirm={item => actions.mergeClient.mutate(item.duplicate.id)}
      />

      <Modal
        title={t("clients.addTag")}
        open={actions.tagOpen && canEdit}
        onClose={() => actions.setTagOpen(false)}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const tagName = actions.tagDraft.trim();
            if (!tagName) return;
            actions.addTagMutation.mutate({ tagName });
          }}
        >
          <Input
            label={t("clients.tagPrompt")}
            value={actions.tagDraft}
            onChange={(event) => actions.setTagDraft(event.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => actions.setTagOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              isLoading={actions.addTagMutation.isPending}
              disabled={!actions.tagDraft.trim()}
            >
              {t("clients.addTag")}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
