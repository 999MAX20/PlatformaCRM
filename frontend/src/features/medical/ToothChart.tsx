import { useToothNavigation } from "./clinicalViewNavigation";
import { ToothShape } from "./ToothShape";
import { CalendarClock, ChevronLeft, ChevronRight } from "lucide-react";
import { CalendarPopover } from "../../components/ui/CalendarPopover";
import { DateRangePicker } from "../../components/ui/DateRangePicker";
import { historyScopeKey } from "./clinicalHistoryNavigation";
import { useContext, useImperativeHandle, type Ref, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { History } from "lucide-react";
import { VisitScope } from "../dentalWorkspace/VisitScope";
import { VisitTeeth } from "../dentalWorkspace/VisitTeeth";
import { Field } from "../dentalWorkspace/controls";
import { Head, LinkBtn, Sheet } from "../dentalWorkspace/elements";
import axios from "axios";
import type { AppointmentClinicalContext, ClinicalReadScope } from "../../api/medicalClinical";
import { medicalToothApi, toothStatuses, type ToothObservation, type ToothHistory, type ToothSnapshot } from "../../api/medicalTooth";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { formatDateTime, todayInTimeZone } from "../../lib/format";
import { useBusinesses } from "../../hooks/useBusiness";
import { localeByLanguage } from "../calendar/calendarConstants";
import { taskDateInput, taskDateISO } from "../tasks/workspaceUtils";

import { ToothEditor } from "./ToothEditor";
import { ToothPlanSteps } from "./ToothPlanSteps";
import type { ClinicalDraftControl } from "./ClinicalDraftForm";

type ToothNavigationHandle = { beforeLeave: () => Promise<boolean> };
type InlineProps = { navigationRef?: Ref<ToothNavigationHandle>; onOpenChange?: (open: boolean) => void };
type ChartSnapshot = { asOf?: string; completedOnly?: boolean; rows: ToothSnapshot["observations"] };
type Denied = (cause: unknown) => void;
const stateMarks = { not_examined: "", no_findings: "", caries: "К", treated: "✓", filling: "П", crown: "Кр", implant: "И", observation: "•", absent: "−" } as const;
function toothNumbers(quadrant: number, primary: boolean) {
  const teeth = Array.from({ length: primary ? 5 : 8 }, (_, index) => (quadrant + (primary ? 4 : 0)) * 10 + index + 1);
  return quadrant === 1 || quadrant === 4 ? teeth.reverse() : teeth;
}
function denied(cause: unknown) { return axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0); }

export function ToothChart({ context, onDenied, onFiles, compact = false, navigationRef, onOpenChange }: InlineProps & { compact?: boolean; context: AppointmentClinicalContext; onDenied: Denied; onFiles?: (tooth: number) => void }) {
  const scope = useMemo(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id }), [context]);
  return <ToothChartRead key={historyScopeKey(scope)} scope={scope} context={context} onDenied={onDenied} onFiles={onFiles} compact={compact} navigationRef={navigationRef} onOpenChange={onOpenChange} />;
}

export function PatientToothChart({ scope, onDenied, onFiles, initialAsOf, completedOnly }: {
  scope: ClinicalReadScope; onDenied: Denied; onFiles?: (tooth: number) => void; initialAsOf?: string; completedOnly?: boolean;
}) {
  return <ToothChartRead key={historyScopeKey(scope)} scope={scope} onDenied={onDenied} onFiles={onFiles} compact patientView initialAsOf={initialAsOf} completedOnly={completedOnly} />;
}

export function ParticipationToothChart({ businessId, patientId, participationId, onDenied, onFiles }: {
  businessId: number; patientId: number; participationId: number; onDenied: Denied; onFiles?: (tooth: number) => void;
}) {
  const scope = useMemo(() => ({ business_id: businessId, patient_id: patientId, participation_id: participationId }),
    [businessId, patientId, participationId]);
  return <ToothChartRead key={historyScopeKey(scope)} scope={scope} onDenied={onDenied} onFiles={onFiles} />;
}

