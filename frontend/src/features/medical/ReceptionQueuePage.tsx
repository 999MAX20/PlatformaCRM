import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { SectionForbidden } from "../../app/routeGuards";
import { useQuery } from "@tanstack/react-query";
import { appointmentsApi } from "../../api/appointments";
import { calendarText } from "../../components/ui/calendarText";
import { Input } from "../../components/ui/Input";
import { Tabs } from "../../components/ui/Tabs";
import { hasPermission } from "../../lib/permissions";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { nextRecordDay } from "../calendar/recordFilters";
import { getSectionErrorScene, SectionReadFailure, useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useSectionReadRetry } from "../../components/ui/useSectionReadRetry";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate, useSearchParams } from "react-router";
import axios from "axios";
import { medicalReceptionApi as api, type ReceptionRequest, type ReceptionState } from "../../api/medicalReception";
import { getApiErrorMessage } from "../../api/client";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { formatDateTime, dateInTimeZone } from "../../lib/format";
import { localeByLanguage } from "../calendar/calendarConstants";
import { useAuth } from "../auth/AuthProvider";
import { useReceptionAccess } from "./useReceptionAccess";
import { ReceptionBookingForm } from "./ReceptionBookingForm";
import { ReceptionExistingAppointment } from "./ReceptionExistingAppointment";
import { ReceptionHandover } from "./ReceptionHandover";
import { ReceptionContactForm } from "./ReceptionContactForm";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";

export function ReceptionQueuePage() {
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const access = useReceptionAccess();
  const [params] = useSearchParams();
  const { setPageHeader } = usePageHeader();
  useEffect(() => { setPageHeader({ title: t("medical.reception.workspace") }); return () => setPageHeader(null); }, [setPageHeader, t]);
  const sectionFailure = useSectionQueryFailure(access);
  if (sectionFailure) return sectionFailure;
  if (access.isLoading) return <LoadingState />;
  if (access.error) return <ErrorState error={access.error} action={<Button size="lg" onClick={() => void access.refetch()}>{t("common.retry")}</Button>} />;
  if (!business || !user || !access.allowed) return <ForbiddenState />;
  const requestedBranch = params.get("branch");
  if (requestedBranch !== null && !access.data!.branches.some(branch => String(branch.id) === requestedBranch)) return <SectionForbidden />;
  return <ReceptionQueue key={`${business.id}:${user.id}`} businessId={Number(business.id)}
    timeZone={business.timezone} branches={access.data!.branches} userId={String(user.id)}
    canViewAppointments={hasPermission(user, business.id, "appointments")}
    canCreateAppointment={hasPermission(user, business.id, "appointments", "create")} />;
}

