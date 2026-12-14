import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight, FlaskConical, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { medicalAllergyProbes, type AllergyProbeInput } from "../../api/medicalAllergyProbes";
import { useAuth } from "../../features/auth/AuthProvider";
import { todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Id } from "../../types";
import { useActionConfirm } from "../actions/ActionConfirmProvider";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { ErrorState } from "../ui/StateViews";
import { AllergyProbeEditor } from "./AllergyProbeEditor";

type Props = {
  businessId: Id; branchId: Id; timeZone: string; disabled?: boolean;
  renderTrigger?: (options: { open: () => void; latest?: string; disabled: boolean; available: boolean }) => React.ReactNode;
} & (
  { appointmentId: Id; clientId: Id; draft?: never; onDraft?: never }
  | { appointmentId?: never; clientId?: Id; draft?: AllergyProbeInput; onDraft: (value?: AllergyProbeInput) => void }
);

export function BookingAllergyProbes(props: Props) {
  const { user } = useAuth();
  if (!user?.capabilities?.[String(props.businessId)]?.medical_workspace?.record_registry) return null;
  if (!props.clientId && !hasPermission(user, props.businessId, "medical_records", "create")) return null;
  return <PatientProbes {...props} userId={user.id}
    key={[user.id, props.businessId, props.branchId, props.clientId, props.appointmentId].join("-")} />;
}