function ToothChartRead({ scope, context, onDenied, onFiles, compact = false, patientView = false, initialAsOf, completedOnly, navigationRef, onOpenChange }: InlineProps & {
  compact?: boolean; patientView?: boolean; initialAsOf?: string; completedOnly?: boolean;
  scope: ClinicalReadScope; context?: AppointmentClinicalContext; onDenied: Denied;
  onFiles?: (tooth: number) => void;
}) {
  const { t, language } = useI18n();
  const page = useContext(VisitScope);
  const dental = page && compact && context;
  const { data: businesses } = useBusinesses();
  const zone = businesses?.find(business => Number(business.id) === scope.business_id)?.timezone || "UTC";
  const [navigation, setNavigation] = useToothNavigation(scope, initialAsOf);
  const [lastSnapshot, setLastSnapshot] = useState<ChartSnapshot | null>(null);
  const chartNavigation = useRef<ToothNavigationHandle>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyDate, setHistoryDate] = useState("");
  const [historyToday, setHistoryToday] = useState("");
  const [historyTime, setHistoryTime] = useState("12:00");
  const [invalidHistoryTime, setInvalidHistoryTime] = useState(false);
  useImperativeHandle(navigationRef, () => ({ beforeLeave: () => chartNavigation.current?.beforeLeave() ?? Promise.resolve(true) }));
  const { date } = navigation;
  const asOf = completedOnly ? initialAsOf : navigation.asOf;
  const showHistory = compact && (patientView || Boolean(context)) && !initialAsOf;
  async function showSnapshot(selected: string) {
    if (compact && !(await chartNavigation.current?.beforeLeave())) return;
    try {
      const instant = taskDateISO(selected, zone);
      if (!instant) return;
      setNavigation({ ...navigation, date: selected, asOf: instant });
      setInvalidHistoryTime(false);
      if (compact) { setHistoryOpen(false); historyButton.current?.focus(); }
    } catch {
      setInvalidHistoryTime(true);
    }
  }
  function toggleHistory() {
    const localDay = todayInTimeZone(zone);
    const selected = asOf ? taskDateInput(asOf, zone) : date;
    setHistoryToday(localDay);
    setInvalidHistoryTime(false);
    setHistoryDate(selected.slice(0, 10) || localDay); setHistoryTime(selected.slice(11, 16) || "12:00"); setHistoryOpen(value => !value);
  }
  const timeControls = <div className="appointment-history-time">
        <Select label={t("medical.page.hours")} value={historyTime.slice(0, 2)} options={Array.from({ length: 24 }, (_, i) => ({ value: String(i).padStart(2, "0"), label: String(i).padStart(2, "0") }))} onChange={event => setHistoryTime(`${event.target.value}:${historyTime.slice(3)}`)} />
        <Select label={t("medical.page.minuteLabel")} value={historyTime.slice(3)} options={Array.from({ length: 60 }, (_, i) => ({ value: String(i).padStart(2, "0"), label: String(i).padStart(2, "0") }))} onChange={event => setHistoryTime(`${historyTime.slice(0, 2)}:${event.target.value}`)} />
      </div>;
  return <section className={dental ? "block-ui exam-chart" : compact ? "appointment-odontogram space-y-4" : "space-y-4"} data-testid="tooth-chart">
    {dental ? <>
      <Head title={t("dental.page.teeth")}>
        <div className="flex"><Field label={t("dental.page.toothType")} hide value={navigation.mode}
          options={["permanent", "primary", "mixed"].map(key => [key, t(`medical.tooth.${key}`)])}
          onChange={async mode => {
            if (!(await chartNavigation.current?.beforeLeave())) return;
            setNavigation({ ...navigation, mode, focusedTooth: undefined });
          }} />
          <button className="act icon" ref={historyButton} type="button" aria-haspopup="dialog" aria-expanded={historyOpen}
            title={t("dental.page.anotherExam")} aria-label={t("dental.page.anotherExam")} onClick={toggleHistory}>
            <History size={17} aria-hidden />
          </button>
        </div>
      </Head>
      {asOf && <div className="spread"><small>{formatDateTime(asOf, zone, true, localeByLanguage[language])}</small>
        <LinkBtn onClick={() => setNavigation({ ...navigation, date: "", asOf: undefined })}>{t("medical.tooth.current")}</LinkBtn></div>}
    </> : compact && <div className="appointment-chart-toolbar">
      <h2>{t(completedOnly ? "medical.history.chart" : "medical.tooth.title")}</h2>
      <Select aria-label={t("medical.tooth.title")} value={navigation.mode} onChange={async event => {
        const mode = event.target.value;
        if (!(await chartNavigation.current?.beforeLeave())) return;
        setNavigation({ ...navigation, mode, focusedTooth: undefined });
      }} options={["permanent", "primary", "mixed"].map(value => ({ value, label: t(`medical.tooth.${value}`) }))} />
      {showHistory && <>
      <Button ref={historyButton} variant="secondary" aria-haspopup="dialog" aria-expanded={historyOpen} onClick={toggleHistory}><CalendarClock size={17} />{asOf ? formatDateTime(asOf, zone, false, localeByLanguage[language]) : t(patientView ? "records.chooseDate" : "medical.page.chartDate")}</Button>
      {asOf && <Button variant="ghost" onClick={async () => {
        if (!(await chartNavigation.current?.beforeLeave())) return;
        setNavigation({ ...navigation, date: "", asOf: undefined });
      }}>{t("medical.tooth.current")}</Button>}
      </>}
    </div>}
    {showHistory && historyOpen && <CalendarPopover anchor={historyButton} testId={patientView ? "patient-tooth-calendar" : "appointment-tooth-calendar"} label={t("medical.page.chartDate")} onClose={restore => {
      setHistoryOpen(false); if (restore !== false) historyButton.current?.focus();
    }}>
      {dental && <Button variant="ghost" onClick={() => { setHistoryOpen(false); page.select("history"); }}>{t("dental.page.anotherExam")}</Button>}
      <DateRangePicker inline range={false} allowClear={false} label={t("medical.page.chartDate")} today={historyToday} value={{ from: historyDate, to: historyDate }} onChange={value => setHistoryDate(value.from)} />
      {patientView ? <details className="patient-chart-time">
        <summary className="platforma-focus-ring">{t("medical.tooth.asOf")} · {historyTime}</summary>{timeControls}
      </details> : timeControls}
      {invalidHistoryTime && <p role="alert">{t("medical.actual.invalidTime")}</p>}
      <Button className="w-full" disabled={!historyDate} onClick={() => void showSnapshot(`${historyDate}T${historyTime}`)}>{t("medical.tooth.show")}</Button>
    </CalendarPopover>}
    {!compact && <div>
    <div className="flex flex-wrap items-end gap-3">
      <Input type="datetime-local" label={t("medical.tooth.asOf")} value={date} onChange={event => { setInvalidHistoryTime(false); setNavigation({ ...navigation, date: event.target.value }); }} />
      <Button type="button" size="lg" variant="secondary" disabled={!date} onClick={() => void showSnapshot(date)}>{t("medical.tooth.show")}</Button>
      {asOf ? <Button type="button" size="lg" variant="secondary" onClick={async () => { if (compact && !(await chartNavigation.current?.beforeLeave())) return; setNavigation({ ...navigation, date: "", asOf: undefined }); }}>{t("medical.tooth.current")}</Button> : null}
    </div>{invalidHistoryTime && <p role="alert">{t("medical.actual.invalidTime")}</p>}</div>}
    <ChartData lastSnapshot={lastSnapshot} onSnapshot={setLastSnapshot} completedOnly={completedOnly} compact={compact} navigationRef={chartNavigation} onOpenChange={onOpenChange} navigation={navigation} onNavigation={setNavigation} key={`${asOf ?? "current"}:${Boolean(completedOnly)}`} scope={scope} context={context} asOf={asOf} onDenied={onDenied} onFiles={onFiles} />
  </section>;
}

