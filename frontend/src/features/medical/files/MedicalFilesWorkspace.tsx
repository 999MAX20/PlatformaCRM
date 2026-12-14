import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { Link, useLocation } from "react-router";
import { Block, Button as PageButton, Empty, Head, Icon, LinkBtn } from "../../dentalWorkspace/elements";
import { Field } from "../../dentalWorkspace/controls";
import { FileImage, History, RefreshCw, Upload, Paperclip } from "lucide-react";
import { fileViewerPath } from "../documents/documentViewerRoute";
import { NativePdfButton } from "../documents/NativePdfButton";
import { medicalFilesApi as api, type MedicalFileAccess, type MedicalFileVersion, type MedicalFileWorkspaceScope, type MedicalFileUpload } from "../../../api/medicalFiles";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { Input } from "../../../components/ui/Input";
import { Textarea } from "../../../components/ui/Textarea";
import { Select } from "../../../components/ui/Select";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { formatDateTime } from "../../../lib/format";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { ClinicalPlanTeeth, clinicalToothNumbers } from "../ClinicalPlanTeeth";
import { MedicalFileMetadataEditor } from "./MedicalFileMetadataEditor";

export type MedicalFilesState = { dirty: boolean; pending: boolean };
export type MedicalFilesNavigation = { openTooth: (tooth: number) => Promise<boolean> };

function isAccessDenied(cause: unknown) {
  return axios.isAxiosError(cause) && [401, 403, 404].includes(cause.response?.status ?? 0);
}