function PatientProbes({ businessId, branchId, timeZone, userId, clientId, appointmentId, draft, onDraft, disabled, renderTrigger }: Props & { userId: Id }) {
  const { t, language } = useI18n();
  const confirm = useActionConfirm();
  const formId = useId();
  const [open, setOpen] = useState(false);
  // The revision belongs to the form the user opened, even after a background refresh.
  const [editing, setEditing] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ body: string; key: string } | null>(null);
  const writing = useRef(false);
  const history = useInfiniteQuery({
    queryKey: ["booking-allergy-probes", userId, businessId, branchId, clientId, appointmentId],
    enabled: !!clientId, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) => medicalAllergyProbes.history({
      business_id: businessId, branch_id: branchId, client_id: clientId!, appointment_id: appointmentId,
    }, pageParam, signal),
    getNextPageParam: page => page.next_before ?? undefined,
  });
  const head = history.data?.pages[0];
  if (history.error && [401, 403, 404].includes(normalizeAppError(history.error).status || 0)) return null;
  const canAdd = !clientId || !!head?.can_add;
  const entries = history.data?.pages.flatMap(page => page.profile_required ? [] : page.entries) ?? [];
  const revision = head && !head.profile_required ? head.revision : 0;
  const latest = entries[0];
  const format = (date: string) => new Intl.DateTimeFormat(language, {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC",
  }).format(new Date(date));
  const summary = draft ? t("medical.booking.probe.draft") : history.isLoading ? t("common.loading")
    : history.error ? t("common.retry") : head?.profile_required ? t("medical.booking.probe.noCard")
    : latest ? format(latest.tested_on) : t(canAdd ? "medical.booking.probe.add" : "medical.booking.probe.empty");
  const editingNow = editing !== null && canAdd;

  async function close() {
    if (writing.current) return;
    if (dirty && !(await confirm({ title: t("medical.booking.probe.discard"),
      confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("booking.stay"), tone: "brand" })).confirmed) return;
    setDirty(false);
    setEditing(null);
    setError("");
    setOpen(false);
  }

  async function save(probe: AllergyProbeInput) {
    if (writing.current || !canAdd) return;
    if (onDraft) {
      onDraft(probe);
      setOpen(false);
      setDirty(false);
      setEditing(null);
      return;
    }
    writing.current = true;
    setPending(true);
    setError("");
    try {
      const body = JSON.stringify(probe);
      if (request.current?.body !== body) request.current = { body, key: crypto.randomUUID() };
      await medicalAllergyProbes.add({ business_id: businessId, branch_id: branchId, client_id: clientId,
        appointment_id: appointmentId }, probe, request.current.key);
      request.current = null;
      setEditing(null);
      setDirty(false);
      await history.refetch();
    } catch (failure) {
      const parsed = normalizeAppError(failure);
      if (parsed.status === 409 || parsed.fieldErrors.expected_revision) {
        setError(t("medical.booking.probe.conflict"));
        await history.refetch();
      } else if (parsed.status === 403 || parsed.status === 404) {
        await history.refetch();
      } else setError(t("medical.booking.probe.failed"));
    } finally {
      writing.current = false;
      setPending(false);
    }
  }

  function openProbes() {
    setEditing(canAdd && !history.error && (draft || !latest) ? draft?.expected_revision ?? revision : null);
    setError("");
    setOpen(true);
  }

  return <>
    {renderTrigger ? renderTrigger({
      open: openProbes, latest: latest?.tested_on, disabled: !!disabled || history.isLoading,
      available: !!latest || canAdd || !!history.error,
    }) : <button type="button" data-testid="booking-allergy-probes" aria-haspopup="dialog" disabled={disabled || history.isLoading}
      title={summary} data-detail={!!(latest || draft || history.error || head?.profile_required)}
      className="flex min-h-11 w-full items-center gap-2 rounded-control border border-platforma-border bg-surface px-3 py-2 text-left text-sm hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-brand-700"
      onClick={openProbes}>
      <FlaskConical size={17} className="shrink-0 text-brand-700" aria-hidden />
      <span className="font-semibold">{t("medical.booking.probe.title")}</span>
      <span className="ml-auto text-right text-xs text-platforma-subtle">{summary}</span>
      <ChevronRight size={16} aria-hidden className="shrink-0" />
    </button>}
    <Modal title={t("medical.booking.probe.title")} open={open} onClose={() => void close()} closeOnBackdrop={false}
      size="md" fitVisualViewport footer={<div className="flex w-full flex-wrap items-center justify-end gap-2 max-sm:[&_button]:min-h-11">
        {draft && <Button type="button" variant="ghost" className="mr-auto" onClick={async () => {
          if ((await confirm({ title: t("medical.booking.probe.removeDraft"), confirmLabel: t("common.clear"),
            cancelLabel: t("booking.stay"), tone: "brand" })).confirmed) {
            onDraft?.(undefined); setDirty(false); setEditing(null); setOpen(false);
          }
        }}>{t("common.clear")}</Button>}
        <Button type="button" variant="secondary" disabled={pending} onClick={() => void close()}>
          {t(editingNow ? "common.cancel" : "common.close")}
        </Button>
        {editingNow ? <Button type="submit" form={formId} isLoading={pending}
          disabled={!!history.error || editing !== revision} data-testid="allergy-probe-save">
          {t(onDraft ? "medical.booking.probe.apply" : "common.save")}
        </Button> : canAdd && !history.error && <Button type="button" disabled={pending} onClick={() => setEditing(revision)}>
          <Plus size={16} aria-hidden />{t("medical.booking.probe.add")}
        </Button>}
      </div>}>
      <div className="min-w-0 space-y-3" data-testid="booking-probes-panel">
        {history.error ? <ErrorState error={history.error} onReadRetry={() => history.refetch()} retrying={history.isFetching} />
          : head?.profile_required ? <p>{t("medical.booking.probe.prepareCard")}</p>
          : !latest && !editingNow ? <p>{t("medical.booking.probe.empty")}</p> : null}
        {editingNow && <>
          <p className="text-sm text-platforma-subtle">{t(onDraft ? "medical.booking.probe.withBooking" : "medical.booking.probe.append")}</p>
          <AllergyProbeEditor initial={draft} today={todayInTimeZone(timeZone)} revision={editing!} formId={formId}
            pending={pending} onDirty={() => { setDirty(true); setError(""); }} onSubmit={save} />
          {editing !== revision ? <div role="alert" className="space-y-2">
            <p>{t("medical.booking.probe.conflict")}</p>
            <Button type="button" variant="secondary" onClick={() => { setEditing(revision); setError(""); }}>
              {t("medical.booking.probe.reviewed")}
            </Button>
          </div> : error && <p role="alert">{error}</p>}
        </>}
        {latest && !history.error && <section className="divide-y divide-platforma-border" aria-label={t("medical.booking.probe.history")}>
          <h3 className="pb-2 font-semibold">{t("medical.booking.probe.history")}</h3>
          {entries.map(entry => <article key={entry.revision} className="space-y-2 py-3 text-sm">
            <header className="flex flex-wrap items-baseline justify-between gap-1">
              <strong>{format(entry.tested_on)}</strong><span>{t(`medical.booking.probe.${entry.source}`)}</span>
            </header>
            <dl className="space-y-1.5">{entry.results.map(item => <div key={item.substance} className="flex justify-between gap-2">
              <dt className="min-w-0 break-words">{item.substance}</dt>
              <dd className="text-right font-medium">{t(`medical.booking.probe.${item.result}`)}</dd>
            </div>)}</dl>
            {entry.notes && <p className="whitespace-pre-line break-words">{entry.notes}</p>}
            <p className="break-words text-xs text-platforma-subtle">{t("medical.booking.probe.entered")} {new Date(entry.created_at).toLocaleString(language,
              { timeZone, dateStyle: "short", timeStyle: "short" })} · {entry.author}</p>
          </article>)}
          {history.hasNextPage && <Button type="button" variant="secondary" isLoading={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}>{t("medical.booking.probe.older")}</Button>}
        </section>}
      </div>
    </Modal>
  </>;
}