function ChartData({ lastSnapshot, onSnapshot, scope, context, asOf, completedOnly, onDenied, navigation, onNavigation, onFiles, compact = false, navigationRef, onOpenChange }: InlineProps & {
  compact?: boolean; completedOnly?: boolean;
  lastSnapshot: ChartSnapshot | null; onSnapshot: (snapshot: ChartSnapshot | null) => void;
  scope: ClinicalReadScope; context?: AppointmentClinicalContext; asOf?: string; onDenied: Denied;
  navigation: ReturnType<typeof useToothNavigation>[0]; onNavigation: ReturnType<typeof useToothNavigation>[1];
  onFiles?: (tooth: number) => void;
}) {
  const { t } = useI18n();
  const dental = !!useContext(VisitScope) && compact && context;
  const [rows, setRows] = useState<ToothSnapshot["observations"] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const previousRead = useRef<{ scope: ClinicalReadScope; asOf: string | undefined; attempt: number } | null>(null);
  const { mode, quadrant } = navigation;
  const [selected, setSelected] = useState<number | null>(null);
  const [statusMenu, setStatusMenu] = useState<{ tooth: number; anchor: HTMLElement; sequence: number }>();
  const [inlineDirty, setInlineDirty] = useState(false);
  const [inlineEpoch, setInlineEpoch] = useState(0);
  const inlineEditor = useRef<ClinicalDraftControl>(null);
  const dialogEditor = useRef<ClinicalDraftControl>(null);
  const editor = compact && selected === null ? inlineEditor : dialogEditor;
  const chartRef = useRef<HTMLDivElement>(null);
  const focusAfterReload = useRef<number | null>(navigation.focusedTooth ?? null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closeFailed, setCloseFailed] = useState(false);
  const [closing, setClosing] = useState(false);
  const closePending = useRef(false);
  const leaveRequest = useRef<((allowed: boolean) => void) | null>(null);
  useEffect(() => () => { leaveRequest.current?.(false); leaveRequest.current = null; }, []);
  const filesDestination = useRef<number | null>(null);
  const finish = () => {
    const tooth = filesDestination.current; filesDestination.current = null;
    if (dental && tooth === null && !leaveRequest.current) focusAfterReload.current = selected;
    setConfirmClose(false); setSelected(null);
    if (selected === null) setInlineEpoch(value => value + 1);
    setInlineDirty(false);
    leaveRequest.current?.(true); leaveRequest.current = null;
    if (tooth !== null) onFiles?.(tooth);
  };
  const reload = () => { focusAfterReload.current = selected; finish(); setAttempt(x => x + 1); };
  const close = () => {
    if (closePending.current || editor.current?.isPending()) return;
    if (editor.current?.isDirty()) { setCloseFailed(false); setConfirmClose(true); } else finish();
  };
  async function saveAndClose() {
    if (closePending.current) return;
    closePending.current = true; setClosing(true); setCloseFailed(false);
    try { if (await editor.current?.save()) finish(); else setCloseFailed(true); }
    finally { closePending.current = false; setClosing(false); }
  }
  useEffect(() => { onOpenChange?.(selected !== null || inlineDirty); return () => onOpenChange?.(false); }, [selected, inlineDirty, onOpenChange]);
  async function beforeLeave() {
    if (closePending.current || editor.current?.isPending() || leaveRequest.current) return false;
    if (editor.current?.isDirty()) {
      setCloseFailed(false); setConfirmClose(true);
      return new Promise<boolean>(resolve => { leaveRequest.current = resolve; });
    }
    finish(); return true;
  }
  useImperativeHandle(navigationRef, () => ({ beforeLeave }));
  useEffect(() => {
    const controller = new AbortController();
    const previous = previousRead.current;
    const sameRead = previous?.scope === scope && previous.asOf === asOf && previous.attempt === attempt;
    previousRead.current = { scope, asOf, attempt };
    if (!sameRead) setRows(null);
    setError(null);
    async function load() {
      const collected: ToothSnapshot["observations"] = [];
      let cursor: number | undefined;
      let cutoff = asOf;
      do {
        const page = await medicalToothApi.snapshot({ ...scope, as_of: cutoff, completed_only: completedOnly, after_state_id: cursor }, controller.signal);
        collected.push(...page.observations);
        cutoff = page.as_of;
        const next = page.next_after_state_id;
        if (next !== null && next <= (cursor ?? 0)) throw new Error("Invalid medical pagination cursor.");
        cursor = next ?? undefined;
      } while (cursor !== undefined && !controller.signal.aborted);
      if (!controller.signal.aborted) {
        setRows(collected);
        onSnapshot({ asOf, completedOnly, rows: collected });
      }
    }
    void load().catch(cause => {
      if (controller.signal.aborted) return;
      if (denied(cause)) {
        setAccessDenied(true);
        onSnapshot(null);
        onDenied(cause);
      } else setError(cause);
    });
    return () => controller.abort();
  }, [scope, asOf, attempt, refresh, onDenied, onSnapshot, completedOnly]);
  useLayoutEffect(() => {
    if (!rows || selected !== null || focusAfterReload.current === null) return;
    const button = chartRef.current?.querySelector<HTMLButtonElement>(`[data-focus-return-id="tooth-${focusAfterReload.current}"]`);
    if (button) { button.focus({ preventScroll: true }); focusAfterReload.current = null; }
  }, [rows, selected]);
  if (accessDenied) return null;
  if (error && !rows) return <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => { setError(null); setAttempt(x => x + 1); }}>{t("common.retry")}</Button>} />;
  const quadrants = [1, 2, 4, 3];
  const dentitions = mode === "mixed" ? [false, true] : [mode === "primary"];
  const sequence = dentitions.flatMap(primary => quadrants.flatMap(q => toothNumbers(q, primary)));
  async function selectTooth(tooth: number) {
    if (compact && (editor.current?.isPending() || (editor.current?.isDirty() && !(await beforeLeave())))) return;
    onNavigation({ ...navigation, focusedTooth: tooth }); setSelected(tooth);
  }
  const focusedTooth = sequence.includes(navigation.focusedTooth ?? 0) ? navigation.focusedTooth! : sequence[0];
  const previousRows = lastSnapshot && lastSnapshot.asOf !== asOf && lastSnapshot.completedOnly === completedOnly
    ? lastSnapshot.rows : null;
  const displayedRows = rows ?? previousRows;
  const grid = <div className={`grid min-w-0 gap-4 ${rows ? "" : "opacity-65"}`}
      data-testid={rows ? undefined : previousRows ? "tooth-snapshot-preview" : "tooth-chart-skeleton"}
      aria-hidden={rows ? undefined : true}>
      {dentitions.map(primary => <section key={String(primary)} className="min-w-0">
        {mode === "mixed" && <h4 className="mb-2 text-sm font-semibold">
          {t(primary ? "medical.tooth.primary" : "medical.tooth.permanent")}
        </h4>}
        <div className={mode === "mixed" ? "tooth-dentition-grid grid min-w-0 gap-y-2 overflow-x-auto max-md:grid-cols-[max-content_max-content] md:grid-cols-2" : "tooth-dentition-grid grid min-w-0 gap-y-2 md:grid-cols-2"}>
          {quadrants.map(q => <section key={q} className={mode === "mixed" || q === quadrant ? "min-w-0 space-y-2" : "hidden min-w-0 space-y-2 md:block"}>
            <h3 className={mode === "mixed" ? "sr-only" : "text-sm font-medium"}>{t(`medical.tooth.q${q}`)}</h3>
            <div className="flex overflow-x-auto pb-2">{toothNumbers(q, primary).map(tooth => {
              const observed = displayedRows?.some(row => row.tooth === tooth);
              const status = displayedRows?.find(row => row.tooth === tooth && !row.surface)?.tooth_status;
              const label = status ? t(`medical.tooth.status.${status}`) : t(observed ? "medical.tooth.observed" : "medical.tooth.empty");
              if (!rows) return <span key={tooth} data-tooth-placeholder
                className={`flex min-h-11 min-w-11 shrink-0 flex-col items-center rounded-control px-0.5 py-2 ${previousRows ? "text-platforma-subtle" : "text-platforma-subtle motion-safe:animate-pulse [&_svg]:opacity-60"}`}
                data-tooth-state={status ?? (observed ? "observation" : undefined)}>
                <ToothShape tooth={tooth} illustrated={compact && Boolean(previousRows)} status={status} />
                <span className="text-sm font-semibold tabular-nums">{previousRows ? `${tooth}${status ? ` ${stateMarks[status]}` : observed ? " •" : ""}` : "\u00a0"}</span>
              </span>;
              return <button type="button" key={tooth} className={`platforma-focus-ring flex min-h-11 min-w-11 shrink-0 cursor-pointer flex-col items-center rounded-control px-0.5 py-2 transition-colors hover:bg-surface-hover ${observed ? "bg-brand-50 text-brand-700" : "text-platforma-subtle"}`}
                aria-label={`${t("medical.tooth.tooth")} ${tooth}: ${label}`} aria-pressed={compact ? focusedTooth === tooth : selected === tooth} title={label}
                data-tooth-state={status ?? (observed ? "observation" : "not_examined")} data-tooth-focused={focusedTooth === tooth ? "true" : undefined}
                data-focus-return-id={`tooth-${tooth}`}
                onContextMenu={compact && !asOf && context?.actions.save_draft ? async event => {
                  event.preventDefault();
                  const anchor = event.currentTarget;
                  if (tooth !== focusedTooth && !(await beforeLeave())) return;
                  onNavigation({ ...navigation, focusedTooth: tooth });
                  setStatusMenu(previous => ({ tooth, anchor, sequence: (previous?.sequence ?? 0) + 1 }));
                } : undefined}
                onClick={async () => { if (compact && !(await beforeLeave())) return; setStatusMenu(undefined); onNavigation({ ...navigation, focusedTooth: tooth }); if (!compact) setSelected(tooth); }}>
                <ToothShape tooth={tooth} illustrated={compact} selected={compact && focusedTooth === tooth} status={status} />
                <span className="text-sm font-semibold tabular-nums">{tooth}{status ? ` ${stateMarks[status]}` : observed ? " •" : ""}</span>
              </button>;
            })}</div>
          </section>)}
        </div>
      </section>)}
    </div>;
  if (dental && !rows) return <p role="status">{t("medical.tooth.loading")}</p>;
  if (!rows) return <>
    <p role="status" className="text-sm text-platforma-subtle">
      {t(previousRows ? "medical.tooth.loadingNew" : "medical.tooth.loading")}
    </p>
    <div className={compact ? "appointment-chart-data" : undefined}>{grid}</div>
  </>;
  const focusedObservation = rows.find(row => row.tooth === focusedTooth && !row.surface) ?? rows.find(row => row.tooth === focusedTooth);
  const closeConfirmation = (
      <div className="space-y-4">
        {closeFailed ? <p role="alert">{t("medical.clinical.closeFailed")}</p> : null}
        <div className="flex flex-wrap gap-3">
          <Button size="lg" isLoading={closing} onClick={() => void saveAndClose()}>{t("medical.clinical.saveClose")}</Button>
          <Button size="lg" variant="secondary" disabled={closing} onClick={() => { filesDestination.current = null; setConfirmClose(false); leaveRequest.current?.(false); leaveRequest.current = null; }}>{t("medical.clinical.continueEditing")}</Button>
          <Button size="lg" variant="secondary" disabled={closing} onClick={finish}>{t("medical.clinical.leaveUnsaved")}</Button>
        </div>
      </div>
  );
  if (dental && context) {
    const perTooth = rows.filter(row => row.tooth === selected);
    const whole = perTooth.find(row => !row.surface);
    const stay = () => {
      if (closePending.current) return;
      filesDestination.current = null;
      setConfirmClose(false);
      leaveRequest.current?.(false); leaveRequest.current = null;
    };
    return <>
      {error && <div className="pv-native"><ErrorState message={getApiErrorMessage(error)}
        action={<Button variant="secondary" onClick={() => setRefresh(value => value + 1)}>{t("common.retry")}</Button>} /></div>}
      <VisitTeeth chart={chartRef} mode={mode === "primary" || mode === "mixed" ? mode : "permanent"}
        rows={rows} select={tooth => void selectTooth(tooth)} asOf={asOf} focused={navigation.focusedTooth}
        selected={selected} sequence={sequence} close={close}
        files={onFiles && !asOf && selected !== null ? () => {
          if (closePending.current || editor.current?.isPending()) return;
          filesDestination.current = selected; close();
        } : undefined}
        links={selected !== null && <ToothPlanSteps key={selected} scope={scope} tooth={selected} asOf={asOf} onDenied={onDenied} />}
        history={perTooth.length ? perTooth.map(row => <Observation key={row.history_id} row={row} scope={scope} onDenied={onDenied} />)
          : <p>{t("dental.page.toothNothing")}</p>}
        editor={selected !== null && !asOf && context.actions.save_draft ? footer =>
          <ToothEditor key={selected} tooth={selected} context={context} initial={whole} drawer={{ rows: perTooth, footer }}
            revisions={new Map(perTooth.map(row => [row.surface, row.current_revision]))}
            control={editor} onSaved={reload} onReload={reload} onDenied={onDenied} /> : undefined}
        guard={confirmClose && <Sheet title={t("medical.clinical.unsavedTitle")} onClose={stay} pending={closing}>
          <div className="pv-native" data-testid="tooth-unsaved">{closeConfirmation}</div>
        </Sheet>} />
    </>;
  }
  return <div ref={chartRef} className={compact ? "appointment-chart-data space-y-2" : "space-y-4"}>
    {!compact && <Select label={t("medical.tooth.title")} aria-label={t("medical.tooth.title")} value={mode} onChange={event => { onNavigation({ ...navigation, mode: event.target.value, focusedTooth: undefined }); setSelected(null); }}
      options={["permanent", "primary", "mixed"].map(value => ({ value, label: t(`medical.tooth.${value}`) }))} />}
    {!compact && <p className="hidden text-sm text-platforma-subtle md:block">{t("medical.tooth.orientation")}</p>}
    {mode !== "mixed" && <div className="md:hidden"><Select label={t("medical.tooth.orientation")} value={quadrant} onChange={event => onNavigation({ ...navigation, quadrant: Number(event.target.value), focusedTooth: undefined })}
      options={quadrants.map(value => ({ value, label: t(`medical.tooth.q${value}`) }))} /></div>}
    {grid}
    {error ? <ErrorState message={getApiErrorMessage(error)}
      action={<Button variant="secondary" onClick={() => setRefresh(value => value + 1)}>{t("common.retry")}</Button>} /> : null}
    <ToothLegend compact={compact} />
    {!compact && <p className="text-sm text-platforma-subtle">{t("medical.tooth.select")}</p>}
    {compact && <aside className="appointment-tooth-summary">
      <div className="appointment-inline-tooth-heading"><h3>{`${t("medical.tooth.tooth")} ${focusedTooth}`}</h3>
        <Button size="icon" variant="secondary" aria-label={t("medical.page.previousTooth")} disabled={sequence.indexOf(focusedTooth) <= 0} onClick={async () => { if (await beforeLeave()) onNavigation({ ...navigation, focusedTooth: sequence[sequence.indexOf(focusedTooth) - 1] }); }}><ChevronLeft size={17} /></Button>
        <Button size="icon" variant="secondary" aria-label={t("medical.page.nextTooth")} disabled={sequence.indexOf(focusedTooth) >= sequence.length - 1} onClick={async () => { if (await beforeLeave()) onNavigation({ ...navigation, focusedTooth: sequence[sequence.indexOf(focusedTooth) + 1] }); }}><ChevronRight size={17} /></Button>
      </div>
      {focusedTooth ? <>
        {!asOf && context ? <ToothEditor key={`${focusedTooth}-${inlineEpoch}-${attempt}`} compact initial={rows.find(row => row.tooth === focusedTooth && !row.surface)}
          statusMenu={statusMenu?.tooth === focusedTooth ? statusMenu : undefined} context={context} tooth={focusedTooth} revisions={new Map(rows.filter(row => row.tooth === focusedTooth).map(row => [row.surface, row.current_revision]))}
          control={inlineEditor} onDirtyChange={setInlineDirty} onSaved={() => { setStatusMenu(undefined); setRefresh(value => value + 1); }} onReload={() => { setStatusMenu(undefined); reload(); }} onDenied={onDenied} /> : <>
        <p className="appointment-tooth-summary-label">{t("medical.tooth.status")}</p>
        <p className="appointment-tooth-summary-state">{t(`medical.tooth.status.${focusedObservation?.tooth_status ?? (focusedObservation ? "observation" : "not_examined")}`)}</p>
        <p className="appointment-tooth-summary-label">{t("medical.tooth.observation")}</p>
        <p className="appointment-tooth-summary-note">{focusedObservation?.observation || t("medical.tooth.empty")}</p>
        {focusedObservation?.diagnosis && <p className="appointment-tooth-summary-note">{focusedObservation.diagnosis}</p>}
        </>}
        <Button variant="ghost" onClick={() => void selectTooth(focusedTooth)}>{t("medical.page.toothDetails")}</Button>
      </> : <p>{t("medical.tooth.select")}</p>}
    </aside>}
    <Modal open={selected !== null} onClose={close} closeOnBackdrop={false} size="lg" title={`${t("medical.tooth.tooth")} ${selected ?? ""}`}
      focusReturnId={compact ? undefined : `tooth-${selected}`} testId="tooth-inspector">
      {compact && selected !== null && <div className="appointment-tooth-navigation">
        <Button variant="secondary" disabled={sequence.indexOf(selected) <= 0} onClick={() => void selectTooth(sequence[sequence.indexOf(selected) - 1])}>{t("medical.page.previousTooth")}</Button>
        <Button variant="secondary" disabled={sequence.indexOf(selected) < 0 || sequence.indexOf(selected) >= sequence.length - 1} onClick={() => void selectTooth(sequence[sequence.indexOf(selected) + 1])}>{t("medical.page.nextTooth")}</Button>
      </div>}
      {selected !== null ? <div className="space-y-4">
        {onFiles && !asOf ? <Button size="lg" variant="secondary" onClick={() => {
          if (closePending.current || editor.current?.isPending()) return;
          filesDestination.current = selected; close();
        }}>{t("medical.files.title")}</Button> : null}
        <ToothPlanSteps key={`${selected}-${asOf ?? "current"}`} scope={scope} tooth={selected} asOf={asOf} onDenied={onDenied} />
        {asOf || !context ? <p className="text-sm text-platforma-subtle">{t("medical.tooth.readOnly")}</p> : null}
        {!rows.some(row => row.tooth === selected) ? <p>{t("medical.tooth.empty")}</p> : rows.filter(row => row.tooth === selected).map(row =>
          <Observation key={row.history_id} row={row} scope={scope} onDenied={onDenied} />)}
        {!asOf && context ? <ToothEditor key={selected} context={context} tooth={selected}
          revisions={new Map(rows.filter(row => row.tooth === selected).map(row => [row.surface, row.current_revision]))}
          control={editor} onSaved={reload} onReload={reload} onDenied={onDenied} /> : null}
      </div> : null}
    </Modal>
    <Modal open={confirmClose} onClose={() => { if (!closePending.current) { filesDestination.current = null; setConfirmClose(false); leaveRequest.current?.(false); leaveRequest.current = null; } }}
      closeOnBackdrop={false} size="sm" title={t("medical.clinical.unsavedTitle")} testId="tooth-unsaved">
      {closeConfirmation}
    </Modal>
  </div>;
}

