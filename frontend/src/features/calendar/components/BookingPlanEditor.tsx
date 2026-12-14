import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useId, useRef, useState, type ComponentProps } from "react";
import { normalizeAppError } from "../../../api/appError";
import { branchesApi } from "../../../api/branches";
import { teamApi } from "../../../api/team";
import { visitPlansApi, type PlanStep, type VisitPlan } from "../../../api/visitPlans";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { refreshAppointmentQueries } from "../../../lib/appointmentCache";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import { useAuth } from "../../auth/AuthProvider";
import { PlanEditor } from "../PlanEditor";
import { useCalendarCatalog } from "../useCalendarCatalog";

type Selection = { plan: VisitPlan };
export type PlanEdit = Selection | "create";

export function BookingPlanEditor({ business, client, patient, edit, close, timezone }: {
  business: number; client: number; patient: string; timezone: string; edit: PlanEdit;
  close: (saved?: boolean) => void;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const formId = useId();
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const saved = useRef(false);
  const busy = useRef(false);
  const attempt = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const create = edit === "create";
  const [editing, setEditing] = useState(create);
  const plan = create ? undefined : edit.plan;
  const [step, setStep] = useState<PlanStep>();
  const catalog = useCalendarCatalog(editing ? business : undefined, user?.id, false, false);
  const branches = useQuery({ queryKey: ["branches", business, user?.id], queryFn: () => branchesApi.listAll({ business }), enabled: editing });
  const members = useQuery({ queryKey: ["team-members", "appointment", business, user?.id], queryFn: () => teamApi.allMembers(business),
    enabled: editing && hasPermission(user, business, "team", "view") });
  const options = [{ id: user!.id, name: user!.full_name || user!.email },
    ...(members.data || []).filter(row => row.is_active && row.user.id !== user!.id)
      .map(row => ({ id: row.user.id, name: row.user.full_name || row.user.email }))];
  const failure = catalog.services.error || catalog.resources.error || branches.error || members.error;
  const cancel = async () => {
    if (busy.current) return;
    if (dirty && !(await confirm({ title: t("taskWorkspace.discardTitle"),
      description: t("actions.discardDescription"), cancelLabel: t("booking.stay"),
      confirmLabel: t("taskWorkspace.discard"), tone: "warning" })).confirmed) return;
    close();
  };
  const save: ComponentProps<typeof PlanEditor>["onSave"] = async values => {
    if (busy.current || !values.steps.length || values.steps.some(item => !item.service)) return;
    const payload = { business, client, responsible_user: values.responsible_user, steps: values.steps };
    const revision = { expected_revision: plan?.revision, consent: values.consent, reason: values.reason,
      ...(step ? { changes: [{ ...values.steps[0], id: step.id }] } : { add: values.steps }) };
    const fingerprint = JSON.stringify([business, user?.id, client, plan?.id, plan ? revision : payload]);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (plan) await visitPlansApi.command(business, plan.id, "revise", revision, attempt.current.key);
      else await visitPlansApi.create(payload, attempt.current.key);
      saved.current = true;
      await cache.invalidateQueries({ queryKey: ["visit-plans"] });
      await refreshAppointmentQueries(cache);
      close(true);
    } catch (cause) {
      if (normalizeAppError(cause).status === 400) attempt.current = undefined;
      setError(cause);
    } finally {
      busy.current = saved.current;
      setPending(false);
    }
  };
  const mutable = plan?.can_change && !plan.is_archived && !plan.terminated_at;
  return <Modal open className="bp-sheet" title={plan ? `${t("plans.plan")} №${plan.id}` : t("medical.booking.plan.new")}
    fitVisualViewport backdropClassName="p-3" onClose={() => void cancel()} closeOnBackdrop={false}
    footer={<div className="flex flex-wrap items-center justify-between gap-1.5">
      <Button type="button" variant="secondary" disabled={pending} onClick={() => void cancel()}>
        {t(editing ? "booking.cancelEntry" : "common.close")}
      </Button>
      <div ref={setFooter} className="ml-auto min-w-0 max-w-full empty:hidden" />
    </div>}>
    <DraftGuard dirty={dirty} pending={pending} saved={saved} />
    {plan && !editing ? <div className="space-y-3">
      <strong>{plan.client_name}</strong>
      {plan.responsible_user_name && <p>{t("appointment.responsible")} · {plan.responsible_user_name}</p>}
      {plan.steps.map((row, index) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-2">
        <span>{index + 1}. {row.service_name}
          {row.start_at && <small className="block text-platforma-subtle">{new Intl.DateTimeFormat(language, {
            timeZone: timezone, dateStyle: "medium", timeStyle: "short",
          }).format(new Date(row.start_at))}</small>}
        </span>
        {row.appointment ? <a className="platforma-focus-ring text-brand-700 underline" href={`/app/appointments/${row.appointment}`}
          target="_blank" rel="noopener noreferrer">{t("plans.openAppointment")} №{row.appointment}</a>
          : row.removed_at ? t("plans.removed") : mutable && <Button size="sm" variant="secondary"
            onClick={() => { setStep(row); setEditing(true); }}>{t("plans.editStep")}</Button>}
      </div>)}
      {mutable && <Button variant="secondary" onClick={() => setEditing(true)}>{t("plans.addStep")}</Button>}
      <a className="platforma-focus-ring flex items-center gap-2 text-brand-700 underline" target="_blank" rel="noopener noreferrer"
        href={`/app/appointments?view=plans&client=${client}&plan=${plan.id}`}>{t("medical.booking.plan.details")}<ExternalLink size={15} aria-hidden /></a>
      <a className="platforma-focus-ring flex items-center gap-2 text-brand-700 underline" target="_blank" rel="noopener noreferrer"
        href={`/app/appointments?view=plans&client=${client}`}>{t("medical.booking.plan.full")}<ExternalLink size={15} aria-hidden /></a>
    </div> : failure ? <ErrorState inFlow error={failure} onReadRetry={() => {
      void catalog.services.refetch(); void catalog.resources.refetch(); void branches.refetch();
      if (members.isEnabled) void members.refetch();
    }} /> : catalog.services.isPending || catalog.resources.isPending || branches.isPending || members.isLoading ? <LoadingState /> :
      <div className="space-y-3" onChangeCapture={() => setDirty(true)}>
        <p className="text-sm text-platforma-subtle">{t("medical.booking.plan.separate")}</p>
        {!!error && <ErrorState inFlow error={error} />}
        <PlanEditor booking={{ patient, formId, footer, onDirty: () => setDirty(true) }} businessId={business} clientId={client} services={catalog.services.data || []}
          resources={catalog.resources.data || []} branches={branches.data || []} members={options} pending={pending}
          initial={step && { service: step.service, resource: step.resource, branch: step.branch, responsible_user: step.responsible_user }}
          revision={plan?.revision} onSave={save} />
      </div>}
  </Modal>;
}
