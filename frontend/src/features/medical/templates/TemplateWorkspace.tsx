import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { normalizeAppError } from "../../../api/appError";
import { medicalTemplatesApi as api, commonTemplatesApi, type TemplateAccess, type TemplateRow, type CatalogSearch, type TemplateService, type CatalogBranch } from "../../../api/medicalTemplates";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { appErrorNoticeTone, StatusNotice } from "../../../components/ui/StatusNotice";
import { useI18n } from "../../../lib/i18n";
import { SettingsTabs } from "../../settings/components/SettingsLayout";
import type { RoleDraftState } from "../roles/MedicalRoleCommand";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import { TemplateEditor } from "./TemplateEditor";
import { TemplateLibrary } from "./TemplateLibrary";
import { TemplateDetail } from "./TemplateDetail";
import { TemplateSearch } from "./TemplateSearch";
import { TemplateAvailabilityDetail } from "./TemplateAvailability";
import { TemplateReviewDetail } from "./TemplateReview";
import { DocumentRuleWorkspace } from "./DocumentRuleWorkspace";

const modes = {
  library: "medical.catalog.library", common: "medical.templates.common", personal: "medical.templates.personal",
  archive: "medical.catalog.archive", reviews: "medical.templates.queue", availability: "medical.templates.availability", rules: "medical.rules.title",
};
type Mode = keyof typeof modes;
function ownerMode(mode: Mode) { return mode === "library" || mode === "common"; }
type Activity = "all" | "active" | "inactive";
type Filters = CatalogSearch & { service?: TemplateService };

function listRows(mode: Mode, shared: boolean, id: number, before: number | undefined, signal: AbortSignal,
  { review_state = "all", service, branch_id, ...filters }: Filters, activity: Activity) {
  if (mode === "availability") return api.managed(id, before, signal, { ...filters, activity });
  if (mode === "reviews") return api.pending(id, before, signal);
  if (mode === "common" && !shared) return api.approved(id, before, signal, { ...filters, branch_id, scope: "common", catalog: true });
  if (mode === "common" || mode === "archive") return commonTemplatesApi.list(id, before, signal,
    { ...filters, branch_id, review_state, activity: mode === "archive" ? "inactive" : "active" });
  return api.list(id, before, signal, { ...filters, branch_id, review_state });
}