export function Observation({ row, scope, onDenied }: { row: ToothObservation; scope: ClinicalReadScope; onDenied: Denied }) {
  const { t, language } = useI18n();
  const [history, setHistory] = useState<ToothHistory | null>(null);
  const [selectedId, setSelectedId] = useState(row.history_id);
  const [error, setError] = useState<unknown>(null);
  const [cursor, setCursor] = useState<number | undefined>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setHistory(null); setError(null);
    medicalToothApi.history({ ...scope, tooth_state_id: row.tooth_state_id, before_revision: cursor }, controller.signal)
      .then(data => { if (!controller.signal.aborted) setHistory(data); })
      .catch(cause => { if (!controller.signal.aborted) { if (denied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [scope, row.tooth_state_id, cursor, attempt, onDenied]);
  return <section className="space-y-3 border-t border-platforma-border pt-3">
    <h3 className="font-medium">{row.surface || t("medical.tooth.whole")}</h3>
    <ToothVersion key={selectedId} id={selectedId} scope={scope} onDenied={onDenied} />
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(x => x + 1)}>{t("common.retry")}</Button>} /> : !history ? <LoadingState /> : <>
      <h4 className="text-sm font-medium">{t("medical.clinical.revisions")}</h4>
      <div className="flex flex-wrap gap-2">{history.versions.map(item => <Button key={item.history_id} size="lg" variant="secondary"
        aria-pressed={selectedId === item.history_id} onClick={() => setSelectedId(item.history_id)}>
        {item.revision} · {formatDateTime(item.observed_at, undefined, true, localeByLanguage[language])}
      </Button>)}</div>
      {cursor ? <Button size="lg" variant="secondary" onClick={() => setCursor(undefined)}>{t("medical.clinical.newest")}</Button> : null}
      {history.next_before_revision ? <Button size="lg" variant="secondary" onClick={() => setCursor(history.next_before_revision!)}>{t("medical.clinical.older")}</Button> : null}
    </>}
  </section>;
}

