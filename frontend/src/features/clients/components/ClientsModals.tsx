import { usePatientRoute } from "../../medical/PatientWorkspaceScope";
import type { UseMutationResult } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";

import type {
  ClientMergeDryRun,
  ClientMergeResult,
} from "../../../api/clients";
import type { Client, Id, Segment, Tag, TaggedObject } from "../../../types";
import { ClientForm } from "../../../components/forms/ClientForm";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ClientMergePreviewDialog } from "./ClientMergePreviewDialog";
import type { SegmentDraft, Translate } from "../types";

export function ClientsModals({
  businessId,
  createOpen,
  editing,
  mergePreview,
  mergeMutation,
  mergeDryRunMutation,
  canMerge,
  tagOpen,
  tagDraft,
  selectedClient,
  addTagMutation,
  segmentOpen,
  segmentDraft,
  tagList,
  createSegmentMutation,
  t,
  onCloseCreate,
  onCreateSubmit,
  saveError,
  onOpenClient,
  onCloseMergePreview,
  onCloseTag,
  onTagDraftChange,
  onSegmentDraftChange,
  onCloseSegment,
  protectDrafts = false,
}: {
  businessId: Id;
  saveError?: unknown;
  createOpen: boolean;
  editing?: Client;
  mergePreview: ClientMergeDryRun | null;
  canMerge: boolean;
  mergeMutation: UseMutationResult<
    ClientMergeResult,
    Error,
    { targetId: number; duplicateId: number }
  >;
  mergeDryRunMutation: UseMutationResult<
    ClientMergeDryRun,
    Error,
    { targetId: number; duplicateId: number }
  >;
  tagOpen: boolean;
  tagDraft: string;
  selectedClient: Client | null;
  addTagMutation: UseMutationResult<
    TaggedObject,
    Error,
    { clientId: Id; tagName: string }
  >;
  segmentOpen: boolean;
  segmentDraft: SegmentDraft;
  tagList: Tag[];
  createSegmentMutation: UseMutationResult<Segment, Error, void>;
  t: Translate;
  onCloseCreate: () => void;
  onCreateSubmit: (payload: Partial<Client>) => Promise<Client>;
  onOpenClient: (id: number) => void;
  onCloseMergePreview: () => void;
  onCloseTag: () => void;
  onTagDraftChange: (value: string) => void;
  onSegmentDraftChange: (value: SegmentDraft) => void;
  onCloseSegment: () => void;
  protectDrafts?: boolean;
}) {
  const confirm = useActionConfirm();
  const confirming = useRef(false);
  const [formState, setFormState] = useState({ dirty: false, pending: false });
  const dirty = protectDrafts && ((createOpen && formState.dirty) || (tagOpen && Boolean(tagDraft.trim())));
  const pending = protectDrafts && ((createOpen && formState.pending) || (tagOpen && addTagMutation.isPending));
  async function attempt(action: () => void) {
    if (pending || confirming.current) return;
    if (dirty) {
      confirming.current = true;
      const result = await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning" });
      confirming.current = false;
      if (!result.confirmed) return;
    }
    action();
  }
  const patientPath = usePatientRoute();
  return (
    <>
      {dirty || pending ? <DraftGuard dirty={dirty} pending={pending} /> : null}
      <Modal
        title={editing ? t("clients.editTitle") : t("clients.create")}
        open={createOpen}
        onClose={() => void attempt(onCloseCreate)}
      >
        <ClientForm
          submitError={saveError}
          businessId={businessId}
          initial={editing}
          compactCreate={!editing && patientPath("/app/clients") === "/app/patients"}
          onCancel={() => void attempt(onCloseCreate)}
          onStateChange={protectDrafts ? setFormState : undefined}
          onSubmit={onCreateSubmit}
          onOpenClient={id => void attempt(() => onOpenClient(id))}
          onMergeDuplicate={canMerge && editing ? duplicateId => void attempt(() =>
            mergeDryRunMutation.mutate({ targetId: editing.id, duplicateId })) : undefined}
        />
      </Modal>

      <ClientMergePreviewDialog
        preview={canMerge ? mergePreview : null}
        targetName={editing?.full_name ?? ""}
        pending={mergeMutation.isPending}
        onCancel={onCloseMergePreview}
        onConfirm={preview => mergeMutation.mutate({ targetId: preview.target_client_id, duplicateId: preview.duplicate.id })}
      />

      <Modal title={t("clients.addTag")} open={tagOpen} onClose={() => void attempt(onCloseTag)}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            const tagName = tagDraft.trim();
            if (!selectedClient || !tagName || addTagMutation.isPending) return;
            addTagMutation.mutate({ clientId: selectedClient.id, tagName });
          }}
        >
          <Input
            label={t("clients.tagPrompt")}
            value={tagDraft}
            disabled={protectDrafts && addTagMutation.isPending}
            onChange={(event) => onTagDraftChange(event.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={pending} onClick={() => void attempt(onCloseTag)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              isLoading={addTagMutation.isPending}
              disabled={!tagDraft.trim()}
            >
              {t("clients.addTag")}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        title={t("clients.createSegment")}
        open={segmentOpen}
        onClose={onCloseSegment}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            createSegmentMutation.mutate();
          }}
        >
          <Input
            label={t("clients.segmentName")}
            value={segmentDraft.name}
            onChange={(event) =>
              onSegmentDraftChange({
                ...segmentDraft,
                name: event.target.value,
              })
            }
            required
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={t("clients.field")}
              value={segmentDraft.field}
              onChange={(event) =>
                onSegmentDraftChange({
                  ...segmentDraft,
                  field: event.target.value as SegmentDraft["field"],
                })
              }
              options={[
                { value: "source", label: t("clients.source") },
                { value: "tag", label: t("clients.tag") },
                { value: "full_name", label: t("clients.name") },
                { value: "phone", label: t("clients.phone") },
                { value: "email", label: "Email" },
                { value: "notes", label: t("clients.notes") },
              ]}
            />
            <Select
              label={t("clients.condition")}
              value={segmentDraft.operator}
              onChange={(event) =>
                onSegmentDraftChange({
                  ...segmentDraft,
                  operator: event.target.value as SegmentDraft["operator"],
                })
              }
              options={[
                { value: "equals", label: t("clients.equals") },
                { value: "contains", label: t("clients.contains") },
                { value: "in", label: t("clients.inList") },
                { value: "is_empty", label: t("clients.isEmpty") },
                { value: "not_empty", label: t("clients.notEmpty") },
              ]}
            />
          </div>
          {segmentDraft.field === "tag" ? (
            <Select
              label={t("clients.value")}
              value={segmentDraft.value}
              onChange={(event) =>
                onSegmentDraftChange({
                  ...segmentDraft,
                  value: event.target.value,
                })
              }
              options={[
                { value: "", label: t("clients.selectTag") },
                ...tagList.map((tag) => ({
                  value: String(tag.id),
                  label: tag.name,
                })),
              ]}
            />
          ) : (
            <Input
              label={t("clients.value")}
              value={segmentDraft.value}
              onChange={(event) =>
                onSegmentDraftChange({
                  ...segmentDraft,
                  value: event.target.value,
                })
              }
            />
          )}
          <Button
            type="submit"
            isLoading={createSegmentMutation.isPending}
            disabled={!segmentDraft.name}
          >
            {t("clients.saveSegment")}
          </Button>
        </form>
      </Modal>
    </>
  );
}