export function TemplateWorkspace({ businessId, active, onDraft, mode = "personal" }: {
  businessId: number; active: boolean; onDraft: (state: RoleDraftState) => void; mode?: Mode;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" });
  const { search, pathname, hash } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const reference = params.get("templateRef");
  params.delete("templateRef");
  const tabSearch = params.toString();
  const [access, setAccess] = useState<TemplateAccess | null>(null);
  const [commonAccess, setCommonAccess] = useState<TemplateAccess | null>(null);
  const [rows, setRows] = useState<TemplateRow[]>([]);
  const [branches, setBranches] = useState<CatalogBranch[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [activity, setActivity] = useState<Activity>("all");
  const [filters, setFilters] = useState<Filters>({});
  const appliedFilters = useRef<Filters>({});
  const [dialog, setDialog] = useState<"create" | TemplateRow | null>(null);
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const request = useRef<AbortController | null>(null);
  const focusReturn = useRef("medical-template-create");
  const restoreFocus = useRef(false);
  const commonManager = useRef(false);
  const denied = useCallback((cause: unknown) => {
    setRows([]); setAccess(null); setCommonAccess(null); setDialog(null); setCursor(null); setError(cause);
    appliedFilters.current = {}; setFilters({}); setBranches([]); commonManager.current = false;
    guard.current = { dirty: false, pending: false }; onDraft(guard.current);
  }, [onDraft]);
  const changeMode = useCallback((next: Mode) => {
    if (mode === next || guard.current.pending) return;
    const params = new URLSearchParams(tabSearch);
    if (next === "personal") params.delete("templates"); else params.set("templates", next);
    void navigate({ pathname, search: params.toString(), hash }, { replace: true, preventScrollReset: true });
  }, [mode, tabSearch, pathname, hash, navigate]);
  const load = useCallback(async (before?: number) => {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    const { signal } = controller;
    setLoading(true); setError(null);
    try {
      const permissions = await api.access(businessId, signal);
      if (signal.aborted) return;
      let shared: TemplateAccess | null = null;
      if (permissions.kind === "head") {
        try { shared = await commonTemplatesApi.access(businessId, signal); }
        catch (cause) { if (!medicalRoleDenied(cause)) throw cause; }
      }
      if (signal.aborted) return;
      if (commonManager.current !== !!shared) {
        commonManager.current = !!shared;
        setRows([]); setCursor(null); setBranches([]); before = undefined;
      }
      setCommonAccess(shared); setAccess(permissions);
      if (permissions.kind === "owner" && !ownerMode(mode)) { changeMode("library"); return; }
      if ((mode === "archive" && !shared) || (["reviews", "availability", "rules"].includes(mode) &&
        (!permissions.actions.approve || permissions.kind !== "head"))) { changeMode("personal"); return; }
      if (mode === "library" || mode === "rules") return;
      const page = await listRows(mode, !!shared, businessId, before, signal, appliedFilters.current, activity);
      if (signal.aborted) return;
      const items = page.results.map(row => ({ ...row, created_at: "created_at" in row ? row.created_at : row.submitted_at }));
      if ("branches" in page && page.branches) setBranches(page.branches);
      setRows(previous => before ? [...previous, ...items] : items); setCursor(page.next_before_id);
    } catch (cause) {
      if (!signal.aborted) { if (medicalRoleDenied(cause)) denied(cause); else setError(cause); }
    } finally { if (!signal.aborted) setLoading(false); }
  }, [businessId, denied, mode, activity, changeMode]);
  useEffect(() => {
    if (active && !guard.current.dirty && !guard.current.pending) {
      setRows([]); setCursor(null); setDialog(null); void load();
    }
    return () => request.current?.abort();
  }, [active, attempt, load]);
  useEffect(() => {
    if (!loading && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) {
        const origin = document.getElementById(focusReturn.current);
        const tab = document.querySelector<HTMLElement>('[data-testid="medical-template-workspace"] [aria-pressed="true"]');
        (origin ?? tab)?.focus();
      }
    }
  }, [loading]);
  async function close() {
    if (guard.current.pending || (guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    guard.current = { dirty: false, pending: false }; onDraft(guard.current); setDialog(null);
  }
  function refresh(value: Filters) {
    appliedFilters.current = value; setFilters(value); setLoading(true); setAttempt(previous => previous + 1);
  }
  function saved() {
    guard.current = { dirty: false, pending: false }; onDraft(guard.current); setDialog(null);
    restoreFocus.current = true; refresh(mode === "availability" ? filters : {});
  }
  function open(value: "create" | TemplateRow) {
    focusReturn.current = value === "create" ? "medical-template-create" : `medical-template-${value.template_id}`;
    setDialog(value);
  }
  const shared = mode === "common" || mode === "archive";
  const draftApi = shared ? commonTemplatesApi : api;
  const draftAccess = shared ? commonAccess : access;
  const readOnly = shared && !commonAccess;
  const createLabel = shared ? "medical.templates.commonCreate" : "medical.templates.create";
  const manager = access?.kind === "head" && access.actions.approve;
  const owner = access?.kind === "owner";
  const tabs = (Object.keys(modes) as Mode[]).filter(value => owner ? ownerMode(value) : value === "archive" ? !!commonAccess :
    ["reviews", "availability", "rules"].includes(value) ? manager : true);
  const control = { guard, onDraft, onSaved: saved, onDenied: denied, inlineErrors: true };
  const lostAccess = medicalRoleDenied(error) ? normalizeAppError(error) : null;
  const filtering = Object.values(filters).some(Boolean) || (mode === "availability" && activity !== "all");
  const empty = mode === "reviews" ? "medical.templates.queueEmpty" : filtering ? "medical.templates.noMatches" :
    mode === "availability" ? "medical.templates.managedEmpty" : mode === "archive" ? "medical.catalog.archiveEmpty" :
    readOnly ? "medical.catalog.activeClinicEmpty" : shared ? "medical.templates.commonEmpty" : "medical.templates.empty";
  if (!active && !access) return null;
  if (owner && !ownerMode(mode) && !error) return <LoadingState />;
  return <div className="space-y-4" data-testid="medical-template-workspace">
    {access ? <SettingsTabs value={mode} label={t("medical.catalog.scope")} items={tabs.map(value => ({ value, label: t(modes[value]) }))} onChange={changeMode} /> : null}
    {lostAccess ? <StatusNotice role="alert" tone={appErrorNoticeTone(lostAccess)} title={t("fallback.permission.title")}
      description={t(lostAccess.messageKey)} action={<Button variant="secondary" onClick={() => void load()}>{t("medical.clinical.reload")}</Button>} /> :
      error ? <ErrorState error={error} inFlow action={<Button variant="secondary" onClick={() => void load()}>{t("common.retry")}</Button>} /> : null}
    {!access ? loading ? <LoadingState /> : null : mode === "rules" ? manager && <DocumentRuleWorkspace businessId={businessId} control={control} /> :
      mode === "library" ? <TemplateLibrary businessId={businessId} canCreate={access.actions.create} canCreateCommon={!!commonAccess?.actions.create}
        reference={reference} onReference={next => {
          const params = new URLSearchParams(tabSearch);
          if (next) params.set("templateRef", next);
          void navigate({ pathname, search: params.toString(), hash }, { replace: true, preventScrollReset: true });
        }}
        control={control} onCreated={target => { appliedFilters.current = {}; setFilters({}); changeMode(target); }} /> : <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="min-w-0 basis-56 flex-1 text-sm text-platforma-subtle" role="status">{t(readOnly ? "medical.catalog.viewOnly" : "medical.templates.draftStatus")}</p>
      <div className="flex flex-wrap gap-2">
        {(mode === "personal" || mode === "common") && draftAccess?.actions.create ? <Button id="medical-template-create" data-focus-return-id="medical-template-create" onClick={() => open("create")}>{t(createLabel)}</Button> : null}
        <Button variant="secondary" disabled={loading} onClick={() => refresh(filters)}>{t("medical.clinical.reload")}</Button>
      </div>
    </div>
    {mode !== "reviews" ? <TemplateSearch value={filters} disabled={loading} businessId={owner ? undefined : businessId} onDenied={denied}
      branches={mode === "availability" ? undefined : branches}
      review={mode !== "availability" && !readOnly} onApply={refresh} /> : null}
    {mode === "availability" ? <Select label={t("medical.templates.availability")} value={activity} disabled={loading}
      options={(["all", "active", "inactive"] as const).map(value => ({ value, label: t(value === "all" ? "medical.templates.allStatuses" : `medical.templates.${value}`) }))}
      onChange={event => { if (event.target.value !== activity) setActivity(event.target.value as Activity); }} /> : null}
    <ul className="divide-y divide-platforma-border border-t border-platforma-border">{rows.map(row => <li key={row.template_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 basis-full break-words sm:flex-1"><p className="font-semibold">{row.title}</p>
        <p className="text-sm text-platforma-subtle">{[t("medical.templates.version", { revision: row.revision }), row.metadata?.language?.toUpperCase(),
          row.metadata?.category, row.metadata?.specialty, row.metadata?.services.map(item => item.name).join(", ")].filter(Boolean).join(" · ")}</p>
        {row.scope ? <p className="text-sm text-platforma-subtle">{[
          t(row.scope === "common" ? "medical.catalog.clinicScope" : "medical.catalog.personalScope"),
          row.by_me ? t("medical.catalog.mine") : row.author_name ? t("medical.catalog.author", { name: row.author_name }) : t("medical.clinical.authorUnknown"),
          date.format(new Date(row.created_at)),
        ].join(" · ")}</p> : null}
      </div>
      {mode === "availability" && row.availability ? <p className="text-sm">{t(row.availability.is_active ? "medical.templates.active" : "medical.templates.inactive")}</p> :
        mode !== "reviews" ? <div className="text-sm">
          <p>{t(`medical.templates.state.${row.review?.state ?? "draft"}`)}</p>
          {row.available_revision && row.revision !== row.available_revision ? <p className="text-brand-700">
            {t("medical.catalog.available", { revision: row.available_revision })}</p> : null}
          {row.availability?.is_active === false ? <p className="text-platforma-subtle">{t(mode === "archive" ? "medical.catalog.archived" : "medical.templates.inactive")}</p> : null}
        </div> : null}
      <Button id={`medical-template-${row.template_id}`} data-focus-return-id={`medical-template-${row.template_id}`}
        variant="secondary" disabled={loading} onClick={() => open(row)}>{t("medical.templates.open")}</Button>
    </li>)}</ul>
    {loading ? <LoadingState /> : !error && !rows.length ? <p className="text-sm text-platforma-subtle">{t(empty)}</p> : null}
    {cursor && !error ? <Button variant="secondary" disabled={loading} onClick={() => void load(cursor)}>{t("medical.templates.more")}</Button> : null}
    <Modal open={dialog !== null} onClose={close} closeOnBackdrop={false} size="lg" focusReturnId={focusReturn.current}
      className="sm:has-[[data-template-editor]]:max-h-[96dvh] sm:has-[[data-template-editor]]:max-w-[88rem]" fitVisualViewport
      title={t(dialog === "create" ? createLabel : "medical.templates.open")}>
      {dialog === "create" ? <TemplateEditor api={draftApi} businessId={businessId} version={null} control={control} /> : dialog ?
        mode === "availability" ? <TemplateAvailabilityDetail businessId={businessId} row={dialog} control={control} /> :
        mode === "reviews" ? <TemplateReviewDetail businessId={businessId} versionId={dialog.version_id} control={control} /> :
        <TemplateDetail api={draftApi} businessId={businessId} row={dialog} readOnly={readOnly} archived={mode === "archive"}
          canManage={shared && !!commonAccess?.actions.approve} canCreate={!!draftAccess?.actions.create} canUpdate={!!draftAccess?.actions.update} control={control} /> : null}
    </Modal>
    </>}
  </div>;
}