export function MedicalFilesWorkspace({ scope, active, onState, onDenied, navigationRef, initialTooth, patientPresentation = false,
  initialCurrentEncounter = false, visitPresentation, entityPage = false }: {
  entityPage?: boolean;
  scope: MedicalFileWorkspaceScope; active: boolean; onState: (state: MedicalFilesState) => void;
  onDenied: (cause: unknown) => void;
  navigationRef?: Ref<MedicalFilesNavigation>;
  initialTooth?: number;
  patientPresentation?: boolean;
  initialCurrentEncounter?: boolean;
  visitPresentation?: { returnTo: string; appointmentId: number; actionTarget?: HTMLDivElement | null };
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const location = useLocation();
  const returnSearch = new URLSearchParams(location.search);
  if (patientPresentation) returnSearch.set("section", "files");
  const fileOrigin = visitPresentation
    ? { documentReturnTo: visitPresentation.returnTo, documentOriginState: { ...location.state, bookingFilesAppointment: visitPresentation.appointmentId } }
    : { documentReturnTo: location.pathname + (returnSearch.size ? `?${returnSearch}` : "") + location.hash, documentOriginState: location.state };
  const [access, setAccess] = useState<MedicalFileAccess | null>(null);
  const [rows, setRows] = useState<MedicalFileVersion[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selected, setSelected] = useState<MedicalFileVersion | null>(null);
  const [history, setHistory] = useState<MedicalFileVersion[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [currentOnly, setCurrentOnly] = useState(initialCurrentEncounter);
  const [toothFilter, setToothFilter] = useState(initialTooth);
  const [editor, setEditor] = useState(false);
  const [metadataEditor, setMetadataEditor] = useState(false);
  const [metadataState, setMetadataState] = useState<MedicalFilesState>({ dirty: false, pending: false });
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState("");
  const [reason, setReason] = useState("");
  const [teeth, setTeeth] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [localError, setLocalError] = useState("");
  const attempt = useRef<{ payload: MedicalFileUpload; key: string } | null>(null);
  const listRequest = useRef<AbortController | null>(null);
  const actionRequest = useRef<AbortController | null>(null);
  const uploadRequest = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const picker = useRef<HTMLInputElement>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const correction = scope.correction_access_id !== undefined;
  const dirty = (editor && Boolean(file || description || reason || teeth.length)) || metadataState.dirty;
  useImperativeHandle(navigationRef, () => ({ openTooth: async tooth => {
    if (!clinicalToothNumbers.includes(tooth) || pending || metadataState.pending) return false;
    if (dirty && !(await confirmCrm(t("medical.clinical.discard")))) return false;
    setEditor(false); setMetadataEditor(false); setFile(null); setDescription(""); setReason(""); setTeeth([]); attempt.current = null;
    actionRequest.current?.abort(); setSelected(null); setHistory([]); setShowHistory(false); setBusy(false);
    setCurrentOnly(false); setToothFilter(tooth); setError(null); setLocalError("");
    return true;
  } }));
  useEffect(() => { onState({ dirty, pending: pending || metadataState.pending }); }, [dirty, pending, metadataState.pending, onState]);
  const fail = useCallback((cause: unknown) => {
    setError(cause);
    if (!isAccessDenied(cause)) return;
    listRequest.current?.abort();
    actionRequest.current?.abort();
    uploadRequest.current?.abort();
    setAccess(null); setRows([]); setCursor(null); setSelected(null);
    setHistory([]); setHistoryCursor(null); setShowHistory(false);
    setFile(null); setDescription(""); setReason(""); setTeeth([]); setLocalError("");
    setEditor(false); setMetadataEditor(false); setMetadataState({ dirty: false, pending: false });
    setLoading(false); setPending(false); setBusy(false);
    attempt.current = null;
    onDenied(cause);
  }, [onDenied]);
  const load = useCallback(async (before?: number) => {
    listRequest.current?.abort(); const controller = new AbortController(); listRequest.current = controller;
    setLoading(true); setError(null);
    try {
      const permissions = await api.access(scope, controller.signal);
      const page = await api.list(scope, { before_id: before, encounter_id: currentOnly ? scope.encounter_id : undefined, tooth: toothFilter }, controller.signal);
      if (!controller.signal.aborted) {
        setAccess(permissions); setRows(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_id);
      }
    } catch (cause) { if (!controller.signal.aborted) fail(cause); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [scope, currentOnly, toothFilter, fail]);
  useEffect(() => { if (active) void load(); return () => listRequest.current?.abort(); }, [active, load]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; listRequest.current?.abort(); actionRequest.current?.abort(); uploadRequest.current?.abort();
      onState({ dirty: false, pending: false }); };
  }, [onState]);
  useEffect(() => { if (!active) { actionRequest.current?.abort(); setBusy(false); } }, [active]);
  useEffect(() => { if (selected) backButton.current?.focus(); }, [selected?.id]);
  function back() {
    actionRequest.current?.abort(); setSelected(null); setHistory([]); setShowHistory(false); setBusy(false); setError(null);
    requestAnimationFrame(() => selectedButton.current?.focus());
  }
  async function cancelEditor() {
    if (pending) { uploadRequest.current?.abort(); return; }
    if (dirty && !(await confirmCrm(t("medical.clinical.discard")))) return;
    setEditor(false); setFile(null); setDescription(""); setReason(""); setTeeth([]); attempt.current = null; setLocalError(""); setError(null);
  }
  async function upload() {
    if (!file || !access?.record_id || pending || uploadRequest.current || (correction && !reason.trim())) return;
    if (!attempt.current) {
      const extension = file.name.split(".").pop()?.toLowerCase();
      if (!extension || !access.allowed_extensions.includes(extension) || file.size <= 0 || file.size > access.max_bytes) {
        setLocalError(t("medical.files.invalid")); return;
      }
      attempt.current = { key: crypto.randomUUID(), payload: { ...scope, record_id: access.record_id,
        encounter_id: access.encounter_id ?? undefined, file, description, teeth: patientPresentation && !entityPage ? [] : teeth,
        ...(correction ? { reason } : {}),
        expected_patient_revision: access.patient_revision } };
    }
    const controller = new AbortController(); uploadRequest.current = controller;
    setPending(true); setError(null); setLocalError(""); setProgress(0);
    try {
      await api.upload(attempt.current.payload, attempt.current.key, controller.signal, setProgress);
      if (alive.current && !controller.signal.aborted) {
        attempt.current = null; setFile(null); setDescription(""); setReason(""); setTeeth([]); setEditor(false); void load();
      }
    } catch (cause) {
      if (alive.current) {
        if (axios.isCancel(cause)) { if (attempt.current) setLocalError(t("medical.files.interrupted")); }
        else {
          if (axios.isAxiosError(cause) && [400, 413].includes(cause.response?.status ?? 0)) attempt.current = null;
          fail(cause);
        }
      }
    } finally { uploadRequest.current = null; if (alive.current) setPending(false); }
  }
  async function downloadFile() {
    if (!selected || busy) return;
    actionRequest.current?.abort();
    const controller = new AbortController();
    actionRequest.current = controller;
    setBusy(true); setError(null);
    try {
      const blob = await api.download(scope, selected.id, selected.version_id, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = selected.name; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { if (!controller.signal.aborted) fail(cause); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function loadHistory(before?: number) {
    if (!selected || busy) return;
    actionRequest.current?.abort(); const controller = new AbortController(); actionRequest.current = controller;
    setBusy(true); setError(null);
    try {
      const page = await api.history(scope, selected.id, before, controller.signal);
      if (!controller.signal.aborted) { setHistory(previous => before ? [...previous, ...page.results] : page.results);
        setHistoryCursor(page.next_before_revision); setShowHistory(true); }
    } catch (cause) { if (!controller.signal.aborted) fail(cause); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function refreshSelected() {
    if (!selected || busy) return;
    actionRequest.current?.abort(); const controller = new AbortController(); actionRequest.current = controller;
    setBusy(true); setError(null);
    try {
      const version = await api.version(scope, selected.id, selected.version_id, controller.signal);
      if (!controller.signal.aborted) setSelected(version);
    } catch (cause) { if (!controller.signal.aborted) fail(cause); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function selectVersion(version: MedicalFileVersion) {
    if (busy) return;
    actionRequest.current?.abort(); const controller = new AbortController(); actionRequest.current = controller;
    setBusy(true); setError(null);
    try {
      const current = await api.version(scope, version.id, version.version_id, controller.signal);
      if (!controller.signal.aborted) setSelected(current);
    } catch (cause) { if (!controller.signal.aborted) fail(cause); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const addFileLabel = t(visitPresentation ? "medical.booking.attachVisitFile" : "medical.files.add");
  const addFile = <Button variant={visitPresentation ? "secondary" : "primary"} data-focus-return-id="patient-add-file" onClick={() => picker.current?.click()}>
    {visitPresentation && <Paperclip size={17} aria-hidden />}{addFileLabel}
  </Button>;
  const actionTarget = visitPresentation?.actionTarget;
  const uploadForm = editor && access ? <form className={patientPresentation ? "space-y-4" : "space-y-4 rounded-control border border-platforma-border p-3 sm:p-4"} onSubmit={event => { event.preventDefault(); void upload(); }}>
        {patientPresentation ? <p className="break-words font-semibold [overflow-wrap:anywhere]">{file?.name}</p> : <Input type="file" label={t("medical.files.file")} accept={access.allowed_extensions.map(value => `.${value}`).join(",")}
          disabled={pending || Boolean(attempt.current)} onChange={event => { setFile(event.target.files?.[0] ?? null); setLocalError(""); }} />}
        <p className="text-sm text-platforma-subtle">{t("medical.files.limits", { formats: access.allowed_extensions.join(", ").toUpperCase(), size: access.max_bytes / 1048576 })}</p>
        <Textarea label={t("medical.files.description")} value={description} maxLength={4000} disabled={pending || Boolean(attempt.current)} onChange={event => setDescription(event.target.value)} />
        {correction ? <Textarea label={t("medical.reason")} value={reason} maxLength={2000} required
          disabled={pending || Boolean(attempt.current)} onChange={event => setReason(event.target.value)} /> : null}
        {(!patientPresentation || entityPage) && <ClinicalPlanTeeth value={teeth} onChange={setTeeth} disabled={pending || Boolean(attempt.current)} readOnly={false} />}
        {pending ? <progress className="w-full" value={progress} max={1} aria-label={t("medical.files.upload")} /> : null}
        {patientPresentation && !!error && <ErrorState message={getApiErrorMessage(error)} />}
        {localError ? <p role="alert" className="text-sm">{localError}</p> : null}
        <div className="flex flex-wrap gap-2"><Button type="submit" size="lg" isLoading={pending} disabled={!file || !access.actions.upload || (correction && !reason.trim())}>{t(attempt.current ? "common.retry" : "medical.files.upload")}</Button>
          <Button type="button" size="lg" variant="secondary" onClick={cancelEditor}>{t("common.cancel")}</Button></div>
      </form> : null;
  if (isAccessDenied(error)) return <section data-testid="medical-files">
    <ErrorState error={error} message={t("medical.denied")} testId="medical-files-access-denied" inFlow
      action={<Button variant="secondary" onClick={() => void load()}>{t("common.retry")}</Button>} />
  </section>;
  const filePicker = patientPresentation && access?.actions.upload && <input ref={picker} type="file" hidden
      accept={access.allowed_extensions.map(extension => `.${extension}`).join(",")}
      onChange={event => {
        const chosen = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!chosen) return;
        if (entityPage) setTeeth(toothFilter ? [toothFilter] : []);
        setFile(chosen); setLocalError(""); setError(null); setEditor(true);
      }} />;
  if (entityPage && !selected) {
    const d = (key: string) => t(`dental.page.${key}`);
    return <Block data-testid="medical-files">
      <Head title={d("patientFilesTitle")}>
        {access?.actions.upload && <PageButton icon={Upload} data-focus-return-id="patient-add-file"
          disabled={editor} onClick={() => picker.current?.click()}>{addFileLabel}</PageButton>}
      </Head>
      {filePicker}
      <Modal open={editor && !!access} onClose={cancelEditor} size="md"
        title={addFileLabel} focusReturnId="patient-add-file" closeOnBackdrop={false}>{uploadForm}</Modal>
      {(rows.length > 0 || toothFilter || (scope.encounter_id && !correction)) && <div className="tools pv-file-tools">
        <Field hide label={t("medical.tooth.tooth")} value={String(toothFilter ?? "")} disabled={editor || pending}
          onChange={value => setToothFilter(value ? Number(value) : undefined)}
          options={[["", t("medical.plan.teeth") + " · " + t("common.all")],
            ...clinicalToothNumbers.map(no => [no, t("medical.tooth.tooth") + " " + no] as const)]} />
        {scope.encounter_id && !correction && <Field hide label={t("medical.clinical.note")}
          value={currentOnly ? "current" : "all"} disabled={editor || pending} onChange={value => setCurrentOnly(value === "current")}
          options={[["current", t("medical.files.currentEncounter")], ["all", t("medical.files.allEncounters")]]} />}
        <Icon icon={RefreshCw} label={t("common.refresh")} onClick={() => void load()} disabled={loading || editor} />
      </div>}
      {!editor && !!error && <div className="pv-native"><ErrorState error={error} inFlow onReadRetry={() => load()} /></div>}
      {!rows.length && !loading && !error && <Empty title={d("emptyFiles")}
        desc={access?.actions.upload ? t("medical.files.emptyAdd") : undefined} />}
      {rows.map(row => <div className="doc-row" key={row.version_id}>
        <Link className="doc-link" to={fileViewerPath(scope, row.id, row.version_id)} state={fileOrigin}>
          <FileImage size={18} aria-hidden />
          <span className="grow"><strong>{row.name}</strong>
            <small>{[formatDateTime(row.created_at, undefined, true, localeByLanguage[language]),
              row.branch_name, row.teeth.length ? t("medical.plan.teeth") + " " + row.teeth.join(", ") : ""].filter(Boolean).join(" / ")}</small>
          </span>
        </Link>
        <small>{t(`medical.files.${row.scan_status}`)}</small>
        <div className="tools">
          {access?.actions.export && row.scan_status === "clean" && row.content_type === "application/pdf" &&
            <div className="pv-native"><NativePdfButton icon load={signal => api.download(scope, row.id, row.version_id, signal)} /></div>}
          <Icon icon={History} label={t("medical.files.history") + " · " + row.name} disabled={busy || editor}
            onClick={event => { selectedButton.current = event.currentTarget; void selectVersion(row); }} />
        </div>
      </div>)}
      {loading && <div className="pv-native"><LoadingState /></div>}
      {cursor && !error && <LinkBtn disabled={loading || editor} onClick={() => void load(cursor)}>{t("common.showMore")}</LinkBtn>}
    </Block>;
  }
  return <section className={"min-w-0 space-y-4" + (entityPage ? " pv-native" : "")} data-testid="medical-files">
    {actionTarget && !editor && !selected && access?.actions.upload && createPortal(addFile, actionTarget)}
    {filePicker}
    {selected ? <>
      <Button ref={backButton} size="lg" variant="secondary" disabled={metadataEditor} onClick={back}>{t("medical.files.back")}</Button>
      <h3 className="break-words text-lg font-semibold">{selected.name}</h3>
      {(!patientPresentation || entityPage) && metadataEditor ? <MedicalFileMetadataEditor showTeeth={!patientPresentation || entityPage} scope={scope} file={selected} onState={setMetadataState} onDenied={fail}
        onCancel={() => { setMetadataEditor(false); requestAnimationFrame(() => editButton.current?.focus()); }} onSaved={version => {
          setMetadataEditor(false); setSelected(version); setHistory([]); setShowHistory(false); void load();
          requestAnimationFrame(() => editButton.current?.focus());
        }} /> : null}
      <div hidden={metadataEditor} className="space-y-4">
      <p className="text-sm text-platforma-subtle">{t(`medical.files.${selected.scan_status}`)} · {selected.branch_name} · {selected.author_name}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{selected.description}</p>
      {(!patientPresentation || entityPage) && <ClinicalPlanTeeth value={selected.teeth} onChange={() => {}} disabled readOnly />}
      <div className="flex flex-wrap gap-2">
        {(!patientPresentation || entityPage) && <>
          <Button size="lg" variant="secondary" disabled={busy} onClick={() => void refreshSelected()}>{t("common.refresh")}</Button>
          <Link className="entity-text-link platforma-focus-ring inline-flex min-h-11 items-center"
            to={fileViewerPath(scope, selected.id, selected.version_id)} state={fileOrigin}>{t("medical.files.preview")}</Link>
          <Button size="lg" variant="secondary" disabled={busy} onClick={() => void loadHistory()}>{t("medical.files.history")}</Button>
          {selected.actions?.edit_metadata && <Button ref={editButton} size="lg" variant="secondary" disabled={busy} onClick={() => { setError(null); setMetadataEditor(true); }}>{t("medical.edit")}</Button>}
        </>}
        {access?.actions.export && (!patientPresentation || selected.scan_status === "clean") ?
          <Button size="lg" variant="secondary" disabled={busy || selected.scan_status !== "clean"} onClick={() => void downloadFile()}>{t("medical.files.download")}</Button> : null}
      </div>
      {showHistory ? <div className="space-y-3">{history.map(version => <div key={version.version_id} className="border-t border-platforma-border pt-3">
        <Button size="lg" variant="secondary" disabled={busy} onClick={() => void selectVersion(version)}>{t("medical.clinical.revision")} {version.revision}</Button>
        <p className="text-sm text-platforma-subtle">{formatDateTime(version.created_at, undefined, true, localeByLanguage[language])} · {version.author_name}</p>
        <p className="whitespace-pre-wrap break-words text-sm">{version.reason}</p>
      </div>)}{historyCursor ? <Button size="lg" variant="secondary" disabled={busy} onClick={() => void loadHistory(historyCursor)}>{t("common.showMore")}</Button> : null}</div> : null}
      </div>
    </> : <>
      {patientPresentation ? (!actionTarget && !editor && rows.length > 0 && access?.actions.upload ?
        <div className="flex justify-end">{addFile}</div> : null) : <div className="flex flex-wrap items-end gap-3">
        {access?.actions.upload && !editor ? <Button size="lg" onClick={() => { setEditor(true); setError(null); }}>{t("medical.files.upload")}</Button> : null}
        <Button size="lg" variant="secondary" disabled={loading || pending} onClick={() => void load()}>{t("common.refresh")}</Button>
        <Select label={t("medical.tooth.tooth")} value={toothFilter ?? ""} disabled={pending || editor}
          onChange={event => setToothFilter(event.target.value ? Number(event.target.value) : undefined)} options={[
            { value: "", label: t("common.all") }, ...clinicalToothNumbers.map(tooth => ({ value: tooth, label: `${t("medical.tooth.tooth")} ${tooth}` }))]} />
        {scope.encounter_id && !correction ? <Select label={t("medical.clinical.note")} value={currentOnly ? "current" : "all"}
          onChange={event => setCurrentOnly(event.target.value === "current")} options={[
            { value: "all", label: t("medical.files.allEncounters") }, { value: "current", label: t("medical.files.currentEncounter") }]} /> : null}
      </div>}
      {patientPresentation ? <Modal open={editor && !!access} onClose={cancelEditor} size="md"
        title={addFileLabel} focusReturnId="patient-add-file" closeOnBackdrop={false}>{uploadForm}</Modal> : uploadForm}
      {!editor && !loading && !rows.length && !error && (patientPresentation ?
        <div className={visitPresentation ? "flex flex-wrap items-center justify-between gap-3" :
          "grid min-h-[min(48vh,24rem)] place-content-center justify-items-center gap-3 px-4 text-center"}>
          <p className="text-platforma-subtle">{t(access?.actions.upload ? "medical.files.emptyAdd" : "medical.files.empty")}</p>
          {!actionTarget && access?.actions.upload && addFile}
        </div> : <p className="py-4 text-sm text-platforma-subtle">{t("medical.files.empty")}</p>)}
      <ul className="divide-y divide-platforma-border">{rows.map(row => <li key={row.id} className={visitPresentation ? "py-1" : "py-3"}>
        {visitPresentation ? <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Paperclip className="shrink-0 text-platforma-subtle" size={17} aria-hidden />
          <Link className="entity-text-link platforma-focus-ring inline-flex min-h-11 min-w-0 flex-1 items-center break-words text-sm [overflow-wrap:anywhere]"
            to={fileViewerPath(scope, row.id, row.version_id)} state={fileOrigin}>{row.name}</Link>
          <span className="text-sm text-platforma-subtle">{t(`medical.files.${row.scan_status}`)}</span>
          {access?.actions.export && row.scan_status === "clean" && row.content_type === "application/pdf" &&
            <NativePdfButton icon load={signal => api.download(scope, row.id, row.version_id, signal)} />}
        </div> : <>
        {patientPresentation ? <Link className="entity-text-link platforma-focus-ring inline-flex min-h-11 max-w-full items-center break-all"
          to={fileViewerPath(scope, row.id, row.version_id)} state={fileOrigin}>{row.name}</Link> :
          <Button size="lg" variant="ghost" className="max-w-full justify-start whitespace-normal text-left [overflow-wrap:anywhere]" disabled={editor || loading || busy}
            onClick={event => { selectedButton.current = event.currentTarget; void selectVersion(row); }}>{row.name}</Button>}
        <p className="break-words text-sm text-platforma-subtle">{t(`medical.files.${row.scan_status}`)} · {formatDateTime(row.created_at, undefined, true, localeByLanguage[language])} · {row.branch_name}</p>
        {!patientPresentation && row.teeth.length ? <p className="text-sm">{t("medical.plan.teeth")}: {row.teeth.join(", ")}</p> : null}
        </>}
      </li>)}</ul>
      {cursor ? <Button size="lg" variant="secondary" disabled={loading} onClick={() => void load(cursor)}>{t("common.showMore")}</Button> : null}
    </>}
    {loading || busy ? <LoadingState /> : null}
    {!!error && !(patientPresentation && editor) && <ErrorState message={getApiErrorMessage(error)}
      action={patientPresentation ? <Button variant="secondary" onClick={() => void load()}>{t("common.retry")}</Button> : undefined} /> }
  </section>;
}
