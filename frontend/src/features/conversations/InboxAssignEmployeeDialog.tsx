import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { inboxApi, type InboxConversation } from "../../api/inbox";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";

export function InboxAssignEmployeeDialog({ conversation, actorId, onClose, onAssigned }: {
  conversation: InboxConversation;
  actorId: number;
  onClose: () => void;
  onAssigned: () => Promise<unknown>;
}) {
  const { t } = useI18n();
  const [selection, setSelection] = useState(String(conversation.assigned_to || ""));
  const candidates = useQuery({
    queryKey: ["inbox-assignment-options", conversation.business, conversation.id, actorId],
    queryFn: ({ signal }) => inboxApi.assignmentOptions(conversation.id, signal),
    retry: false,
    gcTime: 0,
  });
  const assignment = useMutation({
    mutationFn: (userId: number) => inboxApi.assignEmployee(conversation.id, userId),
    onSuccess: async () => {
      onClose();
      await onAssigned();
    },
    onError: () => { void candidates.refetch({ cancelRefetch: false }); },
  });
  const valid = candidates.isSuccess && !candidates.isFetching &&
    candidates.data.some(candidate => String(candidate.id) === selection) &&
    selection !== String(conversation.assigned_to || "");

  return <Modal open title={t("conversations.assignEmployee")} onClose={() => { if (!assignment.isPending) onClose(); }}>
    {candidates.isPending ? <LoadingState /> : candidates.isError ? <ErrorState inFlow error={candidates.error}
      onReadRetry={() => candidates.refetch({ cancelRefetch: false })} retrying={candidates.isFetching} /> : candidates.data.length === 0
      ? <EmptyState title={t("common.noResults")} /> : <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (valid && !assignment.isPending) assignment.mutate(Number(selection));
      }}>
        <Select label={t("taskWorkspace.assignee")} value={selection} onChange={event => setSelection(event.target.value)}
          disabled={assignment.isPending || candidates.isFetching}
          options={[{ value: "", label: t("common.select") }, ...candidates.data.map(employee => ({ value: employee.id, label: employee.name }))]} />
        {assignment.error && <ErrorState inFlow error={assignment.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={assignment.isPending} onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!valid} isLoading={assignment.isPending}>{t("conversations.assign")}</Button>
        </div>
      </form>}
  </Modal>;
}