function ToothVersion({ id, scope, onDenied }: { id: number; scope: ClinicalReadScope; onDenied: Denied }) {
  const { t, language } = useI18n();
  const [version, setVersion] = useState<ToothObservation | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setVersion(null); setError(null);
    medicalToothApi.version(id, scope, controller.signal)
      .then(value => { if (!controller.signal.aborted) setVersion(value); })
      .catch(cause => { if (!controller.signal.aborted) { if (denied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [id, scope, onDenied, attempt]);
  if (error) return <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setAttempt(x => x + 1)}>{t("common.retry")}</Button>} />;
  if (!version) return <LoadingState />;
  return <div className="space-y-2" data-testid="tooth-version">
    {!version.surface ? <p className="text-sm font-medium">{t("medical.tooth.status")}: {t(version.tooth_status ? `medical.tooth.status.${version.tooth_status}` : "medical.tooth.status.unspecified")}</p> : null}
    {version.diagnosis && <p className="whitespace-pre-wrap break-words text-sm">{t("medical.tooth.diagnosis")}: {version.diagnosis}</p>}
    <p className="whitespace-pre-wrap break-words text-sm">{version.observation}</p>
    <p className="break-words text-sm text-platforma-subtle">{version.author_name} · {formatDateTime(version.observed_at, undefined, true, localeByLanguage[language])}</p>
    {version.reason ? <p className="whitespace-pre-wrap break-words text-sm">{version.reason}</p> : null}
  </div>;
}

function ToothLegend({ compact }: { compact: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const suppressFocus = useRef(false);
  const content = <ul className="tooth-state-legend flex flex-wrap gap-x-4 gap-y-2 text-sm" aria-label={t("medical.tooth.status")}>
    {toothStatuses.map(status => <li key={status} data-legend-status={status}><span aria-hidden="true">{stateMarks[status]} </span>{t(`medical.tooth.status.${status}`)}</li>)}
  </ul>;
  if (!compact) return content;
  return <div className="appointment-state-help" onMouseLeave={() => setOpen(false)}>
    <Button ref={anchor} variant="ghost" aria-expanded={open} onMouseEnter={() => setOpen(true)} onFocus={() => { if (!suppressFocus.current) setOpen(true); }} onBlur={() => { suppressFocus.current = false; }} onClick={() => setOpen(true)}>{t("medical.tooth.status")}</Button>
    {open && <CalendarPopover anchor={anchor} label={t("medical.tooth.status")} onClose={() => { suppressFocus.current = true; setOpen(false); }}>{content}</CalendarPopover>}
  </div>;
}