export function ReceptionQueue({ businessId, timeZone, branches, userId, canViewAppointments, canCreateAppointment }: {
  businessId: number; timeZone: string; branches: { id: number; name: string }[];
  userId: string; canViewAppointments: boolean; canCreateAppointment: boolean;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const targetRequest = Number(params.get("request")) || undefined;
  const [branch, setBranch] = useState(branches.some(row => String(row.id) === params.get("branch")) ? params.get("branch")! : branches.length === 1 ? String(branches[0].id) : "");
  const [tab, setTab] = useState<"queue" | "appointments">("queue");
  const [state, setState] = useState<ReceptionState | "">("");
  const [search, setSearch] = useState("");
  const [date, setDate] = useState(() => dateInTimeZone(new Date(), timeZone));
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [rows, setRows] = useState<ReceptionRequest[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [selected, setSelected] = useState<ReceptionRequest | null>(null);
  const [mode, setMode] = useState<"book" | "link" | "handover" | "contact">("book");
  const returnFocus = useRef<number | null>(null);
  const inspectorTitle = useRef<HTMLHeadingElement>(null);
  const activeRequestId = selected?.id ?? previewId;
  useEffect(() => {
    if (activeRequestId !== null) inspectorTitle.current?.focus();
  }, [activeRequestId]);

  const [loadError, setLoadError] = useState<unknown>(null);
  const sectionRetry = useSectionReadRetry();
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const guard = useRef({ dirty: false, pending: false });
  const controller = useRef<AbortController | null>(null);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const loadedCount = useRef(0); loadedCount.current = rows.length;
  const onDirty = useCallback((value: boolean) => { guard.current.dirty = value; setDirty(value); }, []);
  const onPending = useCallback((value: boolean) => { guard.current.pending = value; setBusy(value); }, []);
  const denied = useCallback((cause: unknown) => { setRows([]); setSelected(null); setPreviewId(null); setNext(null); setError(cause); onDirty(false); }, [onDirty]);
  useEffect(() => {
    const target = params.get("branch");
    if (target && !guard.current.dirty && !guard.current.pending && branches.some(row => String(row.id) === target)) setBranch(target);
  }, [params, branches]);
  useUnsavedEntryWarning(dirty || busy);
  const blocker = useBlocker(() => guard.current.pending || guard.current.dirty);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (guard.current.pending) { blocker.reset(); return; }
    let active = true;
    void confirmCrm(t("medical.clinical.discard")).then(allowed => {
      if (active) { if (allowed && !guard.current.pending) blocker.proceed(); else blocker.reset(); }
    });
    return () => { active = false; };
  }, [blocker, t, confirmCrm]);
  const load = useCallback(async (offset = 0, quiet = false) => {
    controller.current?.abort();
    const active = new AbortController(); controller.current = active;
    if (!branch || !branches.some(item => String(item.id) === branch)) { setRows([]); setNext(null); setLoadError(null); setError(null); return; }
    if (!quiet && !offset) setLoadError(null);
    if (!quiet) { setLoading(true); setError(null); if (!offset) setRows([]); }
    try {
      const page = await api.queue({ business_id: businessId, branch_id: Number(branch), offset, state: state || undefined, request_id: targetRequest }, active.signal);
      if (quiet) {
        while (!active.signal.aborted && page.next_offset !== null && page.results.length < loadedCount.current) {
          const nextPage = await api.queue({ business_id: businessId, branch_id: Number(branch), offset: page.next_offset, state: state || undefined, request_id: targetRequest }, active.signal);
          page.results.push(...nextPage.results); page.next_offset = nextPage.next_offset;
        }
      }
      if (!active.signal.aborted) { setRows(previous => offset ? [...previous, ...page.results] : page.results); setNext(page.next_offset); setError(null); if (!offset) setLoadError(null); }
    } catch (cause) {
      if (!active.signal.aborted) {
        if (!offset && (!quiet || !loadedCount.current)) setLoadError(cause);
        if (axios.isAxiosError(cause) && [401, 403, 404].includes(cause.response?.status ?? 0)) denied(cause); else setError(cause);
      }
    } finally { if (!active.signal.aborted) setLoading(false); }
  }, [businessId, branch, branches, denied, targetRequest, state]);
  useEffect(() => { void load(); return () => controller.current?.abort(); }, [load]);
  useEffect(() => {
    if (tab !== "queue" || !branch || selected || loading || busy || loadError) return;
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible" && navigator.onLine) await load(0, true);
      if (!stopped) timer = setTimeout(() => void refresh(), 3000);
    };
    timer = setTimeout(() => void refresh(), 3000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [tab, branch, selected, loading, busy, load, loadError]);
  useEffect(() => {
    if (!selected && !loading && returnFocus.current !== null) {
      document.getElementById(`reception-row-${returnFocus.current}`)?.focus(); returnFocus.current = null;
    }
  }, [selected, loading, rows]);
  async function claim(row: ReceptionRequest) {
    if (guard.current.pending) return;
    const payload = { business_id: businessId, expected_revision: row.revision };
    const fingerprint = JSON.stringify([row.id, payload]);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    onPending(true); setError(null);
    try { await api.claim(row.id, payload, retry.current.key, controller.current?.signal); await load(); }
    catch (cause) {
      if (axios.isAxiosError(cause) && [401, 403, 404].includes(cause.response?.status ?? 0)) denied(cause);
      else { setError(cause); if (axios.isAxiosError(cause) && cause.response?.status === 409) setRows([]); }
    } finally { onPending(false); }
  }
  async function back() {
    if (guard.current.pending || (guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    finish();
  }
  function finish() {
    returnFocus.current = selected?.id ?? null;
    setSelected(null); onDirty(false); void load();
  }
  const sectionError = loadError || sectionRetry.retryError;
  const sectionFailure = !rows.length && sectionError && getSectionErrorScene(sectionError)
    ? <SectionReadFailure error={sectionError} retrying={loading || Boolean(sectionRetry.retryError)}
      retry={() => sectionRetry.retry(sectionError, () => load())} /> : null;
  const preview = rows.find(row => row.id === previewId);
  const current = selected || preview;
  const visibleRows = branch ? rows.filter(row => row.client_name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : [];
  const headings = ["time", "patient", "clinician", "statusColumn"] as const;
  const rowGrid = "grid grid-cols-[0.85fr_1.35fr_1.15fr_1.2fr] gap-3";

  function requestActions(row: ReceptionRequest) {
    return <div className="flex flex-wrap gap-2">
      {row.actions.contact || row.actions.reopen ? <Button size="lg" variant="secondary" disabled={busy || loading || Boolean(selected)} onClick={() => { onDirty(false); setMode("contact"); setSelected(row); }}>{t(row.actions.reopen ? "medical.reception.contact.reopen" : "medical.reception.contactTitle")}</Button> : null}
      <Button size="lg" variant="secondary" disabled={busy || loading || Boolean(selected)} onClick={() => { onDirty(false); setMode("handover"); setSelected(row); }}>{t("medical.reception.handover")}</Button>
      {row.actions.claim ? <Button size="lg" disabled={busy || loading || Boolean(selected)} onClick={() => void claim(row)}>{t("medical.reception.claim")}</Button> : null}
      {row.actions.book ? <Button size="lg" disabled={busy || loading || Boolean(selected)} onClick={() => { onDirty(false); setMode("book"); setSelected(row); }}>{t("medical.reception.book")}</Button> : null}
      {row.actions.link ? <Button size="lg" variant="secondary" disabled={busy || loading || Boolean(selected)} onClick={() => { onDirty(false); setMode("link"); setSelected(row); }}>{t("medical.reception.link")}</Button> : null}
      {row.booked_appointment_id && row.appointment_start_at ? <Button size="lg" variant="secondary" onClick={() => navigate(`/app/calendar?appointment=${row.booked_appointment_id}&date=${dateInTimeZone(row.appointment_start_at!, timeZone)}`)}>{t("medical.plan.openBooking")}</Button> : null}
    </div>;
  }

  return <section className="min-w-0 space-y-4" data-testid="reception-queue">
    <h1 className="text-xl font-semibold leading-tight lg:sr-only">{t("medical.reception.workspace")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-3 empty:hidden">
      {canViewAppointments ? <Tabs value={tab} options={[
        { value: "queue", label: t("medical.reception.queueShort") }, { value: "appointments", label: t("medical.reception.daily") },
      ]} onChange={value => { if (!selected && !busy) { setTab(value); setSearch(""); } }}
        ariaLabel={t("medical.reception.workspace")} appearance="underline" /> : null}
      {canCreateAppointment ? <Button size="lg" disabled={busy || Boolean(selected)} onClick={() => {
        const recordParams = new URLSearchParams({ create: "1", from: date });
        if (branch) recordParams.set("branch", branch);
        navigate(`/app/appointments?${recordParams}`);
      }}>{t("appointments.create")}</Button> : null}
    </div>
    <div className="grid min-w-0 grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,12rem)_minmax(0,20rem)]">
      <Select label={t("medical.branch")} value={branch} disabled={!!selected || busy || Boolean(sectionRetry.retryError)} options={[
        { value: "", label: t("medical.selectBranch") }, ...branches.map(item => ({ value: item.id, label: item.name })),
      ]} onChange={event => { setBranch(event.target.value); setPreviewId(null); setParams({}); }} />
      {tab === "appointments" ? <Input type="date" label={t("appointment.date")} value={date}
        onChange={event => { if (event.target.value) setDate(event.target.value); }} /> :
        <Select label={t("medical.reception.statusColumn")} value={state} disabled={!!selected || busy || Boolean(sectionRetry.retryError)}
          options={[{ value: "", label: t("common.all") }, ...(["new", "pending", "booked", "declined", "expired", "cancelled"] as const).map(value => ({ value, label: t(`medical.reception.state.${value}`) }))]}
          onChange={event => { setState(event.target.value as ReceptionState | ""); setPreviewId(null); }} />}
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <Input type="search" label={t(tab === "queue" ? "medical.reception.searchName" : "medical.reception.searchAppointments")}
          value={search} disabled={Boolean(selected)} onChange={event => setSearch(event.target.value)} />
      </div>
    </div>
    {tab === "appointments" && canViewAppointments ? <ReceptionDailyAppointments key={`${branch}:${date}`}
      businessId={businessId} userId={userId} branch={branch} date={date} search={search} timeZone={timeZone} /> :
      <div className={current ? "grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : "min-w-0"}>
        <div className="min-w-0 space-y-3 rounded-card border border-platforma-border bg-surface-card p-3 sm:p-4">
          {targetRequest && !selected ? <Button size="sm" variant="secondary" onClick={() => setParams({})}>{t("medical.reception.queue")}</Button> : null}
          {sectionFailure || <>
            {error ? <ErrorState message={getApiErrorMessage(error)} onReadRetry={() => load()} retrying={loading} /> : null}
            {visibleRows.length > 0 ? <div className={`${rowGrid} max-md:hidden rounded-control bg-surface-muted px-3 py-2 text-xs font-semibold text-platforma-subtle `}>
              {headings.map(key => <span key={key}>{t(`medical.reception.${key}`)}</span>)}
            </div> : null}
            <ul className="divide-y divide-platforma-border">{visibleRows.map(row => <li key={row.id} id={`reception-row-${row.id}`} tabIndex={-1}
              className={`platforma-focus-ring min-w-0 rounded-control px-3 py-3 ${current?.id === row.id ? "bg-brand-50" : ""}`}
              data-testid={`reception-request-${row.id}`}>
              <div className={rowGrid + " items-start break-words text-sm max-md:grid-cols-2"}>
                <span className="tabular-nums">{row.appointment_start_at ? formatDateTime(row.appointment_start_at, timeZone, false, localeByLanguage[language]) : calendarText(row.recommended_from) || "—"}</span>
                <div><button type="button" aria-pressed={current?.id === row.id} className="platforma-focus-ring text-left font-semibold text-brand-700"
                  disabled={!!selected || busy} onClick={() => setPreviewId(row.id)}>{row.client_name}</button>
                  <p className="text-xs text-platforma-subtle">{row.service_name}</p></div>
                <p>{row.preferred_resource_name}</p>
                <p><span className={`inline-block rounded-control px-2 py-1 text-xs font-semibold ${row.state === "booked" ? "bg-brand-100 text-brand-800" : row.state === "pending" ? "bg-amber-50 text-platforma-warning" : "bg-surface-muted"}`}>{t(`medical.reception.state.${row.state}`)}</span>{row.assignee_name ? <span className="block text-xs">{row.assignee_name}</span> : null}</p>
              </div>
              <div className="my-2 space-y-1 text-xs text-platforma-subtle">
                {row.referring_clinician_name ? <p>{t("medical.reception.referrer")}: {row.referring_clinician_name}</p> : null}
                {row.contact_attempts ? <p>{t("medical.reception.attemptCount", { count: row.contact_attempts })}</p> : null}
                {row.closure_reason ? <p className="whitespace-pre-wrap">{row.closure_reason}</p> : null}
                {row.patient_in_clinic ? <p>{t("medical.reception.onsite")}</p> : null}
                {row.acceptance_due_at ? <p className={row.overdue ? "text-platforma-danger" : undefined}>{t("medical.reception.deadline")}: {formatDateTime(row.acceptance_due_at, timeZone, true, localeByLanguage[language])}{row.overdue ? ` · ${t("medical.reception.overdue")}` : ""}</p> : null}
              </div>
              {!current && requestActions(row)}
            </li>)}</ul>
            {loading ? <LoadingState /> : !error && !visibleRows.length ? <p role="status" className="px-2 py-3 text-sm text-platforma-subtle">{t(!branch ? "medical.selectBranch" : search.trim() ? "common.noResults" : "medical.reception.empty")}</p> : null}
            {next !== null && !error ? <Button size="sm" variant="secondary" disabled={!!selected || busy || loading} onClick={() => void load(next)}>{t("medical.templates.more")}</Button> : null}
          </>}
        </div>
        {current ? <section className="min-w-0 space-y-4 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-5">
          <h2 ref={inspectorTitle} tabIndex={-1} className="platforma-focus-ring text-base font-bold">{t("medical.reception.bookingTitle")}</h2>
            <div className="border-b border-platforma-border pb-3"><p className="font-semibold">{current.client_name}</p>
              <p className="text-sm text-platforma-subtle">{current.service_name} · {current.preferred_resource_name}</p>
              <p className="text-sm text-platforma-subtle">{calendarText(current.recommended_from)} — {calendarText(current.recommended_until)}</p></div>
            {selected ? <>
              <Button size="sm" variant="secondary" disabled={busy} onClick={back}>{t("common.back")}</Button>
      {mode === "contact" ? <ReceptionContactForm key={selected.id} businessId={businessId} row={selected} timeZone={timeZone} onDirty={onDirty} onPending={onPending} onDenied={denied} onDone={finish} /> : mode === "handover" ? <ReceptionHandover key={selected.id} businessId={businessId} row={selected} timeZone={timeZone} onDirty={onDirty} onPending={onPending} onDenied={denied} onDone={finish} /> : mode === "book" ? <ReceptionBookingForm key={selected.id} businessId={businessId} row={selected} onDirty={onDirty} onPending={onPending} onDenied={denied} onDone={finish} /> :
        <ReceptionExistingAppointment key={selected.id} businessId={businessId} row={selected} timeZone={timeZone} onDirty={onDirty} onPending={onPending} onDenied={denied} onDone={finish} />}

            </> : requestActions(current)}
        </section> : null}
      </div>}
  </section>;
}

function ReceptionDailyAppointments({ businessId, userId, branch, date, search, timeZone }: {
  businessId: number; userId: string; branch: string; date: string; search: string; timeZone: string;
}) {
  const { t, language } = useI18n();
  const navigate = useNavigate();
  const term = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [term]);
  const query = useQuery({
    queryKey: ["reception-appointments", userId, businessId, branch, date, term, page],
    queryFn: () => appointmentsApi.workspace({ business: businessId, branch, start_from: date, start_to: nextRecordDay(date),
      q: term || undefined, ordering: "start_at", page, page_size: 20 }),
    enabled: Boolean(branch),
  });
  const failure = useSectionQueryFailure(query);
  if (!branch) return <p className="p-4 text-sm">{t("medical.selectBranch")}</p>;
  if (failure) return failure;
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} />;
  if (!query.data?.results.length) return <p className="p-4 text-sm">{t("medical.reception.noAppointments")}</p>;
  return <div className="rounded-card border border-platforma-border bg-surface-card p-4">
    <ul className="divide-y divide-platforma-border">{query.data.results.map(row => <li key={row.id}>
      <button type="button" className="platforma-focus-ring grid min-h-11 w-full grid-cols-2 items-center gap-3 py-2 text-left text-sm hover:bg-surface-hover sm:grid-cols-4"
        onClick={() => navigate(`/app/appointments/${row.id}`)}>
        <time dateTime={row.start_at} className="tabular-nums">{formatDateTime(row.start_at, timeZone, false, localeByLanguage[language])}</time>
        <span className="break-words font-semibold">{row.client_name || row.lead_title || "—"}</span>
        <span className="break-words">{row.resource_name || "—"}</span>
        <span>{t(`status.${row.status}`)}</span>
      </button>
    </li>)}</ul>
    {query.data.previous || query.data.next ? <div className="mt-3 flex gap-2">
      <Button variant="secondary" disabled={!query.data.previous} onClick={() => setPage(value => value - 1)}>{t("pagination.previous")}</Button>
      <Button variant="secondary" disabled={!query.data.next} onClick={() => setPage(value => value + 1)}>{t("pagination.next")}</Button>
    </div> : null}
  </div>;
}
